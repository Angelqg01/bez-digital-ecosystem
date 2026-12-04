'use strict';

/**
 * Intenciones de pago de BEZ-Pay y sus intentos en el proveedor.
 *
 * Regla central: un cobro nunca se repite por un fallo técnico.
 *   1. La intención y su intento se guardan ANTES de llamar al PSP.
 *   2. El intento lleva una clave de idempotencia estable que recibe el PSP.
 *   3. Si el PSP no responde (timeout, 5xx), el intento queda 'unknown'. Salir de
 *      ahí exige consultar al PSP (refreshIntent): si nunca llegó a crearse, se repite
 *      la creación con la MISMA clave, y el PSP devuelve el mismo objeto.
 *   4. El estado sólo avanza por las transiciones de stateMachine; lo demás se ignora.
 */

const crypto = require('crypto');
const db = require('../../db/pool');
const { getAdapter } = require('./adapters');
const { BezPayError, ProviderError } = require('./errors');
const { normalizeCurrency, validateAmountMinor, feeFromBps } = require('./money');
const sm = require('./stateMachine');
const ledger = require('./ledger');
const events = require('./events');

const OPEN_STATES = ['created', 'requires_action', 'processing', 'authorized', 'unknown'];

function validateReturnUrl(raw) {
    let u;
    try { u = new URL(String(raw)); } catch { throw new BezPayError('invalid_return_url', 'returnUrl no es una URL válida', { status: 422 }); }
    const local = ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname);
    // http://localhost sólo fuera de producción o con la cuenta demo en local (BEZPAY_DEMO_ENABLED, nunca en Cloud Run).
    const devLocal = process.env.NODE_ENV !== 'production' || require('./adapters/demo').isDemoEnabled();
    const ok = u.protocol === 'https:' || (u.protocol === 'http:' && local && devLocal);
    if (!ok || String(raw).length > 2000 || u.username || u.password) {
        throw new BezPayError('invalid_return_url', 'returnUrl debe ser https', { status: 422 });
    }
    return u.toString();
}

const num = (v) => (v === null || v === undefined ? null : Number(v));

function publicIntent(intent, attempt) {
    const showCheckout = attempt && attempt.redirect_url && ['created', 'requires_action'].includes(intent.status);
    return {
        id: intent.id,
        object: 'payment_intent',
        status: intent.status,
        amountMinor: num(intent.amount_minor),
        currency: intent.currency,
        applicationFeeMinor: num(intent.application_fee_minor),
        amountRefundedMinor: num(intent.amount_refunded_minor),
        orderRef: intent.order_ref,
        description: intent.description,
        paymentLinkId: intent.payment_link_id || null,
        checkoutUrl: showCheckout ? attempt.redirect_url : null,
        provider: attempt ? attempt.provider : null,
        method: attempt ? attempt.method : null,
        failureCode: intent.failure_code,
        expiresAt: intent.expires_at,
        createdAt: intent.created_at,
        updatedAt: intent.updated_at,
    };
}

async function withTransaction(fn) {
    const client = await db.getClient();
    try {
        await client.query('BEGIN');
        const out = await fn(client);
        await client.query('COMMIT');
        return out;
    } catch (err) {
        try { await client.query('ROLLBACK'); } catch { /* conexión rota: nada que deshacer */ }
        throw err;
    } finally {
        client.release();
    }
}

async function latestAttempt(intentId, query = db.query) {
    const { rows } = await query(
        `SELECT * FROM bezpay_payment_attempts WHERE payment_intent_id = $1
         ORDER BY created_at DESC, id DESC LIMIT 1`,
        [intentId]
    );
    return rows[0] || null;
}

/**
 * Aplica al intento y a su intención un estado informado por el PSP.
 * Bloquea las dos filas: dos webhooks simultáneos no pueden pisarse.
 * @returns {{ intent, attempt, applied: boolean }}
 */
