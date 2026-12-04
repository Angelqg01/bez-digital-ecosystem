'use strict';

/**
 * Eventos de BEZ-Pay para los comercios (Fase 7): webhooks salientes.
 *
 * 1. Quien cambia un estado llama a record*() con SU cliente de transacción: el evento
 *    queda en bezpay_event_outbox junto al cambio (migración 088). Clave única por
 *    organización → nunca dos veces el mismo evento.
 * 2. dispatchPending() (worker de BEZ-Pay) reparte cada evento a los webhooks activos de
 *    las apps de la organización (app_registry.enterprise_id = organizations.legacy_enterprise_id)
 *    suscritos a él, a «bezpay.*» o a «*», encolándolo en payment_webhook_deliveries.
 * 3. El envío firmado (X-BeZhas-Signature) y los reintentos los hace services/paymentWebhooks.
 *
 * Eventos (data siempre lleva eventId, organizationId y livemode):
 *   bezpay.payment.succeeded | failed | expired | cancelled | refunded | disputed
 *   bezpay.refund.pending_approval | succeeded | failed | rejected
 *   bezpay.settlement.paid | failed
 *   bezpay.reconciliation.exception
 *   bezpay.test                                   (sólo el botón «Enviar prueba» del panel)
 *
 * Nada de datos personales: identificadores, importes, estados y la referencia de pedido del comercio.
 */

const db = require('../../db/pool');
const logger = require('../../utils/logger');
const { matchesEvent } = require('../paymentWebhooks');

const PAYMENT_EVENTS = {
    succeeded: 'bezpay.payment.succeeded',
    failed: 'bezpay.payment.failed',
    expired: 'bezpay.payment.expired',
    cancelled: 'bezpay.payment.cancelled',
    partially_refunded: 'bezpay.payment.refunded',
    refunded: 'bezpay.payment.refunded',
    disputed: 'bezpay.payment.disputed',
};
const REFUND_EVENTS = {
    pending_approval: 'bezpay.refund.pending_approval',
    succeeded: 'bezpay.refund.succeeded',
    failed: 'bezpay.refund.failed',
    rejected: 'bezpay.refund.rejected',
};
const SETTLEMENT_EVENTS = { paid: 'bezpay.settlement.paid', failed: 'bezpay.settlement.failed' };

const EVENT_NAMES = [
    ...new Set([...Object.values(PAYMENT_EVENTS), ...Object.values(REFUND_EVENTS), ...Object.values(SETTLEMENT_EVENTS),
        'bezpay.reconciliation.exception', 'bezpay.test']),
];

const num = (v) => (v === null || v === undefined ? null : Number(v));

/** Guarda un evento en el buzón (idempotente por clave). `c` es el cliente de la transacción del cambio. */
async function record(c, { organizationId, key, name, data }) {
    const { rows } = await c.query(
        `INSERT INTO bezpay_event_outbox (organization_id, event_key, event_name, data)
         VALUES ($1, $2, $3, $4::jsonb)
         ON CONFLICT (organization_id, event_key) DO NOTHING
         RETURNING id`,
        [organizationId, String(key).slice(0, 200), name, JSON.stringify(data)]
    );
    return rows[0] ? rows[0].id : null;
}

/** Cambio de estado de un pago (desde intents.applyAttemptResult / applyIntentStatus). */
async function recordPaymentTransition(c, before, after) {
    const name = PAYMENT_EVENTS[after.status];
    if (!name) return null;
    const refunded = num(after.amount_refunded_minor) || 0;
    const statusChanged = before.status !== after.status;
    // Un reembolso parcial nuevo no cambia el estado (sigue partially_refunded) pero sí el importe devuelto.
    const refundGrew = name === PAYMENT_EVENTS.refunded && refunded > (num(before.amount_refunded_minor) || 0);
    if (!statusChanged && !refundGrew) return null;
    return record(c, {
        organizationId: after.organization_id,
        key: `payment:${after.id}:${after.status}${name === PAYMENT_EVENTS.refunded ? `:${refunded}` : ''}`,
        name,
        data: {
            payment: {
                id: after.id, status: after.status, amountMinor: num(after.amount_minor), currency: after.currency,
                amountRefundedMinor: refunded, applicationFeeMinor: num(after.application_fee_minor),
                orderRef: after.order_ref || null, paymentLinkId: after.payment_link_id || null,
                failureCode: after.failure_code || null,
            },
        },
    });
}

