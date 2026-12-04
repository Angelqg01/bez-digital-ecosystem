'use strict';

/**
 * Devoluciones de BEZ-Pay con doble aprobación (Fase 3).
 *
 *   1. Un miembro con rol financiero la pide. Se comprueba, con la intención
 *      bloqueada, que el importe cabe en lo cobrado menos lo ya devuelto o en curso.
 *   2. Si el importe alcanza el umbral (BEZPAY_REFUND_APPROVAL_THRESHOLD_MINOR,
 *      decisión D4), queda 'pending_approval' hasta que OTRA persona la apruebe.
 *   3. Al ejecutarla se llama al PSP con una clave de idempotencia estable: si no
 *      responde queda 'unknown' y el barrido repite con la MISMA clave (nunca se
 *      devuelve dos veces).
 *   4. Cuando el PSP la confirma, el importe acumulado pasa a la intención y al libro.
 *
 * Todo paso queda en security_audit_log (encadenado por hash).
 */

const crypto = require('crypto');
const db = require('../../db/pool');
const logger = require('../../utils/logger');
const securityAudit = require('../securityAudit');
const { getAdapter } = require('./adapters');
const { BezPayError, ProviderError } = require('./errors');
const { validateAmountMinor } = require('./money');
const intents = require('./intents');
const events = require('./events');

const REFUNDABLE = ['succeeded', 'partially_refunded'];
const IN_FLIGHT = ['pending_approval', 'requested', 'pending', 'unknown'];

function approvalThreshold() {
    const raw = process.env.BEZPAY_REFUND_APPROVAL_THRESHOLD_MINOR;
    const v = raw === undefined || raw === '' ? 50000 : Number(raw);
    return Number.isSafeInteger(v) && v >= 0 ? v : 50000;
}

function publicRefund(r) {
    return {
        id: r.id,
        object: 'refund',
        paymentIntentId: r.payment_intent_id,
        status: r.status,
        amountMinor: Number(r.amount_minor),
        currency: r.currency,
        reason: r.reason,
        requestedBy: r.requested_by,
        failureCode: r.failure_code || null,
        createdAt: r.created_at,
        updatedAt: r.updated_at,
    };
}

function audit(eventType, actor, refund, extra = {}) {
    return securityAudit.registrar({
        eventType,
        actor: actor ? String(actor) : null,
        payload: {
            organizationId: refund.organization_id,
            refundId: refund.id,
            paymentIntentId: refund.payment_intent_id,
            amountMinor: Number(refund.amount_minor),
            currency: refund.currency,
            status: refund.status,
            ...extra,
        },
    });
}

/** Pasa a la intención (y al libro) lo devuelto confirmado por el PSP. */
async function syncIntentRefunds(intentId) {
    const { rows } = await db.query(
        `SELECT i.amount_minor, COALESCE(SUM(r.amount_minor) FILTER (WHERE r.status = 'succeeded'), 0)::bigint AS done
         FROM bezpay_payment_intents i LEFT JOIN bezpay_refunds r ON r.payment_intent_id = i.id
         WHERE i.id = $1 GROUP BY i.amount_minor`,
        [intentId]
    );
    if (!rows.length) return null;
    const done = Number(rows[0].done);
    if (done <= 0) return null;
    const total = Number(rows[0].amount_minor);
    return intents.applyIntentStatus(intentId, done >= total ? 'refunded' : 'partially_refunded', { amountRefundedMinor: Math.min(done, total) });
}

async function setRefund(id, fields) {
    return intents.withTransaction(async (c) => {
        const { rows } = await c.query(
            `UPDATE bezpay_refunds
             SET status = $2, provider_ref = COALESCE(provider_ref, $3), failure_code = COALESCE($4, failure_code), updated_at = NOW()
             WHERE id = $1 RETURNING *`,
            [id, fields.status, fields.providerRef || null, fields.failureCode || null]
        );
        if (rows[0]) await events.recordRefund(c, rows[0]);
        return rows[0];
    });
}