async function applyAttemptResult(attemptId, result) {
    return withTransaction(async (c) => {
        const a = (await c.query('SELECT * FROM bezpay_payment_attempts WHERE id = $1 FOR UPDATE', [attemptId])).rows[0];
        if (!a) throw new Error(`Intento ${attemptId} inexistente`);
        const i = (await c.query('SELECT * FROM bezpay_payment_intents WHERE id = $1 FOR UPDATE', [a.payment_intent_id])).rows[0];

        const to = result.status;
        const attemptDecision = sm.decide(a.status, to);
        const intentDecision = sm.decide(i.status, to);

        const attempt = (await c.query(
            `UPDATE bezpay_payment_attempts
             SET status = CASE WHEN $2::boolean THEN $3::varchar ELSE status END,
                 provider_ref = COALESCE(provider_ref, $4::varchar),
                 provider_payment_ref = COALESCE(provider_payment_ref, $5::varchar),
                 redirect_url = COALESCE($6::text, redirect_url),
                 method = COALESCE($7::varchar, method),
                 failure_code = CASE WHEN $2::boolean AND $3::varchar = 'failed' THEN $8::varchar ELSE failure_code END,
                 updated_at = NOW()
             WHERE id = $1
             RETURNING *`,
            [a.id, attemptDecision === 'apply', to, result.providerRef || null, result.providerPaymentRef || null,
                result.redirectUrl || null, result.method || null, result.failureCode || null]
        )).rows[0];

        let intent = i;
        if (intentDecision === 'apply') {
            intent = (await c.query(
                `UPDATE bezpay_payment_intents
                 SET status = $2::varchar,
                     failure_code = CASE WHEN $2::varchar = 'failed' THEN $3::varchar ELSE failure_code END,
                     expires_at = COALESCE($4::timestamptz, expires_at),
                     updated_at = NOW()
                 WHERE id = $1
                 RETURNING *`,
                [i.id, to, result.failureCode || null, result.expiresAt || null]
            )).rows[0];
            // Asientos y evento para el comercio en la misma transacción que el cambio de estado.
            await ledger.recordTransition(c, i, intent);
            await events.recordPaymentTransition(c, i, intent);
        } else if (result.expiresAt && !i.expires_at) {
            intent = (await c.query(
                'UPDATE bezpay_payment_intents SET expires_at = $2, updated_at = NOW() WHERE id = $1 RETURNING *',
                [i.id, result.expiresAt]
            )).rows[0];
        }
        return { intent, attempt, applied: intentDecision === 'apply' };
    });
}

/**
 * Cambio de estado de la intención sin pasar por el intento (devoluciones, disputas).
 * `dispute` ({ ref, amountMinor }) identifica la disputa para sus asientos.
 */
async function applyIntentStatus(intentId, to, { amountRefundedMinor, dispute } = {}) {
    return withTransaction(async (c) => {
        const i = (await c.query('SELECT * FROM bezpay_payment_intents WHERE id = $1 FOR UPDATE', [intentId])).rows[0];
        if (!i) return { intent: null, applied: false };
        const refunded = amountRefundedMinor === undefined
            ? Number(i.amount_refunded_minor)
            : Math.min(Number(i.amount_minor), Math.max(Number(i.amount_refunded_minor), amountRefundedMinor));
        const decision = sm.decide(i.status, to);
        if (decision === 'reject' && refunded === Number(i.amount_refunded_minor)) return { intent: i, applied: false };
        const intent = (await c.query(
            `UPDATE bezpay_payment_intents
             SET status = CASE WHEN $2::boolean THEN $3::varchar ELSE status END, amount_refunded_minor = $4::bigint, updated_at = NOW()
             WHERE id = $1 RETURNING *`,
            [i.id, decision === 'apply', to, refunded]
        )).rows[0];
        await ledger.recordTransition(c, i, intent, dispute ? { disputeRef: dispute.ref, disputeAmountMinor: dispute.amountMinor } : {});
        await events.recordPaymentTransition(c, i, intent);
        return { intent, applied: decision === 'apply' };
    });
}

