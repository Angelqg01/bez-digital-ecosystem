'use strict';

/**
 * Conciliación y liquidaciones de BEZ-Pay (Fase 4).
 *
 * Una vez al día, por cada cuenta conectada, se descargan del PSP:
 *   - los movimientos de saldo (balance transactions) de los dos últimos días, y
 *   - las liquidaciones al banco del comercio (payouts) con sus movimientos.
 *
 * Cada movimiento se casa con el pago de BEZ-Pay que lo originó (por la referencia del
 * PaymentIntent del PSP). Lo que no cuadra queda como EXCEPCIÓN para revisión humana;
 * lo que no es de BEZ-Pay (el comercio también cobra fuera) queda como 'external'.
 *
 * El libro recibe aquí lo que sólo la conciliación conoce:
 *   psp_fee   Dr psp_fees / Cr psp_receivable   comisión real del PSP de un pago casado
 *   payout    Dr settled  / Cr psp_receivable   parte de BEZ-Pay de una liquidación pagada
 *
 * Volver a ejecutar es seguro: los movimientos se actualizan por (cuenta, referencia) y
 * los asientos son idempotentes por source_ref. La conciliación LEE el PSP: nunca mueve
 * dinero.
 */

const db = require('../../db/pool');
const logger = require('../../utils/logger');
const securityAudit = require('../securityAudit');
const { getAdapter, isAvailable } = require('./adapters');
const events = require('./events');
const { BezPayError } = require('./errors');
const sm = require('./stateMachine');
const ledger = require('./ledger');
const intents = require('./intents');

const DAY = 24 * 3600 * 1000;
const WINDOW_MS = 2 * DAY;
const PAYOUT_FINAL = ['paid', 'failed', 'canceled'];
const EXCEPTION_CODES = Object.freeze([
    'amount_mismatch', 'application_fee_mismatch', 'currency_mismatch', 'state_mismatch',
    'payout_total_mismatch', 'payout_failed',
]);
const MAX_PAGES = 50;
const LOCK_KEY = 0x62657a72; // 'bezr': un solo proceso hace la ronda diaria

const intEnv = (name, def) => {
    const v = Number(process.env[name]);
    return Number.isFinite(v) && v > 0 ? v : def;
};

/**
 * Clasifica un movimiento frente a la intención de BEZ-Pay. Función pura.
 * @returns {{ status: 'matched'|'exception'|'external', exceptionCode?: string, detail?: string, postFee: boolean }}
 */
function classify(txn, intent, { hadDispute = false } = {}) {
    if (!intent) return { status: 'external', postFee: false };
    const ex = (exceptionCode, detail) => ({ status: 'exception', exceptionCode, detail, postFee: false });
    if (txn.currency !== intent.currency) {
        return ex('currency_mismatch', `El PSP informa ${txn.currency}; el pago es en ${intent.currency}`);
    }
    const paid = sm.PAID.includes(intent.status);
    switch (txn.category) {
        case 'charge':
            if (txn.amountMinor !== Number(intent.amount_minor)) {
                return ex('amount_mismatch', `Cobrado ${txn.amountMinor}; el pago es de ${Number(intent.amount_minor)}`);
            }
            if (txn.applicationFeeMinor !== Number(intent.application_fee_minor)) {
                return ex('application_fee_mismatch', `Comisión BeZhas ${txn.applicationFeeMinor}; se esperaba ${Number(intent.application_fee_minor)}`);
            }
            if (!paid) return ex('state_mismatch', `El PSP lo ha cobrado y BEZ-Pay lo tiene en '${intent.status}'`);
            break;
        case 'refund':
            if (!paid || Number(intent.amount_refunded_minor) <= 0) {
                return ex('state_mismatch', `Devolución en el PSP sin devolución registrada (estado '${intent.status}')`);
            }
            break;
        case 'dispute':
        case 'dispute_reversal':
            if (intent.status !== 'disputed' && !hadDispute) {
                return ex('state_mismatch', `Disputa en el PSP sin disputa registrada (estado '${intent.status}')`);
            }
            break;
        default:
            break;
    }
    return { status: 'matched', postFee: txn.feeMinor !== 0 };
}

