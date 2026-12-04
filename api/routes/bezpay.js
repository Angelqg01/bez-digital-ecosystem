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

const router = Router();

const ANY_MEMBER = ['owner', 'admin', 'developer', 'auditor', 'financial', 'operator'];
const CHARGERS = ['owner', 'admin', 'financial', 'operator'];
const CANCELLERS = ['owner', 'admin', 'financial'];
const ACCOUNT_ADMINS = ['owner', 'admin'];
const BOOKKEEPERS = ['owner', 'admin', 'financial', 'auditor'];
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

module.exports = router;
