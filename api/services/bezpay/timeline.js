'use strict';

/**
 * Línea de tiempo de un pago para el panel del comercio: intentos en el PSP,
 * webhooks recibidos (sólo tipo y estado de proceso; el contenido redactado no
 * se expone), devoluciones y disputas.
 */

const db = require('../../db/pool');
const intents = require('./intents');
const { publicRefund } = require('./refunds');

async function timeline({ organizationId, intentId }) {
    const paymentIntent = await intents.getIntent({ organizationId, intentId }); // 404 si no es suyo
    const [attempts, events, refunds, disputes] = await Promise.all([
        db.query(
            `SELECT id, provider, status, method, failure_code, created_at, updated_at
             FROM bezpay_payment_attempts WHERE payment_intent_id = $1 ORDER BY created_at, id`,
            [intentId]
        ),
        db.query(
            `SELECT e.event_type, e.status, e.received_at, e.processed_at
             FROM bezpay_provider_events e
             WHERE EXISTS (
                 SELECT 1 FROM bezpay_payment_attempts a
                 WHERE a.payment_intent_id = $1 AND a.provider = e.provider AND a.provider_account_ref = e.account_ref
                   AND (e.object_ref = a.provider_ref OR e.payload_redacted->>'paymentRef' = a.provider_payment_ref)
             )
             ORDER BY e.received_at, e.id`,
            [intentId]
        ),
        db.query('SELECT * FROM bezpay_refunds WHERE payment_intent_id = $1 ORDER BY created_at, id', [intentId]),
        db.query(
            `SELECT status, amount_minor, currency, due_at, created_at, updated_at
             FROM bezpay_disputes WHERE payment_intent_id = $1 ORDER BY created_at`,
            [intentId]
        ),
    ]);
    return {
        paymentIntent,
        attempts: attempts.rows.map((a) => ({
            id: a.id, provider: a.provider, status: a.status, method: a.method, failureCode: a.failure_code,
            createdAt: a.created_at, updatedAt: a.updated_at,
        })),
        events: events.rows.map((e) => ({ type: e.event_type, processing: e.status, receivedAt: e.received_at, processedAt: e.processed_at })),
        refunds: refunds.rows.map(publicRefund),
        disputes: disputes.rows.map((d) => ({
            status: d.status, amountMinor: d.amount_minor === null ? null : Number(d.amount_minor), currency: d.currency,
            dueAt: d.due_at, createdAt: d.created_at, updatedAt: d.updated_at,
        })),
    };
}

module.exports = { timeline };
