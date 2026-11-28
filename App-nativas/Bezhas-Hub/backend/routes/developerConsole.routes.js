const express = require('express');
const router = express.Router();
const jwt = require('jsonwebtoken');
const mongoose = require('mongoose');
const {
    createApiKey,
    getApiKeys,
    getApiKeyById,
    updateApiKey,
    deleteApiKey,
    rotateApiKey,
    getApiKeyUsageStats,
    testApiKey,
    addWebhook,
    deleteWebhook,
    getWebhooks,
    getUsageStats
} = require('../controllers/developerConsole.controller');

/**
 * Auth del Developer Console: SÓLO JWT firmado (Bearer).
 *
 * SEGURIDAD: antes también aceptaba la cabecera `x-wallet-address` SIN firma ni JWT: cualquiera que conociera una dirección (son públicas)
 * actuaba como su dueño, y con eso podía listar, crear y —por la falta de comprobación de propiedad de los manejadores— rotar o revocar claves
 * ajenas. La sesión de wallet se obtiene firmando (SIWE) y da un JWT: eso es lo que se acepta. Tampoco vale un token temporal de 2FA.
 */
const requireWalletOrJwt = async (req, res, next) => {
    const authHeader = req.headers.authorization;
    if (authHeader && authHeader.startsWith('Bearer ')) {
        try {
            const decoded = jwt.verify(authHeader.split(' ')[1], require('../config/authSecrets').JWT_SECRET);
            if (decoded.isTemp) throw new Error('token temporal');
            const id = decoded.id || decoded._id || decoded.sub;
            if (!id) throw new Error('token sin identidad');

            // Con base de datos se carga el usuario real; si no, la identidad firmada del token.
            if (mongoose.connection.readyState === 1) {
                const User = require('../models/pg/User');
                const user = await User.findById(id);
                if (user) {
                    req.user = user;
                    return next();
                }
            }
            req.user = { _id: id, id, role: decoded.role };
            return next();
        } catch (err) {
            // JWT inválido, caducado o temporal: no hay otra vía de autenticación.
        }
    }

    return res.status(401).json({
        success: false,
        error: 'Authentication required. Provide a valid Bearer token (wallet sessions use the signed login).'
    });
};

/**
 * @route   GET /api/developer/usage-stats/:address
 * @desc    Obtener estadísticas agregadas de uso por wallet address
 * @access  Public
 */
router.get('/usage-stats/:address', getUsageStats);

// All routes below require authentication (JWT or wallet address)
router.use(requireWalletOrJwt);

/**
 * @route   POST /api/developer/keys
 * @desc    Crear nueva API Key
 * @access  Private
 */
router.post('/keys', createApiKey);

/**
 * @route   GET /api/developer/keys
 * @desc    Obtener todas las API Keys del usuario
 * @access  Private
 */
router.get('/keys', getApiKeys);

/**
 * @route   GET /api/developer/keys/:id
 * @desc    Obtener detalles de una API Key específica
 * @access  Private
 */
router.get('/keys/:id', getApiKeyById);

/**
 * @route   PUT /api/developer/keys/:id
 * @desc    Actualizar API Key (permisos, nombre, etc)
 * @access  Private
 */
router.put('/keys/:id', updateApiKey);

/**
 * @route   DELETE /api/developer/keys/:id
 * @desc    Eliminar/Revocar API Key
 * @access  Private
 */
router.delete('/keys/:id', deleteApiKey);

/**
 * @route   POST /api/developer/keys/:id/rotate
 * @desc    Rotar API Key (generar nueva clave)
 * @access  Private
 */
router.post('/keys/:id/rotate', rotateApiKey);

/**
 * @route   GET /api/developer/keys/:id/usage
 * @desc    Obtener estadísticas de uso de una API Key
 * @access  Private
 */
router.get('/keys/:id/usage', getApiKeyUsageStats);

/**
 * @route   POST /api/developer/keys/:id/test
 * @desc    Probar API Key (hacer request de prueba)
 * @access  Private
 */
router.post('/keys/:id/test', testApiKey);

/**
 * @route   GET /api/developer/keys/:id/webhooks
 * @desc    Obtener webhooks de una API Key
 * @access  Private
 */
router.get('/keys/:id/webhooks', getWebhooks);

/**
 * @route   POST /api/developer/keys/:id/webhooks
 * @desc    Agregar webhook a una API Key
 * @access  Private
 */
router.post('/keys/:id/webhooks', addWebhook);

/**
 * @route   DELETE /api/developer/keys/:keyId/webhooks/:webhookId
 * @desc    Eliminar webhook de una API Key
 * @access  Private
 */
router.delete('/keys/:keyId/webhooks/:webhookId', deleteWebhook);

module.exports = router;
