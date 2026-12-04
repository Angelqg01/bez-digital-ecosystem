'use strict';

/**
 * Libro de doble partida de BEZ-Pay (Fase 2).
 *
 * ES UN REGISTRO CONTABLE, NO UN SALDO DISPONIBLE. Refleja lo que el PSP ha cobrado,
 * devuelto o retenido en la cuenta conectada del comercio. El dinero está en Stripe,
 * a nombre del comercio; nada de este módulo permite moverlo ni prometerlo.
 *
 * Cada cambio de estado de un pago genera sus asientos dentro de la MISMA transacción
 * SQL que el cambio (recordTransition recibe el cliente de esa transacción). La base
 * rechaza al COMMIT un asiento que no cuadre por moneda, y cualquier UPDATE/DELETE.
 *
 * Plan de cuentas por organización y moneda (signo: + debe, − haber):
 *   psp_receivable  cobrado y pendiente de liquidar en el PSP (activo)
 *   sales           ventas brutas (ingreso)
 *   platform_fee    comisión de BeZhas (application_fee) (gasto del comercio)
 *   psp_fees        comisiones del PSP (gasto; se apunta en la conciliación, Fase 4)
 *   refunds         devoluciones (minora ventas)
 *   disputes        importes retenidos por disputas
 *   settled         liquidado al banco del comercio (Fase 4)
 */

const sm = require('./stateMachine');

const ACCOUNT_CODES = Object.freeze(['psp_receivable', 'sales', 'platform_fee', 'psp_fees', 'refunds', 'disputes', 'settled']);
const NOTE = 'Registro contable de lo cobrado por el proveedor de pagos en la cuenta del comercio. No es un saldo disponible ni un depósito en BeZhas.';

const paid = (status) => sm.PAID.includes(status);
const n = (v) => Number(v || 0);

/**
 * Asientos que corresponden a pasar de `before` a `after` (filas de bezpay_payment_intents).
 * Función pura: la usa recordTransition y la prueban los tests de propiedades.
 *
 * @param {object} before
 * @param {object} after
 * @param {{ disputeRef?: string, disputeAmountMinor?: number, disputeOutstandingMinor?: number }} [ctx]
 * @returns {Array<{ type: string, sourceRef: string, description: string, lines: Array<{ code: string, amountMinor: number }> }>}
 */
function planEntries(before, after, ctx = {}) {
    const out = [];
    const id = after.id;
    const amount = n(after.amount_minor);
    const fee = Math.min(n(after.application_fee_minor), amount);

    // 1. Cobro confirmado por primera vez.
    if (!paid(before.status) && paid(after.status)) {
        const lines = [{ code: 'sales', amountMinor: -amount }];
        if (amount - fee > 0) lines.push({ code: 'psp_receivable', amountMinor: amount - fee });
        if (fee > 0) lines.push({ code: 'platform_fee', amountMinor: fee });
        out.push({ type: 'payment_captured', sourceRef: `payment:${id}`, description: 'Cobro confirmado por el PSP', lines });
    }

    // 2. Devoluciones: el PSP informa del importe devuelto ACUMULADO; se apunta la diferencia.
    const refundedBefore = paid(before.status) ? n(before.amount_refunded_minor) : 0;
    const refundedAfter = n(after.amount_refunded_minor);
    const delta = refundedAfter - refundedBefore;
    if (paid(after.status) && delta > 0) {
        out.push({
            type: 'refund',
            sourceRef: `refund:${id}:${refundedAfter}`,
            description: `Devolución (acumulado ${refundedAfter})`,
            lines: [{ code: 'refunds', amountMinor: delta }, { code: 'psp_receivable', amountMinor: -delta }],
        });
    }

    // 3. Disputa abierta: el PSP retiene el importe disputado.
    if (before.status !== 'disputed' && after.status === 'disputed') {
        const remaining = Math.max(amount - refundedAfter, 0);
        const disputed = Math.min(Number.isSafeInteger(ctx.disputeAmountMinor) ? ctx.disputeAmountMinor : remaining, remaining);
        if (disputed > 0) {
            const ref = ctx.disputeRef || `${id}:${n(ctx.disputeSeq)}`;
            out.push({
                type: 'dispute_opened',
                sourceRef: `dispute:${ref}`,
                description: 'Importe retenido por una disputa',
                lines: [{ code: 'disputes', amountMinor: disputed }, { code: 'psp_receivable', amountMinor: -disputed }],
            });
        }
    }

    // 4. Disputa resuelta a favor del comercio: se libera lo retenido.
    if (before.status === 'disputed' && after.status !== 'disputed') {
        const held = n(ctx.disputeOutstandingMinor);
        const won = after.status === 'succeeded' || after.status === 'partially_refunded';
        if (won && held > 0) {
            const ref = ctx.disputeRef || `${id}:${n(ctx.disputeSeq)}`;
            out.push({
                type: 'dispute_won',
                sourceRef: `dispute_won:${ref}`,
                description: 'Disputa ganada: se libera lo retenido',
                lines: [{ code: 'psp_receivable', amountMinor: held }, { code: 'disputes', amountMinor: -held }],
            });
        }
    }
    return out;
}

