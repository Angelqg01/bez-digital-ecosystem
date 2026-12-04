'use strict';

/**
 * Inbox de webhooks de los PSP (patrón inbox).
 *
 *   1. La ruta verifica la firma, guarda el evento (único por proveedor + id) y
 *      responde 200 enseguida.
 *   2. Se procesa justo después y, si falla, lo recoge processPending con backoff;
 *      tras MAX_ATTEMPTS queda 'dead' para revisión y replay manual.
 *
 * Al procesar un evento de pago no se usa el contenido del evento para decidir el
 * estado: se consulta el pago al PSP (refreshAttempt). Además se comprueba que la
 * cuenta del evento es la del intento: una cuenta conectada no puede mover pagos
 * de otro comercio.
 */

const db = require('../../db/pool');
const logger = require('../../utils/logger');
const intents = require('./intents');
const merchantAccounts = require('./merchantAccounts');

const MAX_ATTEMPTS = 8;

/** @returns {{ id: number|null, duplicate: boolean }} */
async function recordEvent(evt) {
    const payload = {
        kind: evt.kind,
        paymentRef: evt.paymentRef || null,
        dispute: evt.dispute || null,
        refund: evt.refund || null,
        event: evt.redacted || {},
    };
    const { rows } = await db.query(
        `INSERT INTO bezpay_provider_events
             (provider, provider_event_id, event_type, account_ref, object_ref, livemode, payload_redacted)
         VALUES ($1, $2, $3, $4, $5, $6, $7)
         ON CONFLICT (provider, provider_event_id) DO NOTHING
         RETURNING id`,
        [evt.provider, evt.eventId, evt.type, evt.accountRef || null, evt.objectRef || null, Boolean(evt.livemode), JSON.stringify(payload)]
    );
    return rows.length ? { id: rows[0].id, duplicate: false } : { id: null, duplicate: true };
}

async function findAttempt(provider, { objectRef, paymentRef }) {
    if (objectRef) {
        const r = await db.query('SELECT * FROM bezpay_payment_attempts WHERE provider = $1 AND provider_ref = $2', [provider, objectRef]);
        if (r.rows.length) return r.rows[0];
    }
    if (paymentRef) {
        const r = await db.query('SELECT * FROM bezpay_payment_attempts WHERE provider = $1 AND provider_payment_ref = $2', [provider, paymentRef]);
        if (r.rows.length) return r.rows[0];
    }
    return null;
}

/**
 * Procesa un evento ya guardado.
 * @returns {Promise<'processed'|'ignored'>}
 */
async function handleEvent(row) {
    const p = row.payload_redacted || {};
    const provider = row.provider;

    if (p.kind === 'account') {
        if (!row.account_ref) return 'ignored';
        const updated = await merchantAccounts.syncByAccountRef(provider, row.account_ref, {
            deauthorized: row.event_type === 'account.application.deauthorized',
        });
        return updated ? 'processed' : 'ignored';
    }

    if (!['payment', 'dispute', 'refund'].includes(p.kind)) return 'ignored';

    const attempt = await findAttempt(provider, { objectRef: p.kind === 'payment' ? row.object_ref : null, paymentRef: p.paymentRef });
    // Un pago que no creó BEZ-Pay (p. ej. cobrado desde el panel del comercio): no es nuestro.
    if (!attempt) return 'ignored';
    if (row.account_ref !== attempt.provider_account_ref) {
        logger.warn({ eventId: row.provider_event_id, provider }, '[bezpay] evento con cuenta distinta a la del intento: ignorado');
        return 'ignored';
    }

    if (p.kind === 'payment') {
        const { rows } = await db.query('SELECT * FROM bezpay_payment_intents WHERE id = $1', [attempt.payment_intent_id]);
        const res = await intents.refreshAttempt(rows[0], attempt);
        if (res.providerError && !res.providerError.definitive) throw res.providerError; // reintentar más tarde
        return 'processed';
    }

    if (p.kind === 'dispute') {
        const d = p.dispute || {};
        await db.query(
            `INSERT INTO bezpay_disputes (payment_intent_id, provider_ref, status, amount_minor, currency, due_at)
             VALUES ($1, $2, $3, $4, $5, $6)
             ON CONFLICT (provider_ref) DO UPDATE
                 SET status = EXCLUDED.status, due_at = COALESCE(EXCLUDED.due_at, bezpay_disputes.due_at), updated_at = NOW()`,
            [attempt.payment_intent_id, row.object_ref, d.status || 'unknown', d.amountMinor ?? null, d.currency || null, d.dueAt || null]
        );
        // Ganada: vuelve a cobrado. Perdida: sigue en disputa (el dinero se retiró; lo refleja la conciliación).
        const to = d.status === 'won' ? 'succeeded' : 'disputed';
        await intents.applyIntentStatus(attempt.payment_intent_id, to, {
            dispute: { ref: row.object_ref || null, amountMinor: Number.isSafeInteger(d.amountMinor) ? d.amountMinor : undefined },
        });
        return 'processed';
    }

    // refund: el importe devuelto acumulado viene en el cargo (charge.refunded).
    const refunded = p.refund && Number.isSafeInteger(p.refund.amountRefundedMinor) ? p.refund.amountRefundedMinor : null;
    if (refunded === null) return 'ignored';
    const { rows } = await db.query('SELECT amount_minor FROM bezpay_payment_intents WHERE id = $1', [attempt.payment_intent_id]);
    const total = Number(rows[0].amount_minor);
    await intents.applyIntentStatus(attempt.payment_intent_id, refunded >= total ? 'refunded' : 'partially_refunded', { amountRefundedMinor: refunded });
    return 'processed';
}

