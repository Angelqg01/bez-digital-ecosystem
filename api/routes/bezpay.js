/**
 * routes/bezpay.js — BEZ-Pay para comercios (Stripe Connect). Plan: docs/developer/BEZ_PAY_PLAN_IMPLEMENTACION.md
 *
 *   GET  /api/organizations/:orgId/bezpay/merchant-account              estado de la cuenta de cobro (relee el PSP)
 *   POST /api/organizations/:orgId/bezpay/merchant-account/onboarding   crea la cuenta conectada y da el enlace de alta
 *   POST /api/organizations/:orgId/bezpay/payment-intents               { amountMinor, currency, returnUrl, orderRef?, description?, expiresInMinutes? }
 *                                                                       cabecera Idempotency-Key obligatoria
 *   GET  /api/organizations/:orgId/bezpay/payment-intents/:id
 *   POST /api/organizations/:orgId/bezpay/payment-intents/:id/refresh   consulta el estado real al PSP
 *   POST /api/organizations/:orgId/bezpay/payment-intents/:id/cancel
 *   GET  /api/organizations/:orgId/bezpay/transactions?limit=&cursor=&status=
 *   GET  /api/organizations/:orgId/bezpay/payment-intents/:id/ledger    asientos del pago
 *   GET  /api/organizations/:orgId/bezpay/ledger/balances               saldos contables por cuenta
 *                                                                       (registro contable, NO saldo disponible)
 *   GET  /api/organizations/:orgId/bezpay/payment-intents/:id/timeline  intentos, webhooks, devoluciones y disputas
 *   POST /api/organizations/:orgId/bezpay/payment-intents/:id/refunds   { amountMinor, reason? } + Idempotency-Key
 *   GET  /api/organizations/:orgId/bezpay/refunds?status=&paymentIntentId=
 *   POST /api/organizations/:orgId/bezpay/refunds/:refundId/approve     { note? } (otra persona, no quien la pidió)
 *   POST /api/organizations/:orgId/bezpay/refunds/:refundId/reject      { note? }
 *   POST /api/organizations/:orgId/bezpay/payment-links                 { amountMinor, currency, description?, orderRef?,
 *                                                                         maxUses?, expiresInHours? } → URL (sólo esta vez)
 *   GET  /api/organizations/:orgId/bezpay/payment-links?limit=&cursor=
 *   POST /api/organizations/:orgId/bezpay/payment-links/:linkId/cancel
 *   POST /api/organizations/:orgId/bezpay/payment-links/:linkId/activate  (borradores preparados por un agente)
 *   GET  /api/organizations/:orgId/bezpay/reconciliation/alerts
 *   GET  /api/organizations/:orgId/bezpay/reconciliation/runs?limit=
 *   POST /api/organizations/:orgId/bezpay/reconciliation/runs              { windowDays? } (a mano; Idempotency-Key)
 *   GET  /api/organizations/:orgId/bezpay/reconciliation/items?filter=open|exception|matched|external&limit=&cursor=
 *   POST /api/organizations/:orgId/bezpay/reconciliation/items/:itemId/resolve   { note }
 *   GET  /api/organizations/:orgId/bezpay/settlements?limit=&cursor=
 *   GET  /api/organizations/:orgId/bezpay/settlements/:settlementId
 *
 * La organización sale SIEMPRE de la ruta y se valida contra la pertenencia del
 * usuario (requireOrgRole); ningún cuerpo puede elegirla. Los errores siguen el
 * formato { code, message, retryable, correlation_id }.
 */
const crypto = require('crypto');
const { Router } = require('express');
const { authenticateToken, requireOrgRole } = require('../middleware/security');
const db = require('../db/pool');
const logger = require('../utils/logger');
const { BezPayError } = require('../services/bezpay/errors');
const idem = require('../services/bezpay/idempotency');
const intents = require('../services/bezpay/intents');
const merchantAccounts = require('../services/bezpay/merchantAccounts');
const ledger = require('../services/bezpay/ledger');
const refunds = require('../services/bezpay/refunds');
const paymentLinks = require('../services/bezpay/paymentLinks');
const { timeline } = require('../services/bezpay/timeline');
const reconciliation = require('../services/bezpay/reconciliation');
const bezpayEvents = require('../services/bezpay/events');
const webhookEndpoints = require('../services/bezpay/webhookEndpoints');

const router = Router();

const ANY_MEMBER = ['owner', 'admin', 'developer', 'auditor', 'financial', 'operator'];
const CHARGERS = ['owner', 'admin', 'financial', 'operator'];
const CANCELLERS = ['owner', 'admin', 'financial'];
const ACCOUNT_ADMINS = ['owner', 'admin'];
const BOOKKEEPERS = ['owner', 'admin', 'financial', 'auditor'];
const REFUNDERS = ['owner', 'admin', 'financial'];
const WEBHOOK_ADMINS = ['owner', 'admin', 'developer'];
const EVENT_READERS = ['owner', 'admin', 'developer', 'financial', 'auditor'];
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CORR_RE = /^[A-Za-z0-9_-]{8,64}$/;