/** Cambio de estado de una devolución (desde refunds). */
async function recordRefund(c, refund) {
    const name = REFUND_EVENTS[refund.status];
    if (!name) return null;
    return record(c, {
        organizationId: refund.organization_id,
        key: `refund:${refund.id}:${refund.status}`,
        name,
        data: {
            refund: {
                id: refund.id, status: refund.status, paymentId: refund.payment_intent_id,
                amountMinor: num(refund.amount_minor), currency: refund.currency, failureCode: refund.failure_code || null,
            },
        },
    });
}

/** Liquidación al banco que llega a un estado final (desde reconciliation.processPayout). */
async function recordSettlement(c, batch) {
    const name = SETTLEMENT_EVENTS[batch.status];
    if (!name) return null;
    const lines = num(batch.lines_net_minor);
    return record(c, {
        organizationId: batch.organization_id,
        key: `settlement:${batch.id}:${batch.status}`,
        name,
        data: {
            settlement: {
                id: batch.id, status: batch.status, amountMinor: num(batch.amount_minor), currency: batch.currency,
                arrivalDate: batch.arrival_date, linesNetMinor: lines, bezpayNetMinor: num(batch.bezpay_net_minor),
                balanced: lines === null ? null : lines === num(batch.amount_minor),
            },
        },
    });
}

/** Excepción NUEVA de conciliación (desde reconciliation.upsertItem). */
async function recordReconciliationException(c, item) {
    if (item.status !== 'exception' || item.resolved_at) return null;
    return record(c, {
        organizationId: item.organization_id,
        key: `recon:${item.id}:${item.exception_code}`,
        name: 'bezpay.reconciliation.exception',
        data: {
            item: {
                id: item.id, category: item.category, exceptionCode: item.exception_code, detail: item.exception_detail,
                paymentId: item.payment_intent_id, netMinor: num(item.net_minor), currency: item.currency, occurredAt: item.occurred_at,
            },
        },
    });
}

const LIVEMODE_SQL = `EXISTS (SELECT 1 FROM bezpay_merchant_accounts m WHERE m.organization_id = $1 AND m.livemode)`;

/** Webhooks activos de las apps de la organización. */
async function orgHooks(q, organizationId) {
    const { rows } = await q(
        `SELECT w.id, w.events FROM payment_webhooks w
           JOIN app_registry a ON a.id = w.app_id
           JOIN organizations o ON o.legacy_enterprise_id = a.enterprise_id
          WHERE o.id = $1 AND w.is_active = TRUE AND a.is_active IS DISTINCT FROM FALSE`,
        [organizationId]
    );
    return rows;
}

function deliveryPayload(ev, livemode) {
    return {
        event: ev.event_name,
        data: { eventId: `bzev_${ev.id}`, organizationId: ev.organization_id, livemode, ...ev.data },
        createdAt: new Date(ev.created_at).toISOString(),
    };
}

/**
 * Reparte los eventos pendientes. Cada evento se marca como repartido en la MISMA
 * transacción que encola sus envíos: un fallo a medias se repite entero, nunca dos veces.
 */
