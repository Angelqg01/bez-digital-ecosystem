'use strict';

/**
 * POST /api/public/erp-anchor/verify — verificación pública de un documento anclado.
 *
 * Sin autenticación y sin datos: recibe la hoja y la prueba de inclusión, recalcula la
 * raíz y dice si es la de un lote de BeZhas y en qué transacción está anclada. No
 * devuelve quién es el cliente, ni el tipo ni la referencia del documento.
 * Para verificar el documento en sí, el titular calcula la hoja con su sal
 * (services/erp/anchor.js: hojaDe / verificarDocumento) sin enviárnoslo.
 */

const { Router } = require('express');
const rateLimit = require('express-rate-limit');
const erpAnchor = require('../services/erp/anchor');
const logger = require('../utils/logger');

const router = Router();

router.use(rateLimit({
    windowMs: 60 * 1000,
    max: parseInt(process.env.ERP_VERIFY_RATE_LIMIT_MAX, 10) || 30,
    message: { error: 'Demasiadas verificaciones.', code: 'ERP_VERIFY_RATE_LIMIT' },
    standardHeaders: true,
    legacyHeaders: false,
}));

router.post('/verify', async (req, res) => {
    try {
        const r = await erpAnchor.verificarPublico({ leaf: req.body?.leaf, proof: req.body?.proof });
        res.json({ success: true, ...r });
    } catch (err) {
        if (err.code === 'ERP_ANCLA_HOJA' || err.code === 'ERP_ANCLA_PRUEBA') {
            return res.status(400).json({ error: err.message, code: err.code });
        }
        logger.error({ error: err.message }, 'Fallo en la verificación pública ERP');
        res.status(500).json({ error: 'No se pudo verificar.' });
    }
});

module.exports = router;