/** Totales de una liquidación a partir de sus líneas. Función pura. */
function payoutTotals(lines) {
    let linesNet = 0;
    let bezpayNet = 0;
    let count = 0;
    for (const l of lines) {
        if (l.category === 'payout') continue;
        count += 1;
        linesNet += l.netMinor;
        if (l.itemStatus === 'matched' && l.paymentIntentId) bezpayNet += l.netMinor;
    }
    return { linesNet, bezpayNet, count };
}

// ---------------------------------------------------------------------------------

async function intentForPaymentRef(c, account, paymentRef) {
    if (!paymentRef) return null;
    const { rows } = await c.query(
        `SELECT i.* FROM bezpay_payment_attempts a
         JOIN bezpay_payment_intents i ON i.id = a.payment_intent_id
         WHERE a.provider = $1 AND a.provider_payment_ref = $2 AND i.merchant_account_id = $3
         ORDER BY a.created_at DESC LIMIT 1`,
        [account.provider, paymentRef, account.id]
    );
    return rows[0] || null;
}

async function hadDispute(c, intentId) {
    const { rows } = await c.query(
        `SELECT 1 FROM bezpay_journal_entries WHERE payment_intent_id = $1 AND entry_type = 'dispute_opened' LIMIT 1`,
        [intentId]
    );
    return rows.length > 0;
}

async function upsertItem(c, account, runId, item) {
    const { rows } = await c.query(
        `INSERT INTO bezpay_reconciliation_items
             (organization_id, merchant_account_id, last_run_id, provider_ref, source_ref, category, payment_intent_id,
              amount_minor, fee_minor, application_fee_minor, net_minor, currency, occurred_at, payout_ref,
              status, exception_code, exception_detail)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17)
         ON CONFLICT (merchant_account_id, provider_ref) DO UPDATE SET
             last_run_id = EXCLUDED.last_run_id,
             payment_intent_id = EXCLUDED.payment_intent_id,
             amount_minor = EXCLUDED.amount_minor,
             fee_minor = EXCLUDED.fee_minor,
             application_fee_minor = EXCLUDED.application_fee_minor,
             net_minor = EXCLUDED.net_minor,
             payout_ref = COALESCE(EXCLUDED.payout_ref, bezpay_reconciliation_items.payout_ref),
             status = EXCLUDED.status,
             exception_code = EXCLUDED.exception_code,
             exception_detail = EXCLUDED.exception_detail,
             updated_at = NOW()
         RETURNING *`,
        [account.organization_id, account.id, runId, item.providerRef, item.sourceRef || null, item.category,
            item.paymentIntentId || null, item.amountMinor, item.feeMinor || 0, item.applicationFeeMinor || 0,
            item.netMinor, item.currency, item.occurredAt, item.payoutRef || null, item.status,
            item.exceptionCode || null, item.detail ? String(item.detail).slice(0, 500) : null]
    );
    await events.recordReconciliationException(c, rows[0]);
    return rows[0];
}

/**
 * Concilia un movimiento: lo casa, lo guarda y, si procede, apunta la comisión del PSP.
 * Los movimientos de tipo payout no se guardan aquí: la liquidación tiene su propia fila.
 */
async function processTxn(account, runId, txn) {
    if (txn.category === 'payout') return null;
    return intents.withTransaction(async (c) => {
        const intent = await intentForPaymentRef(c, account, txn.providerPaymentRef);
        const ctx = intent && (txn.category === 'dispute' || txn.category === 'dispute_reversal')
            ? { hadDispute: await hadDispute(c, intent.id) } : {};
        const r = classify(txn, intent, ctx);
        const row = await upsertItem(c, account, runId, {
            ...txn, paymentIntentId: intent ? intent.id : null, status: r.status, exceptionCode: r.exceptionCode, detail: r.detail,
        });
        if (r.status === 'matched' && r.postFee && intent) {
            await ledger.postEntry(c, {
                organizationId: account.organization_id,
                paymentIntentId: intent.id,
                currency: txn.currency,
                entry: {
                    type: 'psp_fee',
                    sourceRef: `psp_fee:${txn.providerRef}`,
                    description: `Comisión del PSP (${txn.category})`,
                    lines: [{ code: 'psp_fees', amountMinor: txn.feeMinor }, { code: 'psp_receivable', amountMinor: -txn.feeMinor }],
                },
            });
        }
        return row;
    });
}