async function markResult(id, status) {
    await db.query(
        'UPDATE bezpay_provider_events SET status = $2, processed_at = NOW(), last_error = NULL WHERE id = $1',
        [id, status]
    );
}

async function markFailure(row, err) {
    const attempts = Number(row.attempts) || 1;
    const dead = attempts >= MAX_ATTEMPTS;
    const delayS = Math.min(30 * 2 ** (attempts - 1), 6 * 60 * 60);
    await db.query(
        `UPDATE bezpay_provider_events
         SET status = $2, last_error = $3, next_attempt_at = NOW() + make_interval(secs => $4)
         WHERE id = $1`,
        [row.id, dead ? 'dead' : 'pending', String(err && err.message ? err.message : err).slice(0, 500), delayS]
    );
    if (dead) logger.error({ eventId: row.provider_event_id }, '[bezpay] evento de webhook agotado (dead): revisar y reprocesar');
}

/**
 * Reclama hasta `limit` eventos pendientes (SKIP LOCKED: varias réplicas no se pisan)
 * y los procesa. Reclamar adelanta next_attempt_at: si el proceso muere a medias, el
 * evento vuelve a la cola sin intervención.
 */
async function processPending({ limit = 20, ids } = {}) {
    const params = [limit];
    let filter = "status = 'pending' AND next_attempt_at <= NOW()";
    if (ids && ids.length) {
        params.push(ids);
        filter = "status = 'pending' AND id = ANY($2::bigint[])";
    }
    const { rows } = await db.query(
        `UPDATE bezpay_provider_events
         SET attempts = attempts + 1, next_attempt_at = NOW() + INTERVAL '5 minutes'
         WHERE id IN (
             SELECT id FROM bezpay_provider_events WHERE ${filter}
             ORDER BY id LIMIT $1 FOR UPDATE SKIP LOCKED
         )
         RETURNING *`,
        params
    );
    const out = { processed: 0, ignored: 0, failed: 0 };
    for (const row of rows) {
        try {
            const r = await handleEvent(row);
            await markResult(row.id, r);
            out[r] += 1;
        } catch (err) {
            await markFailure(row, err);
            out.failed += 1;
        }
    }
    return out;
}

/** Reprocesar a mano un evento 'dead' (o cualquiera): lo devuelve a la cola. */
async function replayEvent(id) {
    const { rows } = await db.query(
        `UPDATE bezpay_provider_events SET status = 'pending', next_attempt_at = NOW(), last_error = NULL
         WHERE id = $1 RETURNING id`,
        [id]
    );
    return rows.length > 0;
}

let timer = null;
/** Worker: eventos pendientes, barrido de pagos abiertos y devoluciones, y conciliación diaria. Sin STRIPE_SECRET_KEY no arranca. */
function start({ intervalMs = Number(process.env.BEZPAY_WORKER_INTERVAL_MS) || 30_000 } = {}) {
    if (timer) return false;
    timer = setInterval(() => {
        processPending()
            .then(() => intents.sweepOpenIntents())
            .then(() => require('./refunds').sweepRefunds())
            .then(() => require('./reconciliation').maybeRunScheduled())
            .then(() => require('./events').dispatchPending())
            .catch((err) => logger.warn({ err: err.message }, '[bezpay] worker'));
    }, intervalMs);
    timer.unref?.();
    return true;
}

function stop() {
    if (timer) clearInterval(timer);
    timer = null;
}

module.exports = { recordEvent, processPending, handleEvent, replayEvent, start, stop, MAX_ATTEMPTS };