async function dispatchPending({ limit = 50 } = {}) {
    const client = await db.getClient();
    let dispatched = 0;
    let deliveries = 0;
    try {
        await client.query('BEGIN');
        const { rows } = await client.query(
            `SELECT * FROM bezpay_event_outbox WHERE dispatched_at IS NULL
             ORDER BY id LIMIT $1 FOR UPDATE SKIP LOCKED`,
            [limit]
        );
        const hooksByOrg = new Map();
        for (const ev of rows) {
            if (!hooksByOrg.has(ev.organization_id)) {
                const hooks = await orgHooks((s, p) => client.query(s, p), ev.organization_id);
                const live = (await client.query(`SELECT ${LIVEMODE_SQL} AS live`, [ev.organization_id])).rows[0].live;
                hooksByOrg.set(ev.organization_id, { hooks, live });
            }
            const { hooks, live } = hooksByOrg.get(ev.organization_id);
            const targets = hooks.filter((h) => matchesEvent(h.events, ev.event_name));
            const payload = JSON.stringify(deliveryPayload(ev, live));
            for (const h of targets) {
                await client.query(
                    `INSERT INTO payment_webhook_deliveries (webhook_id, event_name, payload, bezpay_event_id)
                     VALUES ($1, $2, $3::jsonb, $4)`,
                    [h.id, ev.event_name, payload, ev.id]
                );
            }
            await client.query('UPDATE bezpay_event_outbox SET dispatched_at = NOW(), deliveries = $2 WHERE id = $1', [ev.id, targets.length]);
            dispatched += 1;
            deliveries += targets.length;
        }
        await client.query('COMMIT');
    } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        logger.warn({ err: err.message }, '[bezpay] reparto de eventos');
        throw err;
    } finally {
        client.release();
    }
    return { dispatched, deliveries };
}

// --- Panel del comercio -----------------------------------------------------------------

function publicEvent(r) {
    return {
        id: `bzev_${r.id}`,
        object: 'event',
        name: r.event_name,
        createdAt: r.created_at,
        dispatchedAt: r.dispatched_at,
        deliveries: {
            total: Number(r.deliveries),
            delivered: Number(r.delivered || 0),
            pending: Number(r.pending || 0),
            dead: Number(r.dead || 0),
        },
        data: r.data,
    };
}

async function listEvents({ organizationId, limit = 50, name }) {
    const lim = Math.min(Math.max(Number(limit) || 50, 1), 100);
    const params = [organizationId, lim];
    let where = 'e.organization_id = $1';
    if (name) { params.push(String(name)); where += ` AND e.event_name = $${params.length}`; }
    const { rows } = await db.query(
        `SELECT e.*,
                COUNT(d.id) FILTER (WHERE d.status = 'delivered') AS delivered,
                COUNT(d.id) FILTER (WHERE d.status = 'pending') AS pending,
                COUNT(d.id) FILTER (WHERE d.status = 'dead') AS dead
         FROM bezpay_event_outbox e
         LEFT JOIN payment_webhook_deliveries d ON d.bezpay_event_id = e.id
         WHERE ${where}
         GROUP BY e.id ORDER BY e.id DESC LIMIT $2`,
        params
    );
    return { object: 'list', data: rows.map(publicEvent) };
}

/** Vuelve a poner en cola los envíos fallidos (dead) de un evento de la organización. */
async function redeliverEvent({ organizationId, eventId }) {
    const id = Number(String(eventId).replace(/^bzev_/, ''));
    if (!Number.isSafeInteger(id) || id <= 0) return null;
    const { rows } = await db.query(
        `UPDATE payment_webhook_deliveries d
         SET status = 'pending', attempts = 0, next_attempt_at = NOW(), updated_at = NOW()
         FROM bezpay_event_outbox e
         WHERE d.bezpay_event_id = e.id AND e.id = $1 AND e.organization_id = $2 AND d.status = 'dead'
         RETURNING d.id`,
        [id, organizationId]
    );
    const exists = await db.query('SELECT 1 FROM bezpay_event_outbox WHERE id = $1 AND organization_id = $2', [id, organizationId]);
    if (!exists.rows.length) return null;
    return { requeued: rows.length };
}

module.exports = {
    EVENT_NAMES, PAYMENT_EVENTS, REFUND_EVENTS, SETTLEMENT_EVENTS,
    record, recordPaymentTransition, recordRefund, recordSettlement, recordReconciliationException,
    dispatchPending, listEvents, redeliverEvent, orgHooks, publicEvent, deliveryPayload,
};