function paymentInput(intent, attempt) {
    return {
        idempotencyKey: attempt.provider_idempotency_key,
        accountRef: attempt.provider_account_ref,
        amountMinor: Number(intent.amount_minor),
        currency: intent.currency,
        applicationFeeMinor: Number(intent.application_fee_minor),
        description: intent.description,
        orderRef: intent.order_ref,
        returnUrl: intent.return_url,
        expiresAt: intent.expires_at,
        metadata: { intentId: intent.id, attemptId: attempt.id },
    };
}

/** Llama a createPayment y traduce el resultado (o el error) a un estado. */
async function callCreate(adapter, intent, attempt) {
    try {
        const r = await adapter.createPayment(paymentInput(intent, attempt));
        return applyAttemptResult(attempt.id, r);
    } catch (err) {
        if (!(err instanceof ProviderError)) throw err;
        const status = err.definitive ? 'failed' : 'unknown';
        return applyAttemptResult(attempt.id, { status, failureCode: err.code });
    }
}

/**
 * Crea una intención de pago y su sesión de checkout en el PSP del comercio.
 *
 * Opciones internas (no salen del cuerpo de la petición): `intentId` fijado de
 * antemano (para construir la URL de vuelta), `paymentLinkId`, y `guard(c)`, que
 * se ejecuta dentro de la transacción de alta antes de insertar (bloqueos y cupos).
 * @returns {Promise<object>} intención pública (status puede ser 'unknown')
 */
async function createIntent({ organizationId, userId, input, intentId: fixedId, paymentLinkId = null, guard, returnUrlFor }) {
    const amountMinor = validateAmountMinor(input.amountMinor);
    const currency = normalizeCurrency(input.currency);
    const intentId = fixedId || crypto.randomUUID();
    const returnUrl = validateReturnUrl(returnUrlFor ? returnUrlFor(intentId) : input.returnUrl);
    const orderRef = input.orderRef ? String(input.orderRef).slice(0, 120) : null;
    const description = input.description ? String(input.description).slice(0, 300) : null;
    const minutes = Math.min(Math.max(Number(input.expiresInMinutes) || 60, 30), 24 * 60 - 1);

    const { rows: accounts } = await db.query(
        `SELECT * FROM bezpay_merchant_accounts
         WHERE organization_id = $1 AND status = 'active' AND charges_enabled = TRUE
         ORDER BY updated_at DESC LIMIT 1`,
        [organizationId]
    );
    const merchant = accounts[0];
    if (!merchant) {
        throw new BezPayError('merchant_not_ready', 'La organización no tiene una cuenta de cobro activa en BEZ-Pay', { status: 409 });
    }

    const feeMinor = feeFromBps(amountMinor, process.env.BEZPAY_APPLICATION_FEE_BPS || 0);
    const attemptId = crypto.randomUUID();

    const { intent, attempt } = await withTransaction(async (c) => {
        if (guard) await guard(c);
        const intent = (await c.query(
            `INSERT INTO bezpay_payment_intents
                 (id, organization_id, merchant_account_id, order_ref, description, amount_minor, currency,
                  application_fee_minor, return_url, created_by, expires_at, payment_link_id)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, NOW() + make_interval(mins => $11), $12)
             RETURNING *`,
            [intentId, organizationId, merchant.id, orderRef, description, amountMinor, currency, feeMinor,
                returnUrl, userId ? String(userId) : null, minutes, paymentLinkId]
        )).rows[0];
        const attempt = (await c.query(
            `INSERT INTO bezpay_payment_attempts
                 (id, payment_intent_id, provider, provider_account_ref, provider_idempotency_key)
             VALUES ($1, $2, $3, $4, $5)
             RETURNING *`,
            [attemptId, intentId, merchant.provider, merchant.provider_account_ref, `bezpay_att_${attemptId}`]
        )).rows[0];
        return { intent, attempt };
    });

    const res = await callCreate(getAdapter(merchant.provider), intent, attempt);
    return publicIntent(res.intent, res.attempt);
}