async function eachPage(fetchPage, onItem) {
    let cursor;
    for (let i = 0; i < MAX_PAGES; i += 1) {
        const page = await fetchPage(cursor);
        for (const it of page.data) await onItem(it);
        if (!page.hasMore || !page.nextCursor) return;
        cursor = page.nextCursor;
    }
    throw new Error('Demasiadas páginas del PSP en una ejecución');
}

async function payoutItem(c, account, runId, payout, status, exceptionCode, detail) {
    return upsertItem(c, account, runId, {
        providerRef: payout.providerRef,
        sourceRef: payout.providerRef,
        category: 'payout',
        amountMinor: payout.amountMinor,
        netMinor: payout.amountMinor,
        currency: payout.currency,
        occurredAt: payout.createdAt,
        payoutRef: payout.providerRef,
        status,
        exceptionCode,
        detail,
    });
}

/** Concilia una liquidación: sus líneas, su total y su asiento en el libro. */
async function processPayout(account, runId, payout, adapter, stats) {
    const lines = [];
    if (payout.automatic && payout.status !== 'canceled') {
        await eachPage(
            (cursor) => adapter.listBalanceTransactions({ accountRef: account.provider_account_ref, payoutRef: payout.providerRef, startingAfter: cursor }),
            async (txn) => {
                const item = await processTxn(account, runId, { ...txn, payoutRef: payout.providerRef });
                if (item) {
                    stats.items += 1;
                    if (item.status === 'matched') stats.matched += 1;
                    if (item.status === 'exception') stats.exceptions += 1;
                }
                lines.push({ ...txn, itemStatus: item ? item.status : null, paymentIntentId: item ? item.payment_intent_id : null });
            }
        );
    }
    const t = payoutTotals(lines);
    const checkable = payout.automatic && payout.status !== 'canceled';

    await intents.withTransaction(async (c) => {
        const { rows } = await c.query(
            `INSERT INTO bezpay_settlement_batches
                 (organization_id, merchant_account_id, provider_ref, amount_minor, currency, status, arrival_date,
                  lines_net_minor, bezpay_net_minor, lines_count)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
             ON CONFLICT (merchant_account_id, provider_ref) DO UPDATE SET
                 amount_minor = EXCLUDED.amount_minor, status = EXCLUDED.status, arrival_date = EXCLUDED.arrival_date,
                 lines_net_minor = COALESCE(EXCLUDED.lines_net_minor, bezpay_settlement_batches.lines_net_minor),
                 bezpay_net_minor = COALESCE(EXCLUDED.bezpay_net_minor, bezpay_settlement_batches.bezpay_net_minor),
                 lines_count = GREATEST(EXCLUDED.lines_count, bezpay_settlement_batches.lines_count),
                 updated_at = NOW()
             RETURNING *`,
            [account.organization_id, account.id, payout.providerRef, payout.amountMinor, payout.currency, payout.status,
                payout.arrivalDate, checkable ? t.linesNet : null, checkable ? t.bezpayNet : null, t.count]
        );
        const batch = rows[0];
        await events.recordSettlement(c, batch);
        for (const l of lines) {
            if (l.category === 'payout') continue;
            await c.query(
                `INSERT INTO bezpay_settlement_lines (batch_id, provider_ref, category, payment_intent_id, net_minor)
                 VALUES ($1, $2, $3, $4, $5) ON CONFLICT (batch_id, provider_ref) DO NOTHING`,
                [batch.id, l.providerRef, l.category, l.paymentIntentId, l.netMinor]
            );
        }

        let problem = null;
        if (payout.status === 'failed') {
            problem = ['payout_failed', `La liquidación ha fallado en el PSP${payout.failureCode ? ` (${payout.failureCode})` : ''}`];
        } else if (checkable && t.linesNet !== payout.amountMinor) {
            problem = ['payout_total_mismatch', `El PSP liquida ${payout.amountMinor}; sus movimientos suman ${t.linesNet}`];
        }
        const item = await payoutItem(c, account, runId, payout, problem ? 'exception' : 'matched', problem && problem[0], problem && problem[1]);
        stats.payouts += 1;
        if (problem) stats.exceptions += 1;
        void item;

        const bezpayNet = Number(batch.bezpay_net_minor || 0);
        if (payout.status === 'paid' && !problem && bezpayNet !== 0) {
            await ledger.postEntry(c, {
                organizationId: account.organization_id,
                currency: payout.currency,
                entry: {
                    type: 'payout',
                    sourceRef: `payout:${payout.providerRef}`,
                    description: 'Liquidado al banco del comercio',
                    lines: [{ code: 'settled', amountMinor: bezpayNet }, { code: 'psp_receivable', amountMinor: -bezpayNet }],
                },
            });
        }
        if (payout.status === 'failed') {
            // Si ya se había apuntado como pagada, se deshace: el dinero vuelve al PSP.
            const { rows: prev } = await c.query(
                `SELECT 1 FROM bezpay_journal_entries WHERE organization_id = $1 AND source_ref = $2`,
                [account.organization_id, `payout:${payout.providerRef}`]
            );
            if (prev.length && bezpayNet !== 0) {
                await ledger.postEntry(c, {
                    organizationId: account.organization_id,
                    currency: payout.currency,
                    entry: {
                        type: 'adjustment',
                        sourceRef: `payout_failed:${payout.providerRef}`,
                        description: 'Liquidación devuelta por el banco',
                        lines: [{ code: 'psp_receivable', amountMinor: bezpayNet }, { code: 'settled', amountMinor: -bezpayNet }],
                    },
                });
            }
        }
    });
}