function correlation(req, res, next) {
    const given = req.headers['x-correlation-id'];
    req.correlationId = given && CORR_RE.test(given) ? given : crypto.randomUUID();
    res.set('X-Correlation-ID', req.correlationId);
    next();
}

function sendError(req, res, err) {
    if (err instanceof BezPayError) {
        return res.status(err.status).json({ code: err.code, message: err.message, retryable: err.retryable, correlation_id: req.correlationId });
    }
    logger.error({ err: err.message, correlationId: req.correlationId }, '[bezpay] error interno');
    return res.status(500).json({ code: 'internal_error', message: 'Error interno de BEZ-Pay', retryable: true, correlation_id: req.correlationId });
}

const wrap = (fn) => async (req, res) => {
    try {
        await fn(req, res);
    } catch (err) {
        sendError(req, res, err);
    }
};

function uuidParam(req, name, what) {
    if (!UUID_RE.test(req.params[name])) throw new BezPayError('not_found', `${what} no encontrado`, { status: 404 });
    return req.params[name];
}

/** Ejecuta `run` bajo Idempotency-Key: misma clave y cuerpo → misma respuesta. */
async function idempotent(req, res, endpoint, run) {
    const scope = {
        organizationId: req.params.orgId,
        endpoint,
        key: idem.validateKey(req.headers['idempotency-key']),
        requestHash: idem.hashRequest(req.body),
    };
    const prior = await idem.begin(scope, db.query);
    if (prior.state === 'replay') {
        res.set('Idempotent-Replayed', 'true');
        return res.status(prior.status).json(prior.body);
    }
    let out;
    try {
        out = await run();
    } catch (err) {
        await idem.abandon(scope, db.query).catch(() => {});
        throw err;
    }
    await idem.complete(scope, out.status, out.body, db.query);
    return res.status(out.status).json(out.body);
}

function intentId(req) {
    if (!UUID_RE.test(req.params.id)) throw new BezPayError('not_found', 'Intención de pago no encontrada', { status: 404 });
    return req.params.id;
}

const base = '/:orgId/bezpay';
router.use(base, correlation);

router.get(`${base}/merchant-account`, authenticateToken, requireOrgRole(...ANY_MEMBER), wrap(async (req, res) => {
    const exists = await merchantAccounts.getMerchantAccount(req.params.orgId);
    const row = exists ? await merchantAccounts.syncMerchantAccount(req.params.orgId) : null;
    res.json({ success: true, account: merchantAccounts.publicAccount(row) });
}));

router.post(`${base}/merchant-account/onboarding`, authenticateToken, requireOrgRole(...ACCOUNT_ADMINS), wrap(async (req, res) => {
    const out = await merchantAccounts.startOnboarding({ organizationId: req.params.orgId });
    res.json({ success: true, ...out });
}));

router.post(`${base}/payment-intents`, authenticateToken, requireOrgRole(...CHARGERS), wrap(async (req, res) => {
    const scope = {
        organizationId: req.params.orgId,
        endpoint: 'payment_intents.create',
        key: idem.validateKey(req.headers['idempotency-key']),
        requestHash: idem.hashRequest(req.body),
    };
    const prior = await idem.begin(scope, db.query);
    if (prior.state === 'replay') {
        res.set('Idempotent-Replayed', 'true');
        return res.status(prior.status).json(prior.body);
    }
    let intent;
    try {
        intent = await intents.createIntent({ organizationId: req.params.orgId, userId: req.user.userId, input: req.body || {} });
    } catch (err) {
        // Error de validación o de base antes de tocar al PSP: la clave queda libre.
        await idem.abandon(scope, db.query).catch(() => {});
        throw err;
    }
    // 'unknown' se responde 202: la intención existe pero su estado aún no está confirmado.
    const status = intent.status === 'unknown' ? 202 : 201;
    const body = { success: true, paymentIntent: intent };
    await idem.complete(scope, status, body, db.query);
    res.status(status).json(body);
}));

router.get(`${base}/payment-intents/:id`, authenticateToken, requireOrgRole(...ANY_MEMBER), wrap(async (req, res) => {
    res.json({ success: true, paymentIntent: await intents.getIntent({ organizationId: req.params.orgId, intentId: intentId(req) }) });
}));