async function loadOwned(organizationId, intentId) {
    const { rows } = await db.query(
        'SELECT * FROM bezpay_payment_intents WHERE id = $1 AND organization_id = $2',
        [intentId, organizationId]
    );
    // Misma respuesta si no existe o es de otra organización: no se filtra su existencia.
    if (!rows.length) throw new BezPayError('not_found', 'Intención de pago no encontrada', { status: 404 });
    return rows[0];
}

async function getIntent({ organizationId, intentId }) {
    const intent = await loadOwned(organizationId, intentId);
    return publicIntent(intent, await latestAttempt(intent.id));
}

/**
 * Consulta autenticada al PSP para resolver el estado real. Es la única salida de
 * 'unknown' y lo que usa el inbox de webhooks: nunca se confía en el retorno del
 * navegador.
 */
async function refreshAttempt(intent, attempt) {
    const adapter = getAdapter(attempt.provider);
    if (!attempt.provider_ref) {
        // No sabemos si el PSP llegó a crear la sesión. Repetir con la MISMA clave es
        // seguro: si existía, el PSP devuelve la misma; si no, la crea ahora.
        if (!adapter.getCapabilities().idempotentCreate) return { intent, attempt, applied: false };
        if (!['created', 'unknown'].includes(attempt.status)) return { intent, attempt, applied: false };
        return callCreate(adapter, intent, attempt);
    }
    try {
        const r = await adapter.getPayment({ accountRef: attempt.provider_account_ref, providerRef: attempt.provider_ref });
        return applyAttemptResult(attempt.id, r);
    } catch (err) {
        if (err instanceof ProviderError) return { intent, attempt, applied: false, providerError: err };
        throw err;
    }
}

async function refreshIntent({ organizationId, intentId }) {
    const intent = await loadOwned(organizationId, intentId);
    const attempt = await latestAttempt(intent.id);
    if (!attempt || !OPEN_STATES.includes(intent.status)) return publicIntent(intent, attempt);
    const res = await refreshAttempt(intent, attempt);
    if (res.providerError && !res.providerError.definitive) {
        throw new BezPayError('provider_unavailable', 'El proveedor no responde; el estado sigue sin confirmar', { status: 503, retryable: true });
    }
    return publicIntent(res.intent, res.attempt);
}

async function cancelIntent({ organizationId, intentId }) {
    let intent = await loadOwned(organizationId, intentId);
    let attempt = await latestAttempt(intent.id);
    if (intent.status === 'cancelled') return publicIntent(intent, attempt);
    if (!['created', 'requires_action', 'unknown'].includes(intent.status)) {
        throw new BezPayError('not_cancellable', `No se puede cancelar un pago en estado ${intent.status}`, { status: 409 });
    }
    if (intent.status === 'unknown' || (attempt && !attempt.provider_ref)) {
        // Antes de cancelar hay que saber si existe en el PSP: cancelar sólo en local
        // una sesión que sí existe dejaría un cobro posible sin seguimiento.
        ({ intent, attempt } = await refreshAttempt(intent, attempt));
        if (!['created', 'requires_action'].includes(intent.status)) {
            throw new BezPayError('not_cancellable', `No se puede cancelar un pago en estado ${intent.status}`, { status: 409, retryable: intent.status === 'unknown' });
        }
    }
    if (attempt && attempt.provider_ref) {
        try {
            await getAdapter(attempt.provider).cancelPayment({ accountRef: attempt.provider_account_ref, providerRef: attempt.provider_ref });
        } catch (err) {
            if (!(err instanceof ProviderError)) throw err;
            // Quizá se acaba de pagar: el estado real manda.
            const res = await refreshAttempt(intent, attempt);
            throw new BezPayError('not_cancellable', `El proveedor no permite cancelarlo (estado: ${res.intent.status})`, { status: 409, retryable: !err.definitive });
        }
    }
    const res = attempt
        ? await applyAttemptResult(attempt.id, { status: 'cancelled' })
        : await applyIntentStatus(intent.id, 'cancelled');
    return publicIntent(res.intent, res.attempt || attempt);
}