function publicRun(r) {
    return {
        id: r.id,
        object: 'reconciliation_run',
        status: r.status,
        trigger: r.trigger,
        windowStart: r.window_start,
        windowEnd: r.window_end,
        itemsTotal: r.items_total,
        itemsMatched: r.items_matched,
        itemsExceptions: r.items_exceptions,
        payoutsTotal: r.payouts_total,
        error: r.error,
        startedBy: r.started_by,
        startedAt: r.started_at,
        finishedAt: r.finished_at,
    };
}

/** Ejecuta la conciliación de una cuenta conectada. */
async function runAccount(account, { windowStart, windowEnd, trigger = 'schedule', startedBy = null, adapter } = {}) {
    const end = windowEnd ? new Date(windowEnd) : new Date();
    const start = windowStart ? new Date(windowStart) : new Date(end.getTime() - WINDOW_MS);
    // Una ejecución que murió a medias no bloquea la cuenta para siempre.
    await db.query(
        `UPDATE bezpay_reconciliation_runs SET status = 'failed', error = 'Interrumpida', finished_at = NOW()
         WHERE merchant_account_id = $1 AND status = 'running' AND started_at < NOW() - INTERVAL '1 hour'`,
        [account.id]
    );
    let run;
    try {
        ({ rows: [run] } = await db.query(
            `INSERT INTO bezpay_reconciliation_runs (organization_id, merchant_account_id, window_start, window_end, trigger, started_by)
             VALUES ($1, $2, $3, $4, $5, $6) RETURNING *`,
            [account.organization_id, account.id, start, end, trigger, startedBy ? String(startedBy) : null]
        ));
    } catch (err) {
        if (err.code === '23505') throw new BezPayError('reconciliation_running', 'Ya hay una conciliación en marcha para esta cuenta', { status: 409, retryable: true });
        throw err;
    }

    const psp = adapter || getAdapter(account.provider);
    const stats = { items: 0, matched: 0, exceptions: 0, payouts: 0 };
    try {
        await eachPage(
            (cursor) => psp.listBalanceTransactions({ accountRef: account.provider_account_ref, createdGte: start, createdLt: end, startingAfter: cursor }),
            async (txn) => {
                const item = await processTxn(account, run.id, txn);
                if (!item) return;
                stats.items += 1;
                if (item.status === 'matched') stats.matched += 1;
                if (item.status === 'exception') stats.exceptions += 1;
            }
        );

        const seen = new Set();
        await eachPage(
            (cursor) => psp.listPayouts({ accountRef: account.provider_account_ref, createdGte: start, createdLt: end, startingAfter: cursor }),
            async (p) => {
                seen.add(p.providerRef);
                await processPayout(account, run.id, p, psp, stats);
            }
        );
        // Liquidaciones de días anteriores que aún pueden cambiar (en curso o recién pagadas).
        const { rows: open } = await db.query(
            `SELECT provider_ref FROM bezpay_settlement_batches
             WHERE merchant_account_id = $1
               AND (status NOT IN ('paid', 'failed', 'canceled')
                    OR (status = 'paid' AND COALESCE(arrival_date, created_at) > NOW() - INTERVAL '5 days'))`,
            [account.id]
        );
        for (const { provider_ref: ref } of open) {
            if (seen.has(ref)) continue;
            const p = await psp.getPayout({ accountRef: account.provider_account_ref, providerRef: ref });
            await processPayout(account, run.id, p, psp, stats);
        }

        const { rows } = await db.query(
            `UPDATE bezpay_reconciliation_runs
             SET status = 'completed', items_total = $2, items_matched = $3, items_exceptions = $4, payouts_total = $5, finished_at = NOW()
             WHERE id = $1 RETURNING *`,
            [run.id, stats.items, stats.matched, stats.exceptions, stats.payouts]
        );
        if (stats.exceptions > 0) {
            logger.warn({ organizationId: account.organization_id, runId: run.id, exceptions: stats.exceptions }, '[bezpay] conciliación con excepciones');
        }
        return publicRun(rows[0]);
    } catch (err) {
        const msg = String(err && err.message ? err.message : err).slice(0, 300);
        const { rows } = await db.query(
            `UPDATE bezpay_reconciliation_runs
             SET status = 'failed', error = $2, items_total = $3, items_matched = $4, items_exceptions = $5, payouts_total = $6, finished_at = NOW()
             WHERE id = $1 RETURNING *`,
            [run.id, msg, stats.items, stats.matched, stats.exceptions, stats.payouts]
        );
        logger.warn({ organizationId: account.organization_id, runId: run.id, err: msg }, '[bezpay] conciliación fallida');
        return publicRun(rows[0]);
    }
}