router.post(`${base}/payment-intents/:id/refresh`, authenticateToken, requireOrgRole(...ANY_MEMBER), wrap(async (req, res) => {
    res.json({ success: true, paymentIntent: await intents.refreshIntent({ organizationId: req.params.orgId, intentId: intentId(req) }) });
}));

router.post(`${base}/payment-intents/:id/cancel`, authenticateToken, requireOrgRole(...CANCELLERS), wrap(async (req, res) => {
    res.json({ success: true, paymentIntent: await intents.cancelIntent({ organizationId: req.params.orgId, intentId: intentId(req) }) });
}));

router.get(`${base}/transactions`, authenticateToken, requireOrgRole(...ANY_MEMBER), wrap(async (req, res) => {
    const out = await intents.listTransactions({
        organizationId: req.params.orgId,
        limit: req.query.limit,
        cursor: req.query.cursor,
        status: req.query.status,
    });
    res.json({ success: true, ...out });
}));

router.get(`${base}/payment-intents/:id/ledger`, authenticateToken, requireOrgRole(...BOOKKEEPERS), wrap(async (req, res) => {
    const id = intentId(req);
    await intents.getIntent({ organizationId: req.params.orgId, intentId: id }); // 404 si no es de la organización
    res.json({ success: true, ...(await ledger.entriesForIntent(db.query, req.params.orgId, id)) });
}));

router.get(`${base}/ledger/balances`, authenticateToken, requireOrgRole(...BOOKKEEPERS), wrap(async (req, res) => {
    res.json({ success: true, ...(await ledger.balances(db.query, req.params.orgId)) });
}));

router.get(`${base}/payment-intents/:id/timeline`, authenticateToken, requireOrgRole(...ANY_MEMBER), wrap(async (req, res) => {
    res.json({ success: true, ...(await timeline({ organizationId: req.params.orgId, intentId: intentId(req) })) });
}));

router.post(`${base}/payment-intents/:id/refunds`, authenticateToken, requireOrgRole(...REFUNDERS), wrap(async (req, res) => {
    const id = intentId(req);
    await idempotent(req, res, `refunds.create:${id}`, async () => {
        const refund = await refunds.requestRefund({ organizationId: req.params.orgId, userId: req.user.userId, intentId: id, input: req.body || {} });
        return { status: refund.status === 'pending_approval' ? 202 : 201, body: { success: true, refund } };
    });
}));

router.get(`${base}/refunds`, authenticateToken, requireOrgRole(...ANY_MEMBER), wrap(async (req, res) => {
    const pid = req.query.paymentIntentId;
    if (pid && !UUID_RE.test(String(pid))) throw new BezPayError('invalid_payment_intent', 'paymentIntentId inválido', { status: 400 });
    res.json({ success: true, ...(await refunds.listRefunds({ organizationId: req.params.orgId, status: req.query.status, intentId: pid, limit: req.query.limit })) });
}));

for (const [action, fn] of [['approve', refunds.approveRefund], ['reject', refunds.rejectRefund]]) {
    router.post(`${base}/refunds/:refundId/${action}`, authenticateToken, requireOrgRole(...REFUNDERS), wrap(async (req, res) => {
        const refund = await fn({
            organizationId: req.params.orgId,
            userId: req.user.userId,
            refundId: uuidParam(req, 'refundId', 'Devolución'),
            note: req.body && req.body.note,
        });
        res.json({ success: true, refund });
    }));
}

router.post(`${base}/payment-links`, authenticateToken, requireOrgRole(...CHARGERS), wrap(async (req, res) => {
    const out = await paymentLinks.createLink({ organizationId: req.params.orgId, userId: req.user.userId, input: req.body || {} });
    res.set('Cache-Control', 'no-store');
    res.status(201).json({ success: true, ...out });
}));

router.get(`${base}/payment-links`, authenticateToken, requireOrgRole(...ANY_MEMBER), wrap(async (req, res) => {
    res.json({ success: true, ...(await paymentLinks.listLinks({ organizationId: req.params.orgId, limit: req.query.limit, cursor: req.query.cursor })) });
}));

router.post(`${base}/payment-links/:linkId/cancel`, authenticateToken, requireOrgRole(...CANCELLERS), wrap(async (req, res) => {
    const paymentLink = await paymentLinks.cancelLink({ organizationId: req.params.orgId, linkId: uuidParam(req, 'linkId', 'Enlace de pago'), userId: req.user.userId });
    res.json({ success: true, paymentLink });
}));

router.post(`${base}/payment-links/:linkId/activate`, authenticateToken, requireOrgRole(...CHARGERS), wrap(async (req, res) => {
    const paymentLink = await paymentLinks.activateLink({ organizationId: req.params.orgId, linkId: uuidParam(req, 'linkId', 'Enlace de pago'), userId: req.user.userId });
    res.json({ success: true, paymentLink });
}));