function encodeCursor(row) {
    return Buffer.from(`${new Date(row.created_at).toISOString()}|${row.id}`).toString('base64url');
}

function decodeCursor(cursor) {
    try {
        const [ts, id] = Buffer.from(String(cursor), 'base64url').toString('utf8').split('|');
        if (!ts || !id || Number.isNaN(Date.parse(ts))) throw new Error('bad');
        return { ts, id };
    } catch {
        throw new BezPayError('invalid_cursor', 'Cursor de paginación inválido', { status: 400 });
    }
}

async function listTransactions({ organizationId, limit = 25, cursor, status }) {
    const lim = Math.min(Math.max(Number(limit) || 25, 1), 100);
    const params = [organizationId];
    let where = 'i.organization_id = $1';
    if (status) {
        if (!sm.isState(status)) throw new BezPayError('invalid_status', `Estado desconocido: ${status}`, { status: 400 });
        params.push(status);
        where += ` AND i.status = $${params.length}`;
    }
    if (cursor) {
        const c = decodeCursor(cursor);
        params.push(c.ts, c.id);
        where += ` AND (i.created_at, i.id) < ($${params.length - 1}::timestamptz, $${params.length}::uuid)`;
    }
    params.push(lim + 1);
    const { rows } = await db.query(
        `SELECT i.*, a.provider AS a_provider, a.method AS a_method, a.redirect_url AS a_redirect_url
         FROM bezpay_payment_intents i
         LEFT JOIN LATERAL (
             SELECT provider, method, redirect_url FROM bezpay_payment_attempts
             WHERE payment_intent_id = i.id ORDER BY created_at DESC, id DESC LIMIT 1
         ) a ON TRUE
         WHERE ${where}
         ORDER BY i.created_at DESC, i.id DESC
         LIMIT $${params.length}`,
        params
    );
    const page = rows.slice(0, lim);
    return {
        data: page.map((r) => publicIntent(r, r.a_provider ? { provider: r.a_provider, method: r.a_method, redirect_url: r.a_redirect_url } : null)),
        nextCursor: rows.length > lim ? encodeCursor(page[page.length - 1]) : null,
    };
}

/**
 * Barrido de seguridad: resuelve pagos atascados aunque falte un webhook.
 *   unknown                      → siempre, pasado un minuto
 *   created / requires_action    → cuando ya caducó la sesión
 *   processing                   → cada hora (métodos asíncronos)
 */
async function sweepOpenIntents({ limit = 50 } = {}) {
    const { rows } = await db.query(
        `SELECT * FROM bezpay_payment_intents
         WHERE (status = 'unknown' AND updated_at < NOW() - INTERVAL '1 minute')
            OR (status IN ('created', 'requires_action') AND expires_at < NOW() - INTERVAL '1 minute')
            OR (status = 'processing' AND updated_at < NOW() - INTERVAL '1 hour')
         ORDER BY updated_at ASC
         LIMIT $1`,
        [limit]
    );
    let resolved = 0;
    for (const intent of rows) {
        const attempt = await latestAttempt(intent.id);
        if (!attempt) continue;
        const res = await refreshAttempt(intent, attempt);
        if (res.applied) resolved += 1;
        else if (!res.providerError) {
            await db.query('UPDATE bezpay_payment_intents SET updated_at = NOW() WHERE id = $1', [intent.id]);
        }
    }
    return { checked: rows.length, resolved };
}

module.exports = {
    withTransaction, OPEN_STATES,
    createIntent, getIntent, refreshIntent, cancelIntent, listTransactions, sweepOpenIntents,
    applyAttemptResult, applyIntentStatus, refreshAttempt, latestAttempt, publicIntent, validateReturnUrl,
    encodeCursor, decodeCursor,
};