async function accountFor(organizationId) {
    const { rows } = await db.query(
        `SELECT * FROM bezpay_merchant_accounts WHERE organization_id = $1 AND status IN ('active', 'restricted')
         ORDER BY created_at LIMIT 1`,
        [organizationId]
    );
    if (!rows.length) throw new BezPayError('merchant_not_ready', 'La organización no tiene una cuenta de cobro en BEZ-Pay', { status: 409 });
    return rows[0];
}

/** Conciliación pedida a mano desde el panel. */
async function runManual({ organizationId, userId, windowDays }) {
    const days = windowDays === undefined || windowDays === null || windowDays === '' ? 2 : Number(windowDays);
    if (!Number.isInteger(days) || days < 1 || days > 31) {
        throw new BezPayError('invalid_window', 'windowDays debe ser un entero entre 1 y 31', { status: 422 });
    }
    const account = await accountFor(organizationId);
    const end = new Date();
    const run = await runAccount(account, { windowStart: new Date(end.getTime() - days * DAY), windowEnd: end, trigger: 'manual', startedBy: userId });
    await securityAudit.registrar({
        eventType: 'bezpay.reconciliation.manual_run',
        actor: userId ? String(userId) : null,
        payload: { organizationId, runId: run.id, status: run.status, windowDays: days },
    });
    return run;
}

/** Ronda diaria: concilia cada cuenta que no se haya conciliado en las últimas 20 h. */
async function runDaily() {
    const client = await db.getClient();
    let locked = false;
    try {
        locked = (await client.query('SELECT pg_try_advisory_lock($1) AS ok', [LOCK_KEY])).rows[0].ok;
        if (!locked) return { skipped: 'locked', runs: [] };
        const { rows: accounts } = await client.query(
            `SELECT a.* FROM bezpay_merchant_accounts a
             WHERE a.status IN ('active', 'restricted')
               AND NOT EXISTS (
                   SELECT 1 FROM bezpay_reconciliation_runs r
                   WHERE r.merchant_account_id = a.id AND r.trigger = 'schedule' AND r.status = 'completed'
                     AND r.started_at > NOW() - INTERVAL '20 hours')`
        );
        const runs = [];
        for (const account of accounts) {
            // Una cuenta del proveedor demo en un entorno sin demo no se concilia (no es un fallo).
            if (!isAvailable(account.provider)) continue;
            try {
                runs.push(await runAccount(account, { trigger: 'schedule' }));
            } catch (err) {
                logger.warn({ organizationId: account.organization_id, err: err.message }, '[bezpay] conciliación diaria');
            }
        }
        return { runs };
    } finally {
        if (locked) await client.query('SELECT pg_advisory_unlock($1)', [LOCK_KEY]).catch(() => {});
        client.release();
    }
}

