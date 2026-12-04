/**
 * routes/bezpay-webhooks.js — webhooks de los PSP de BEZ-Pay (cuerpo crudo).
 *
 *   POST /api/webhooks/bezpay/stripe-connect
 *
 * Es un endpoint DISTINTO del de /api/webhooks/stripe (venta de BEZ): en Stripe se da
 * de alta como endpoint de «cuentas conectadas» y tiene su propio secreto
 * (STRIPE_CONNECT_WEBHOOK_SECRET). Firma mala → 400 y no se guarda nada; evento
 * repetido → 200 sin reprocesar.
 */
const express = require('express');
const logger = require('../utils/logger');
const { getAdapter } = require('../services/bezpay/adapters');
const inbox = require('../services/bezpay/inbox');

const router = express.Router();
const raw = express.raw({ type: 'application/json', limit: '512kb' });

function providerWebhook(provider) {
    return async (req, res) => {
        if (!Buffer.isBuffer(req.body) || req.body.length === 0) {
            return res.status(400).json({ error: 'Cuerpo vacío' });
        }
        let evt;
        try {
            // El proveedor lo fija la ruta, no el contenido del evento.
            evt = { ...(await getAdapter(provider).verifyWebhook({ rawBody: req.body, headers: req.headers })), provider };
        } catch (err) {
            logger.warn({ provider, code: err.code }, '[bezpay] webhook rechazado');
            // Sólo el motivo: para la alerta de errores de firma (Fase 4).
            require('../services/bezpay/reconciliation').recordWebhookRejection(provider, err.code)
                .catch(() => { /* la alerta no puede tumbar la respuesta */ });
            return res.status(400).json({ error: 'Webhook no verificado' });
        }
        let recorded;
        try {
            recorded = await inbox.recordEvent(evt);
        } catch (err) {
            // Sin guardar no se confirma: el PSP reenviará.
            logger.error({ provider, err: err.message }, '[bezpay] no se pudo guardar el webhook');
            return res.status(500).json({ error: 'No guardado' });
        }
        res.json({ received: true, duplicate: recorded.duplicate });
        if (recorded.id) {
            setImmediate(() => {
                inbox.processPending({ ids: [recorded.id], limit: 1 })
                    .catch((err) => logger.warn({ err: err.message }, '[bezpay] proceso inmediato del webhook'));
            });
        }
        return undefined;
    };
}

router.post('/stripe-connect', raw, providerWebhook('stripe_connect'));

module.exports = router;
module.exports.providerWebhook = providerWebhook;
