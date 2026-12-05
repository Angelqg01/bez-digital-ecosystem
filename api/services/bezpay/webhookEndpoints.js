'use strict';

/**
 * Endpoints de webhook de BEZ-Pay gestionados desde el panel del comercio (Fase 7).
 *
 * Son filas de payment_webhooks (el mismo sistema que /api/gateway/v1/webhooks): pertenecen a
 * una app de la organización y se firman con X-BeZhas-Signature, que @bezhas/connect
 * `webhooks.verify` ya sabe comprobar. Lo que añade el panel:
 *   - alta sin api-key, con la sesión de una persona con rol técnico de la organización;
 *   - sólo eventos de BEZ-Pay (o «bezpay.*»);
 *   - envío de prueba y lista de eventos con su estado de entrega (services/bezpay/events).
 *
 * La URL es del cliente: sólo https y sólo IPs públicas (utils/safeFetch.validarDestinoPublico).
 * El secreto se devuelve UNA vez, al crear; volver a dar de alta la misma URL lo rota.
 */

const crypto = require('crypto');
const db = require('../../db/pool');
const securityAudit = require('../securityAudit');
const { validarDestinoPublico } = require('../../utils/safeFetch');
const { generateSecret } = require('../paymentWebhooks');
const { BezPayError } = require('./errors');
const events = require('./events');

const WILDCARDS = ['bezpay.*', 'bezpay.payment.*', 'bezpay.refund.*', 'bezpay.settlement.*'];
const ALLOWED = new Set([...events.EVENT_NAMES.filter((n) => n !== 'bezpay.test'), ...WILDCARDS]);

function normalizeEvents(raw) {
    if (raw === undefined || raw === null || (Array.isArray(raw) && raw.length === 0)) return ['bezpay.*'];
    if (!Array.isArray(raw) || raw.length > 20) {
        throw new BezPayError('invalid_events', 'events debe ser una lista de eventos de BEZ-Pay', { status: 422 });
    }
    const out = [...new Set(raw.map(String))];
    const bad = out.filter((e) => !ALLOWED.has(e));
    if (bad.length) throw new BezPayError('invalid_events', `Eventos no válidos: ${bad.join(', ')}`, { status: 422 });
    return out;
}

const isBezPayHook = (evs) => (Array.isArray(evs) ? evs : []).some((e) => e === '*' || String(e).startsWith('bezpay.'));

function publicEndpoint(r) {
    return {
        id: r.id,
        object: 'webhook_endpoint',
        appId: r.app_id,
        appName: r.app_name,
        url: r.url,
        events: r.events,
        active: r.is_active,
        createdAt: r.created_at,
        last7d: r.delivered === undefined ? undefined : {
            delivered: Number(r.delivered || 0), pending: Number(r.pending || 0), dead: Number(r.dead || 0),
        },
        lastDeliveryAt: r.last_delivery_at || null,
        lastHttpStatus: r.last_http_status === undefined ? undefined : r.last_http_status,
    };
}

async function orgApps(organizationId) {
    const { rows } = await db.query(
        `SELECT a.id, a.app_name FROM app_registry a JOIN organizations o ON o.legacy_enterprise_id = a.enterprise_id
         WHERE o.id = $1 AND a.is_active IS DISTINCT FROM FALSE ORDER BY a.created_at`,
        [organizationId]
    );
    return rows;
}

async function listEndpoints({ organizationId }) {
    const { rows } = await db.query(
        `SELECT w.id, w.app_id, a.app_name, w.url, w.events, w.is_active, w.created_at,
                COUNT(d.id) FILTER (WHERE d.status = 'delivered') AS delivered,
                COUNT(d.id) FILTER (WHERE d.status = 'pending') AS pending,
                COUNT(d.id) FILTER (WHERE d.status = 'dead') AS dead,
                MAX(d.updated_at) FILTER (WHERE d.attempts > 0) AS last_delivery_at,
                (SELECT d2.last_http_status FROM payment_webhook_deliveries d2
                  WHERE d2.webhook_id = w.id AND d2.attempts > 0 ORDER BY d2.updated_at DESC LIMIT 1) AS last_http_status
         FROM payment_webhooks w
         JOIN app_registry a ON a.id = w.app_id
         JOIN organizations o ON o.legacy_enterprise_id = a.enterprise_id
         LEFT JOIN payment_webhook_deliveries d ON d.webhook_id = w.id AND d.created_at > NOW() - INTERVAL '7 days'
         WHERE o.id = $1
         GROUP BY w.id, a.app_name
         ORDER BY w.is_active DESC, w.created_at DESC`,
        [organizationId]
    );
    const apps = await orgApps(organizationId);
    return {
        object: 'list',
        data: rows.filter((r) => isBezPayHook(r.events)).map(publicEndpoint),
        apps: apps.map((a) => ({ id: a.id, name: a.app_name })),
        events: [...ALLOWED],
        deliveryEnabled: process.env.PAYMENTS_WEBHOOKS_ENABLED === 'true',
    };
}