let lastScheduledCheck = 0;
/** Llamada desde el worker cada pocos segundos: sólo mira de verdad cada BEZPAY_RECON_CHECK_MS. */
async function maybeRunScheduled(now = Date.now()) {
    if (process.env.BEZPAY_RECONCILIATION_DISABLED === 'true') return null;
    if (now - lastScheduledCheck < intEnv('BEZPAY_RECON_CHECK_MS', 10 * 60 * 1000)) return null;
    lastScheduledCheck = now;
    const out = await runDaily();
    const alerts = await opsAlerts();
    if (alerts.length) logger.warn({ alerts }, '[bezpay] alertas');
    return out;
}

// --- Consulta y resolución -----------------------------------------------------------

function publicItem(r) {
    return {
        id: r.id,
        object: 'reconciliation_item',
        providerRef: r.provider_ref,
        sourceRef: r.source_ref,
        category: r.category,
        paymentIntentId: r.payment_intent_id,
        amountMinor: Number(r.amount_minor),
        feeMinor: Number(r.fee_minor),
        applicationFeeMinor: Number(r.application_fee_minor),
        netMinor: Number(r.net_minor),
        currency: r.currency,
        occurredAt: r.occurred_at,
        payoutRef: r.payout_ref,
        status: r.status,
        exceptionCode: r.exception_code,
        exceptionDetail: r.exception_detail,
        resolvedAt: r.resolved_at,
        resolvedBy: r.resolved_by,
        resolutionNote: r.resolution_note,
        createdAt: r.created_at,
        updatedAt: r.updated_at,
    };
}

function publicBatch(r) {
    return {
        id: r.id,
        object: 'settlement',
        providerRef: r.provider_ref,
        amountMinor: Number(r.amount_minor),
        currency: r.currency,
        status: r.status,
        arrivalDate: r.arrival_date,
        linesNetMinor: r.lines_net_minor === null ? null : Number(r.lines_net_minor),
        bezpayNetMinor: r.bezpay_net_minor === null ? null : Number(r.bezpay_net_minor),
        linesCount: r.lines_count,
        createdAt: r.created_at,
        updatedAt: r.updated_at,
    };
}

const ITEM_FILTERS = {
    open: "status = 'exception' AND resolved_at IS NULL",
    exception: "status = 'exception'",
    matched: "status = 'matched'",
    external: "status = 'external'",
};

async function page(sql, params, limit, cursor, alias = '') {
    const lim = Math.min(Math.max(Number(limit) || 25, 1), 100);
    const p = [...params];
    let extra = '';
    if (cursor) {
        const c = intents.decodeCursor(cursor);
        p.push(c.ts, c.id);
        extra = ` AND (${alias}created_at, ${alias}id) < ($${p.length - 1}::timestamptz, $${p.length}::uuid)`;
    }
    p.push(lim + 1);
    const { rows } = await db.query(sql.replace('/*cursor*/', extra).replace('/*limit*/', `$${p.length}`), p);
    const out = rows.slice(0, lim);
    return { rows: out, nextCursor: rows.length > lim ? intents.encodeCursor(out[out.length - 1]) : null };
}

async function listItems({ organizationId, filter = 'open', limit, cursor }) {
    const where = ITEM_FILTERS[filter];
    if (!where) throw new BezPayError('invalid_filter', `filter debe ser uno de: ${Object.keys(ITEM_FILTERS).join(', ')}`, { status: 422 });
    const r = await page(
        `SELECT * FROM bezpay_reconciliation_items WHERE organization_id = $1 AND ${where} /*cursor*/
         ORDER BY created_at DESC, id DESC LIMIT /*limit*/`,
        [organizationId], limit, cursor
    );
    return { data: r.rows.map(publicItem), nextCursor: r.nextCursor };
}