/** Llama al PSP. Sólo para devoluciones 'requested' o 'unknown'. */
async function executeRefund(refundId) {
    const { rows } = await db.query(
        `SELECT r.*, a.provider, a.provider_account_ref, a.provider_payment_ref
         FROM bezpay_refunds r
         JOIN LATERAL (
             SELECT provider, provider_account_ref, provider_payment_ref FROM bezpay_payment_attempts
             WHERE payment_intent_id = r.payment_intent_id AND provider_payment_ref IS NOT NULL
             ORDER BY created_at DESC, id DESC LIMIT 1
         ) a ON TRUE
         WHERE r.id = $1`,
        [refundId]
    );
    const r = rows[0];
    if (!r) throw new BezPayError('refund_not_executable', 'El pago no tiene un cargo en el proveedor que devolver', { status: 409 });
    if (!['requested', 'unknown'].includes(r.status)) return r;

    let updated;
    try {
        const res = await getAdapter(r.provider).refundPayment({
            accountRef: r.provider_account_ref,
            providerPaymentRef: r.provider_payment_ref,
            amountMinor: Number(r.amount_minor),
            idempotencyKey: r.provider_idempotency_key,
            reason: r.reason,
        });
        updated = await setRefund(r.id, { status: res.status, providerRef: res.providerRef });
    } catch (err) {
        if (!(err instanceof ProviderError)) throw err;
        updated = await setRefund(r.id, { status: err.definitive ? 'failed' : 'unknown', failureCode: err.code || null });
    }
    if (updated.status === 'succeeded') await syncIntentRefunds(updated.payment_intent_id);
    if (updated.status !== r.status) await audit(`bezpay.refund.${updated.status}`, null, updated);
    return updated;
}

/**
 * Pide una devolución. Devuelve la devolución pública (estado 'pending_approval'
 * si necesita la segunda firma).
 */
async function requestRefund({ organizationId, userId, intentId, input = {}, forceApproval = false }) {
    const amountMinor = validateAmountMinor(input.amountMinor, { min: 1 });
    const reason = input.reason ? String(input.reason).slice(0, 300) : null;
    const refundId = crypto.randomUUID();
    // Lo que pide un agente (MCP) espera SIEMPRE a una persona, sea cual sea el importe.
    const needsApproval = forceApproval || amountMinor >= approvalThreshold();

    const refund = await intents.withTransaction(async (c) => {
        const i = (await c.query(
            'SELECT * FROM bezpay_payment_intents WHERE id = $1 AND organization_id = $2 FOR UPDATE',
            [intentId, organizationId]
        )).rows[0];
        if (!i) throw new BezPayError('not_found', 'Intención de pago no encontrada', { status: 404 });
        if (!REFUNDABLE.includes(i.status)) {
            throw new BezPayError('not_refundable', `No se puede devolver un pago en estado ${i.status}`, { status: 409 });
        }
        const { rows } = await c.query(
            `SELECT COALESCE(SUM(amount_minor), 0)::bigint AS busy FROM bezpay_refunds
             WHERE payment_intent_id = $1 AND status = ANY($2::text[])`,
            [i.id, IN_FLIGHT]
        );
        const available = Number(i.amount_minor) - Number(i.amount_refunded_minor) - Number(rows[0].busy);
        if (amountMinor > available) {
            throw new BezPayError('amount_exceeds_refundable', `Sólo quedan ${Math.max(available, 0)} unidades por devolver`, { status: 422 });
        }
        const row = (await c.query(
            `INSERT INTO bezpay_refunds
                 (id, organization_id, payment_intent_id, amount_minor, currency, status, reason, requested_by, provider_idempotency_key)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
             RETURNING *`,
            [refundId, organizationId, i.id, amountMinor, i.currency, needsApproval ? 'pending_approval' : 'requested', reason,
                String(userId), `bezpay_ref_${refundId}`]
        )).rows[0];
        await events.recordRefund(c, row);
        return row;
    });
    await audit('bezpay.refund.requested', userId, refund, { needsApproval, forceApproval, threshold: approvalThreshold() });
    if (needsApproval) return publicRefund(refund);
    return publicRefund(await executeRefund(refund.id));
}

