/**
 * routes/bezpay-public.js — superficie PÚBLICA de los enlaces de pago de BEZ-Pay.
 *
 *   GET  /api/bezpay/public/links/:token                       importe, comercio y si admite pagos
 *   POST /api/bezpay/public/links/:token/checkout              crea la sesión del PSP (Idempotency-Key obligatoria)
 *   GET  /api/bezpay/public/links/:token/payments/:paymentId   estado del pago, consultado al PSP
 *
 * El token del enlace es la única credencial y sólo permite pagar ESE importe a ESE
 * comercio. Lo consume la página /c/bzl_… (routes/checkout.js).
 */
const crypto = require('crypto');
const { Router } = require('express');
const rateLimit = require('express-rate-limit');
const db = require('../db/pool');
const idem = require('../services/bezpay/idempotency');
const paymentLinks = require('../services/bezpay/paymentLinks');
const { BezPayError } = require('../services/bezpay/errors');
const { sendError, correlation } = require('./bezpay');

const router = Router();
router.use(correlation);

// Por IP. El checkout crea sesiones en el PSP del comercio: límite bajo.
const limiter = (limit) => rateLimit({
    windowMs: 60_000,
    limit,
    standardHeaders: true,
    legacyHeaders: false,
    handler: (req, res) => res.status(429).json({
        code: 'rate_limited', message: 'Demasiadas peticiones; espera un minuto', retryable: true, correlation_id: req.correlationId,
    }),
});
const readLimiter = limiter(Number(process.env.BEZPAY_PUBLIC_READ_LIMIT) || 120);
const checkoutLimiter = limiter(Number(process.env.BEZPAY_PUBLIC_CHECKOUT_LIMIT) || 10);

const wrap = (fn) => async (req, res) => {
    res.set('Cache-Control', 'no-store');
    try {
        await fn(req, res);
    } catch (err) {
        sendError(req, res, err);
    }
};

function token(req) {
    if (!paymentLinks.TOKEN_RE.test(req.params.token)) throw new BezPayError('not_found', 'Enlace de pago no encontrado', { status: 404 });
    return req.params.token;
}


router.get('/links/:token', readLimiter, wrap(async (req, res) => {
    res.json({ success: true, link: await paymentLinks.getPublicLink(token(req)) });
}));

router.post('/links/:token/checkout', checkoutLimiter, wrap(async (req, res) => {
    const t = token(req);
    const link = await paymentLinks.findByToken(t);
    if (!link) throw new BezPayError('not_found', 'Enlace de pago no encontrado', { status: 404 });
    const scope = {
        organizationId: link.organization_id,
        endpoint: `payment_links.checkout:${link.id}`,
        key: idem.validateKey(req.headers['idempotency-key']),
        // El cuerpo no decide nada (importe y comercio salen del enlace): la clave basta.
        requestHash: crypto.createHash('sha256').update(link.id).digest('hex'),
    };
    const prior = await idem.begin(scope, db.query);
    if (prior.state === 'replay') {
        res.set('Idempotent-Replayed', 'true');
        return res.status(prior.status).json(prior.body);
    }
    let out;
    try {
        out = await paymentLinks.checkoutFromLink(t);
    } catch (err) {
        await idem.abandon(scope, db.query).catch(() => {});
        throw err;
    }
    const status = out.status === 'unknown' ? 202 : 201;
    const body = { success: true, payment: out };
    await idem.complete(scope, status, body, db.query);
    return res.status(status).json(body);
}));

router.get('/links/:token/payments/:paymentId', readLimiter, wrap(async (req, res) => {
    res.json({ success: true, payment: await paymentLinks.getLinkPayment(token(req), req.params.paymentId) });
}));

module.exports = router;