async function listRuns({ organizationId, limit = 10 }) {
    const lim = Math.min(Math.max(Number(limit) || 10, 1), 50);
    const { rows } = await db.query(
        `SELECT * FROM bezpay_reconciliation_runs WHERE organization_id = $1 ORDER BY started_at DESC, id DESC LIMIT $2`,
        [organizationId, lim]
    );
    return { data: rows.map(publicRun) };
}

async function listSettlements({ organizationId, limit, cursor }) {
    const r = await page(
        `SELECT * FROM bezpay_settlement_batches WHERE organization_id = $1 /*cursor*/
         ORDER BY created_at DESC, id DESC LIMIT /*limit*/`,
        [organizationId], limit, cursor
    );
    return { data: r.rows.map(publicBatch), nextCursor: r.nextCursor };
}

async function getSettlement({ organizationId, settlementId }) {
    const { rows } = await db.query(
        'SELECT * FROM bezpay_settlement_batches WHERE id = $1 AND organization_id = $2',
        [settlementId, organizationId]
    );
    if (!rows.length) throw new BezPayError('not_found', 'Liquidación no encontrada', { status: 404 });
    const { rows: lines } = await db.query(
        `SELECT provider_ref, category, payment_intent_id, net_minor FROM bezpay_settlement_lines
         WHERE batch_id = $1 ORDER BY provider_ref`,
        [settlementId]
    );
    return {
        ...publicBatch(rows[0]),
        lines: lines.map((l) => ({ providerRef: l.provider_ref, category: l.category, paymentIntentId: l.payment_intent_id, netMinor: Number(l.net_minor) })),
    };
}

/** Marca una excepción como revisada. La nota es obligatoria y queda auditada. */
async function resolveException({ organizationId, itemId, userId, note }) {
    const text = String(note || '').trim();
    if (text.length < 3) throw new BezPayError('note_required', 'Explica cómo se ha resuelto la excepción', { status: 422 });
    const { rows } = await db.query(
        `UPDATE bezpay_reconciliation_items
         SET resolved_at = NOW(), resolved_by = $3, resolution_note = $4, updated_at = NOW()
         WHERE id = $1 AND organization_id = $2 AND status = 'exception' AND resolved_at IS NULL
         RETURNING *`,
        [itemId, organizationId, userId ? String(userId) : null, text.slice(0, 500)]
    );
    if (!rows.length) {
        const { rows: exists } = await db.query(
            'SELECT status, resolved_at FROM bezpay_reconciliation_items WHERE id = $1 AND organization_id = $2',
            [itemId, organizationId]
        );
        if (!exists.length) throw new BezPayError('not_found', 'Movimiento no encontrado', { status: 404 });
        throw new BezPayError('not_open_exception', 'El movimiento no es una excepción abierta', { status: 409 });
    }
    await securityAudit.registrar({
        eventType: 'bezpay.reconciliation.resolved',
        actor: userId ? String(userId) : null,
        payload: { organizationId, itemId, exceptionCode: rows[0].exception_code, providerRef: rows[0].provider_ref },
    });
    return publicItem(rows[0]);
}

// --- Alertas -------------------------------------------------------------------------