// --- Conciliación y liquidaciones (Fase 4) -------------------------------------------

router.get(`${base}/reconciliation/alerts`, authenticateToken, requireOrgRole(...BOOKKEEPERS), wrap(async (req, res) => {
    res.json({ success: true, ...(await reconciliation.alerts(req.params.orgId)) });
}));

router.get(`${base}/reconciliation/runs`, authenticateToken, requireOrgRole(...BOOKKEEPERS), wrap(async (req, res) => {
    res.json({ success: true, ...(await reconciliation.listRuns({ organizationId: req.params.orgId, limit: req.query.limit })) });
}));

router.post(`${base}/reconciliation/runs`, authenticateToken, requireOrgRole(...REFUNDERS), wrap(async (req, res) => {
    await idempotent(req, res, 'reconciliation.run', async () => {
        const run = await reconciliation.runManual({
            organizationId: req.params.orgId, userId: req.user.userId, windowDays: req.body && req.body.windowDays,
        });
        return { status: 201, body: { success: true, run } };
    });
}));

router.get(`${base}/reconciliation/items`, authenticateToken, requireOrgRole(...BOOKKEEPERS), wrap(async (req, res) => {
    res.json({ success: true, ...(await reconciliation.listItems({
        organizationId: req.params.orgId, filter: req.query.filter || 'open', limit: req.query.limit, cursor: req.query.cursor,
    })) });
}));

router.post(`${base}/reconciliation/items/:itemId/resolve`, authenticateToken, requireOrgRole(...REFUNDERS), wrap(async (req, res) => {
    const item = await reconciliation.resolveException({
        organizationId: req.params.orgId,
        itemId: uuidParam(req, 'itemId', 'Movimiento'),
        userId: req.user.userId,
        note: req.body && req.body.note,
    });
    res.json({ success: true, item });
}));

router.get(`${base}/settlements`, authenticateToken, requireOrgRole(...BOOKKEEPERS), wrap(async (req, res) => {
    res.json({ success: true, ...(await reconciliation.listSettlements({ organizationId: req.params.orgId, limit: req.query.limit, cursor: req.query.cursor })) });
}));

router.get(`${base}/settlements/:settlementId`, authenticateToken, requireOrgRole(...BOOKKEEPERS), wrap(async (req, res) => {
    const settlement = await reconciliation.getSettlement({ organizationId: req.params.orgId, settlementId: uuidParam(req, 'settlementId', 'Liquidación') });
    res.json({ success: true, settlement });
}));

// --- Fase 7: webhooks salientes y eventos -------------------------------------------------

router.get(`${base}/webhooks`, authenticateToken, requireOrgRole(...EVENT_READERS), wrap(async (req, res) => {
    res.json({ success: true, ...(await webhookEndpoints.listEndpoints({ organizationId: req.params.orgId })) });
}));

router.post(`${base}/webhooks`, authenticateToken, requireOrgRole(...WEBHOOK_ADMINS), wrap(async (req, res) => {
    const out = await webhookEndpoints.createEndpoint({ organizationId: req.params.orgId, userId: req.user.userId, input: req.body || {} });
    res.set('Cache-Control', 'no-store');
    res.status(201).json({ success: true, ...out });
}));

router.post(`${base}/webhooks/:webhookId/disable`, authenticateToken, requireOrgRole(...WEBHOOK_ADMINS), wrap(async (req, res) => {
    const endpoint = await webhookEndpoints.disableEndpoint({ organizationId: req.params.orgId, userId: req.user.userId, webhookId: req.params.webhookId });
    res.json({ success: true, endpoint });
}));

router.post(`${base}/webhooks/:webhookId/test`, authenticateToken, requireOrgRole(...WEBHOOK_ADMINS), wrap(async (req, res) => {
    const out = await webhookEndpoints.sendTest({ organizationId: req.params.orgId, userId: req.user.userId, webhookId: req.params.webhookId });
    res.status(202).json({ success: true, ...out });
}));

router.get(`${base}/events`, authenticateToken, requireOrgRole(...EVENT_READERS), wrap(async (req, res) => {
    res.json({ success: true, ...(await bezpayEvents.listEvents({ organizationId: req.params.orgId, limit: req.query.limit, name: req.query.name })) });
}));

router.post(`${base}/events/:eventId/redeliver`, authenticateToken, requireOrgRole(...WEBHOOK_ADMINS), wrap(async (req, res) => {
    const out = await bezpayEvents.redeliverEvent({ organizationId: req.params.orgId, eventId: req.params.eventId });
    if (!out) throw new BezPayError('not_found', 'Evento no encontrado', { status: 404 });
    res.json({ success: true, ...out });
}));

module.exports = router;
module.exports.sendError = sendError;
module.exports.correlation = correlation;