async function accountId(c, organizationId, code, currency) {
    await c.query(
        `INSERT INTO bezpay_ledger_accounts (organization_id, code, currency) VALUES ($1, $2, $3)
         ON CONFLICT (organization_id, code, currency) DO NOTHING`,
        [organizationId, code, currency]
    );
    const { rows } = await c.query(
        'SELECT id FROM bezpay_ledger_accounts WHERE organization_id = $1 AND code = $2 AND currency = $3',
        [organizationId, code, currency]
    );
    return rows[0].id;
}

/**
 * Persiste un asiento. Idempotente por (organización, source_ref).
 * @returns {Promise<boolean>} true si se creó
 */
async function postEntry(c, { organizationId, paymentIntentId = null, currency, entry }) {
    const sum = entry.lines.reduce((s, l) => s + l.amountMinor, 0);
    if (sum !== 0 || entry.lines.length < 2 || entry.lines.some((l) => !Number.isSafeInteger(l.amountMinor) || l.amountMinor === 0)) {
        throw new Error(`Asiento ${entry.type} descuadrado o con líneas inválidas`);
    }
    const { rows } = await c.query(
        `INSERT INTO bezpay_journal_entries (organization_id, payment_intent_id, entry_type, source_ref, description)
         VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (organization_id, source_ref) DO NOTHING
         RETURNING id`,
        [organizationId, paymentIntentId, entry.type, entry.sourceRef, entry.description || null]
    );
    if (!rows.length) return false;
    for (const line of entry.lines) {
        const acc = await accountId(c, organizationId, line.code, currency);
        await c.query(
            'INSERT INTO bezpay_journal_lines (entry_id, account_id, currency, amount_minor) VALUES ($1, $2, $3, $4)',
            [rows[0].id, acc, currency, line.amountMinor]
        );
    }
    return true;
}

/** Importe aún retenido por disputas de un pago (saldo de la cuenta disputes para ese pago). */
async function disputeOutstanding(c, intentId) {
    const { rows } = await c.query(
        `SELECT COALESCE(SUM(l.amount_minor), 0)::bigint AS held
         FROM bezpay_journal_lines l
         JOIN bezpay_journal_entries e ON e.id = l.entry_id
         JOIN bezpay_ledger_accounts a ON a.id = l.account_id
         WHERE e.payment_intent_id = $1 AND a.code = 'disputes'`,
        [intentId]
    );
    return Number(rows[0].held);
}

async function disputeCount(c, intentId) {
    const { rows } = await c.query(
        `SELECT COUNT(*)::int AS n FROM bezpay_journal_entries WHERE payment_intent_id = $1 AND entry_type = 'dispute_opened'`,
        [intentId]
    );
    return rows[0].n;
}

/**
 * Genera los asientos de un cambio de estado. Llamar con el cliente de la transacción
 * que hace el UPDATE de la intención, después del UPDATE.
 * @returns {Promise<number>} asientos creados
 */
async function recordTransition(c, before, after, ctx = {}) {
    if (!before || !after) return 0;
    const full = { ...ctx };
    if (before.status === 'disputed' && after.status !== 'disputed') {
        full.disputeOutstandingMinor = await disputeOutstanding(c, after.id);
        full.disputeSeq = Math.max((await disputeCount(c, after.id)) - 1, 0);
    } else if (before.status !== 'disputed' && after.status === 'disputed') {
        full.disputeSeq = await disputeCount(c, after.id);
    }
    let created = 0;
    for (const entry of planEntries(before, after, full)) {
        if (await postEntry(c, { organizationId: after.organization_id, paymentIntentId: after.id, currency: after.currency, entry })) created += 1;
    }
    return created;
}

/** Saldos contables por cuenta y moneda de una organización. */
async function balances(query, organizationId) {
    const { rows } = await query(
        `SELECT a.code, a.currency, COALESCE(SUM(l.amount_minor), 0)::bigint AS balance
         FROM bezpay_ledger_accounts a
         LEFT JOIN bezpay_journal_lines l ON l.account_id = a.id
         WHERE a.organization_id = $1
         GROUP BY a.code, a.currency
         ORDER BY a.currency, a.code`,
        [organizationId]
    );
    return {
        kind: 'accounting_record',
        note: NOTE,
        accounts: rows.map((r) => ({ code: r.code, currency: r.currency, balanceMinor: Number(r.balance) })),
    };
}

/** Asientos de un pago, con sus líneas, en orden cronológico. */
async function entriesForIntent(query, organizationId, intentId) {
    const { rows } = await query(
        `SELECT e.id, e.entry_type, e.source_ref, e.description, e.occurred_at,
                a.code, l.currency, l.amount_minor
         FROM bezpay_journal_entries e
         JOIN bezpay_journal_lines l ON l.entry_id = e.id
         JOIN bezpay_ledger_accounts a ON a.id = l.account_id
         WHERE e.organization_id = $1 AND e.payment_intent_id = $2
         ORDER BY e.occurred_at, e.created_at, e.id, l.id`,
        [organizationId, intentId]
    );
    const byId = new Map();
    for (const r of rows) {
        if (!byId.has(r.id)) {
            byId.set(r.id, { id: r.id, type: r.entry_type, description: r.description, occurredAt: r.occurred_at, lines: [] });
        }
        byId.get(r.id).lines.push({ account: r.code, currency: r.currency, amountMinor: Number(r.amount_minor) });
    }
    return { kind: 'accounting_record', note: NOTE, entries: [...byId.values()] };
}

module.exports = { ACCOUNT_CODES, NOTE, planEntries, postEntry, recordTransition, balances, entriesForIntent };