/** Alertas de una organización: lo que alguien debería mirar hoy. */
async function alerts(organizationId) {
    const unknownMin = intEnv('BEZPAY_ALERT_UNKNOWN_MINUTES', 30);
    const webhookMin = intEnv('BEZPAY_ALERT_WEBHOOK_MINUTES', 15);
    const { rows: [r] } = await db.query(
        `SELECT
             (SELECT COUNT(*) FROM bezpay_payment_intents
              WHERE organization_id = $1 AND status = 'unknown' AND updated_at < NOW() - make_interval(mins => $2))::int AS unknown,
             (SELECT COUNT(*) FROM bezpay_provider_events e
              JOIN bezpay_merchant_accounts a ON a.provider = e.provider AND a.provider_account_ref = e.account_ref
              WHERE a.organization_id = $1
                AND (e.status = 'dead' OR (e.status = 'pending' AND e.received_at < NOW() - make_interval(mins => $3))))::int AS webhooks,
             (SELECT COUNT(*) FROM bezpay_reconciliation_items
              WHERE organization_id = $1 AND status = 'exception' AND resolved_at IS NULL)::int AS exceptions,
             (SELECT COUNT(*) FROM bezpay_reconciliation_items
              WHERE organization_id = $1 AND status = 'exception' AND resolved_at IS NULL
                AND exception_code IN ('payout_total_mismatch', 'payout_failed'))::int AS payouts,
             (SELECT status FROM bezpay_reconciliation_runs WHERE organization_id = $1 ORDER BY started_at DESC LIMIT 1) AS last_run,
             (SELECT MAX(finished_at) FROM bezpay_reconciliation_runs WHERE organization_id = $1 AND status = 'completed') AS last_ok,
             EXISTS (SELECT 1 FROM bezpay_merchant_accounts WHERE organization_id = $1 AND status IN ('active', 'restricted')) AS has_account`,
        [organizationId, unknownMin, webhookMin]
    );
    const out = [];
    if (r.unknown) out.push({ code: 'payments_unknown', severity: 'high', count: r.unknown, message: `${r.unknown} pago(s) llevan más de ${unknownMin} min sin estado confirmado` });
    if (r.webhooks) out.push({ code: 'webhooks_unprocessed', severity: 'high', count: r.webhooks, message: `${r.webhooks} aviso(s) del PSP sin procesar` });
    if (r.payouts) out.push({ code: 'settlement_mismatch', severity: 'high', count: r.payouts, message: `${r.payouts} liquidación(es) no cuadran o han fallado` });
    if (r.exceptions) out.push({ code: 'reconciliation_exceptions', severity: 'medium', count: r.exceptions, message: `${r.exceptions} excepción(es) de conciliación por revisar` });
    if (r.last_run === 'failed') out.push({ code: 'reconciliation_failed', severity: 'medium', count: 1, message: 'La última conciliación ha fallado' });
    if (r.has_account && (!r.last_ok || new Date(r.last_ok).getTime() < Date.now() - 2 * DAY)) {
        out.push({ code: 'reconciliation_stale', severity: 'low', count: 1, message: 'No hay una conciliación completa en las últimas 48 h' });
    }
    return { data: out };
}

/** Alertas de operación de BeZhas (todas las organizaciones). Sólo para logs y el worker. */
async function opsAlerts() {
    const { rows: [r] } = await db.query(
        `SELECT
             (SELECT COUNT(*) FROM bezpay_webhook_rejections WHERE received_at > NOW() - INTERVAL '1 hour')::int AS rejected,
             (SELECT COUNT(*) FROM bezpay_provider_events WHERE status = 'dead')::int AS dead,
             (SELECT COUNT(*) FROM bezpay_payment_intents
              WHERE status = 'unknown' AND updated_at < NOW() - make_interval(mins => $1))::int AS unknown`,
        [intEnv('BEZPAY_ALERT_UNKNOWN_MINUTES', 30)]
    );
    const out = [];
    if (r.rejected >= intEnv('BEZPAY_ALERT_REJECTIONS_PER_HOUR', 10)) out.push({ code: 'webhook_signature_failures', count: r.rejected });
    if (r.dead) out.push({ code: 'webhooks_dead', count: r.dead });
    if (r.unknown) out.push({ code: 'payments_unknown', count: r.unknown });
    return out;
}

/** Guarda un webhook rechazado (sin contenido) para la alerta de errores de firma. */
async function recordWebhookRejection(provider, reason) {
    await db.query(
        'INSERT INTO bezpay_webhook_rejections (provider, reason) VALUES ($1, $2)',
        [String(provider).slice(0, 30), String(reason || 'unknown').slice(0, 60)]
    );
    // Se conservan 30 días.
    if (Math.random() < 0.01) {
        await db.query(`DELETE FROM bezpay_webhook_rejections WHERE received_at < NOW() - INTERVAL '30 days'`);
    }
}

module.exports = {
    EXCEPTION_CODES, classify, payoutTotals,
    processTxn, runAccount, runManual, runDaily, maybeRunScheduled,
    listItems, listRuns, listSettlements, getSettlement, resolveException,
    alerts, opsAlerts, recordWebhookRejection,
    publicItem, publicRun, publicBatch,
    _resetScheduleForTests: () => { lastScheduledCheck = 0; },
};