async function createEndpoint({ organizationId, userId, input = {} }) {
    const evs = normalizeEvents(input.events);
    const url = String(input.url || '').trim();
    if (!/^https:\/\//i.test(url) || url.length > 2000) {
        throw new BezPayError('invalid_url', 'La URL del webhook debe ser https', { status: 422 });
    }
    try {
        await validarDestinoPublico(url);
    } catch (err) {
        throw new BezPayError('destination_not_allowed', err.message || 'Destino no permitido', { status: 422 });
    }
    const apps = await orgApps(organizationId);
    let app;
    if (input.appId) app = apps.find((a) => a.id === String(input.appId));
    else if (apps.length === 1) [app] = apps;
    if (!app) {
        throw new BezPayError(apps.length ? 'app_required' : 'no_app',
            apps.length ? 'Indica a qué app de la organización pertenece el webhook (appId)'
                : 'La organización no tiene ninguna app (api-key) a la que asociar el webhook', { status: 422 });
    }
    const secret = generateSecret();
    // Misma URL en la misma app: se rota el secreto y se SUMAN los eventos (puede recibir otros que no son de BEZ-Pay).
    const { rows } = await db.query(
        `INSERT INTO payment_webhooks (app_id, url, secret, events)
         VALUES ($1, $2, $3, $4::jsonb)
         ON CONFLICT (app_id, url) DO UPDATE SET
             secret = EXCLUDED.secret, is_active = TRUE,
             events = (SELECT jsonb_agg(DISTINCT e) FROM jsonb_array_elements(payment_webhooks.events || EXCLUDED.events) e)
         RETURNING id, app_id, url, events, is_active, created_at`,
        [app.id, url, secret, JSON.stringify(evs)]
    );
    await securityAudit.registrar({
        eventType: 'bezpay.webhook.created',
        actor: userId ? String(userId) : null,
        payload: { organizationId, webhookId: rows[0].id, appId: app.id, host: new URL(url).host, events: rows[0].events },
    });
    return {
        endpoint: publicEndpoint({ ...rows[0], app_name: app.app_name }),
        secret, // sólo ahora: no se puede volver a consultar
        signatureHeader: 'X-BeZhas-Signature-V2',
        signatureFormat: 'v1=<hex(hmacSha256(secret, `${X-BeZhas-Timestamp}.${rawBody}`))>',
        timestampHeader: 'X-BeZhas-Timestamp',
        toleranceSeconds: 300,
        legacySignatureHeader: 'X-BeZhas-Signature',
    };
}

async function loadOwned(organizationId, webhookId) {
    const id = Number(webhookId);
    if (!Number.isSafeInteger(id) || id <= 0) throw new BezPayError('not_found', 'Webhook no encontrado', { status: 404 });
    const { rows } = await db.query(
        `SELECT w.*, a.app_name FROM payment_webhooks w
           JOIN app_registry a ON a.id = w.app_id
           JOIN organizations o ON o.legacy_enterprise_id = a.enterprise_id
          WHERE w.id = $1 AND o.id = $2`,
        [id, organizationId]
    );
    if (!rows.length || !isBezPayHook(rows[0].events)) throw new BezPayError('not_found', 'Webhook no encontrado', { status: 404 });
    return rows[0];
}

async function disableEndpoint({ organizationId, userId, webhookId }) {
    const hook = await loadOwned(organizationId, webhookId);
    const { rows } = await db.query(
        'UPDATE payment_webhooks SET is_active = FALSE WHERE id = $1 RETURNING id, app_id, url, events, is_active, created_at',
        [hook.id]
    );
    await securityAudit.registrar({
        eventType: 'bezpay.webhook.disabled',
        actor: userId ? String(userId) : null,
        payload: { organizationId, webhookId: hook.id, host: new URL(hook.url).host },
    });
    return publicEndpoint({ ...rows[0], app_name: hook.app_name });
}

/** Encola un evento bezpay.test SÓLO para este webhook (aunque esté suscrito a otros eventos). */
async function sendTest({ organizationId, userId, webhookId }) {
    const hook = await loadOwned(organizationId, webhookId);
    if (!hook.is_active) throw new BezPayError('webhook_disabled', 'El webhook está desactivado', { status: 409 });
    return require('./intents').withTransaction(async (c) => {
        const id = await events.record(c, {
            organizationId,
            key: `test:${crypto.randomUUID()}`,
            name: 'bezpay.test',
            data: { test: true, requestedBy: userId ? String(userId) : null, webhookId: hook.id },
        });
        const ev = (await c.query('SELECT * FROM bezpay_event_outbox WHERE id = $1', [id])).rows[0];
        await c.query(
            `INSERT INTO payment_webhook_deliveries (webhook_id, event_name, payload, bezpay_event_id) VALUES ($1, 'bezpay.test', $2::jsonb, $3)`,
            [hook.id, JSON.stringify(events.deliveryPayload(ev, false)), id]
        );
        await c.query('UPDATE bezpay_event_outbox SET dispatched_at = NOW(), deliveries = 1 WHERE id = $1', [id]);
        return { eventId: `bzev_${id}`, queued: true, deliveryEnabled: process.env.PAYMENTS_WEBHOOKS_ENABLED === 'true' };
    });
}

module.exports = { ALLOWED, WILDCARDS, normalizeEvents, listEndpoints, createEndpoint, disableEndpoint, sendTest, publicEndpoint };