async function decide({ organizationId, userId, refundId, decision, note }) {
    const refund = await intents.withTransaction(async (c) => {
        const r = (await c.query(
            'SELECT * FROM bezpay_refunds WHERE id = $1 AND organization_id = $2 FOR UPDATE',
            [refundId, organizationId]
        )).rows[0];
        if (!r) throw new BezPayError('not_found', 'Devolución no encontrada', { status: 404 });
        if (r.status !== 'pending_approval') {
            throw new BezPayError('not_pending_approval', `La devolución está en estado ${r.status}`, { status: 409 });
        }
        if (String(r.requested_by) === String(userId)) {
            throw new BezPayError('self_approval', 'La aprueba o rechaza otra persona, no quien la pidió', { status: 403 });
        }
        await c.query(
            `INSERT INTO bezpay_approvals (organization_id, subject_type, subject_id, requested_by, decided_by, decision, note)
             VALUES ($1, 'refund', $2, $3, $4, $5, $6)`,
            [organizationId, r.id, r.requested_by, String(userId), decision, note ? String(note).slice(0, 300) : null]
        );
        const row = (await c.query(
            'UPDATE bezpay_refunds SET status = $2, updated_at = NOW() WHERE id = $1 RETURNING *',
            [r.id, decision === 'approved' ? 'requested' : 'rejected']
        )).rows[0];
        await events.recordRefund(c, row);
        return row;
    });
    await audit(`bezpay.refund.${decision}`, userId, refund, { requestedBy: refund.requested_by });
    if (decision === 'rejected') return publicRefund(refund);
    return publicRefund(await executeRefund(refund.id));
}

const approveRefund = (args) => decide({ ...args, decision: 'approved' });
const rejectRefund = (args) => decide({ ...args, decision: 'rejected' });

async function listRefunds({ organizationId, status, intentId, limit = 50 }) {
    const params = [organizationId];
    let where = 'organization_id = $1';
    if (status) {
        params.push(String(status));
        where += ` AND status = $${params.length}`;
    }
    if (intentId) {
        params.push(intentId);
        where += ` AND payment_intent_id = $${params.length}`;
    }
    params.push(Math.min(Math.max(Number(limit) || 50, 1), 200));
    const { rows } = await db.query(
        `SELECT * FROM bezpay_refunds WHERE ${where} ORDER BY created_at DESC, id DESC LIMIT $${params.length}`,
        params
    );
    return { data: rows.map(publicRefund) };
}

/**
 * Barrido: repite las 'requested'/'unknown' (misma clave, sin duplicar) y consulta al
 * PSP las 'pending' hasta que terminen.
 */
async function sweepRefunds({ limit = 50 } = {}) {
    const { rows } = await db.query(
        `SELECT r.*, a.provider, a.provider_account_ref
         FROM bezpay_refunds r
         JOIN LATERAL (
             SELECT provider, provider_account_ref FROM bezpay_payment_attempts
             WHERE payment_intent_id = r.payment_intent_id ORDER BY created_at DESC, id DESC LIMIT 1
         ) a ON TRUE
         WHERE r.status IN ('requested', 'unknown', 'pending') AND r.updated_at < NOW() - INTERVAL '1 minute'
         ORDER BY r.updated_at ASC LIMIT $1`,
        [limit]
    );
    let resolved = 0;
    for (const r of rows) {
        try {
            if (r.status === 'pending' && r.provider_ref) {
                const res = await getAdapter(r.provider).getRefund({ accountRef: r.provider_account_ref, providerRef: r.provider_ref });
                if (res.status === 'pending') {
                    await db.query('UPDATE bezpay_refunds SET updated_at = NOW() WHERE id = $1', [r.id]);
                    continue;
                }
                const u = await setRefund(r.id, { status: res.status, failureCode: res.failureCode });
                if (u.status === 'succeeded') await syncIntentRefunds(u.payment_intent_id);
                await audit(`bezpay.refund.${u.status}`, null, u);
                resolved += 1;
            } else if (r.status !== 'pending') {
                const u = await executeRefund(r.id);
                if (u.status !== r.status) resolved += 1;
                else await db.query('UPDATE bezpay_refunds SET updated_at = NOW() WHERE id = $1', [r.id]);
            }
        } catch (err) {
            if (!(err instanceof ProviderError)) logger.warn({ refundId: r.id, err: err.message }, '[bezpay] barrido de devoluciones');
        }
    }
    return { checked: rows.length, resolved };
}

module.exports = {
    approvalThreshold, requestRefund, approveRefund, rejectRefund, executeRefund, listRefunds, sweepRefunds,
    syncIntentRefunds, publicRefund,
};
