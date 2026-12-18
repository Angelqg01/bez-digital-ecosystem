/**
 * Bridge API Keys Management Routes
 * Admin routes para gestionar las API Keys del Bridge
 *
 * Persistencia: PostgreSQL (models/pg/BridgeApiKey, migración 029). La clave completa NO se guarda (sólo su hash): se muestra una única
 * vez al crearla o regenerarla; el listado enseña el prefijo para reconocerla.
 */

const express = require('express');
const router = express.Router();
const logger = require('../utils/logger');
const { verifyAdminToken } = require('../middleware/admin.middleware');
const BridgeApiKey = require('../models/pg/BridgeApiKey');

/** Errores de validación del modelo → 400; la clave de usuario inexistente (FK) → 400; el resto → 500 sin mensaje interno. */
function responderError(res, error, titulo, contexto = {}) {
    if (error.code === 'VALIDATION') {
        return res.status(400).json({ success: false, error: 'Invalid request', message: error.message });
    }
    if (error.code === '23503') {
        return res.status(400).json({ success: false, error: 'Invalid request', message: 'userId does not exist' });
    }
    logger.error({ err: error, ...contexto }, `Bridge Admin: ${titulo}`);
    return res.status(500).json({ success: false, error: titulo, message: 'Internal error' });
}

const nombreDe = (admin) => admin?._id || admin?.id;

/**
 * GET /api/v1/bridge/admin/keys
 * Listar todas las API Keys
 */
router.get('/keys', verifyAdminToken, async (req, res) => {
    try {
        const { page = 1, limit = 20, platform, active } = req.query;
        const resultado = await BridgeApiKey.list({ page, limit, platform, active });

        res.status(200).json({
            success: true,
            data: {
                keys: resultado.keys.map(key => ({
                    _id: key._id,
                    name: key.name,
                    key: `${key.keyPrefix}...`, // sólo el prefijo: la clave completa no se guarda
                    platform: key.platform,
                    permissions: key.permissions,
                    active: key.active,
                    lastUsedAt: key.lastUsedAt,
                    stats: key.stats,
                    expiresAt: key.expiresAt,
                    user: key.user,
                    createdAt: key.createdAt
                })),
                pagination: {
                    page: resultado.page,
                    limit: resultado.limit,
                    total: resultado.total,
                    pages: Math.ceil(resultado.total / resultado.limit)
                }
            }
        });
    } catch (error) {
        responderError(res, error, 'Failed to list API keys');
    }
});

/**
 * POST /api/v1/bridge/admin/keys
 * Crear nueva API Key
 */
router.post('/keys', verifyAdminToken, async (req, res) => {
    try {
        const {
            userId,
            name,
            description,
            platform,
            permissions = {},
            rateLimit = {},
            expiresAt = null,
            ipWhitelist = []
        } = req.body;

        if (!userId || !name || !platform) {
            return res.status(400).json({
                success: false,
                error: 'Missing required fields',
                message: 'userId, name, and platform are required'
            });
        }

        const { record: apiKey, key } = await BridgeApiKey.create({
            userId, name, description, platform, permissions, rateLimit, expiresAt, ipWhitelist
        });

        logger.info({
            apiKeyId: apiKey.id,
            userId,
            platform,
            createdBy: nombreDe(req.admin)
        }, 'Bridge Admin: API key created');

        res.status(201).json({
            success: true,
            message: 'API key created successfully',
            data: {
                _id: apiKey.id,
                key, // SOLO se ve completa ahora: no se guarda y no se podrá recuperar
                name: apiKey.name,
                platform: apiKey.platform,
                permissions: apiKey.permissions,
                rateLimit: apiKey.rateLimit,
                expiresAt: apiKey.expiresAt,
                createdAt: apiKey.createdAt
            }
        });
    } catch (error) {
        responderError(res, error, 'Failed to create API key');
    }
});

/**
 * PATCH /api/v1/bridge/admin/keys/:id
 * Actualizar API Key (activar/desactivar, cambiar permisos, etc.)
 */
router.patch('/keys/:id', verifyAdminToken, async (req, res) => {
    try {
        const { id } = req.params;
        const updates = req.body || {};

        // Campos permitidos para actualizar: el modelo rechaza cualquier otro
        const apiKey = await BridgeApiKey.update(id, updates);

        if (!apiKey) {
            return res.status(404).json({
                success: false,
                error: 'API key not found'
            });
        }

        logger.info({
            apiKeyId: apiKey.id,
            updates: Object.keys(updates),
            updatedBy: nombreDe(req.admin)
        }, 'Bridge Admin: API key updated');

        res.status(200).json({
            success: true,
            message: 'API key updated successfully',
            data: {
                _id: apiKey.id,
                name: apiKey.name,
                platform: apiKey.platform,
                permissions: apiKey.permissions,
                active: apiKey.active,
                expiresAt: apiKey.expiresAt,
                updatedAt: apiKey.updatedAt
            }
        });
    } catch (error) {
        responderError(res, error, 'Failed to update API key', { keyId: req.params.id });
    }
});

/**
 * DELETE /api/v1/bridge/admin/keys/:id
 * Eliminar API Key
 */
router.delete('/keys/:id', verifyAdminToken, async (req, res) => {
    try {
        const { id } = req.params;

        const apiKey = await BridgeApiKey.remove(id);

        if (!apiKey) {
            return res.status(404).json({
                success: false,
                error: 'API key not found'
            });
        }

        logger.info({
            apiKeyId: apiKey.id,
            platform: apiKey.platform,
            deletedBy: nombreDe(req.admin)
        }, 'Bridge Admin: API key deleted');

        res.status(200).json({
            success: true,
            message: 'API key deleted successfully'
        });
    } catch (error) {
        responderError(res, error, 'Failed to delete API key', { keyId: req.params.id });
    }
});

/**
 * GET /api/v1/bridge/admin/keys/:id/stats
 * Obtener estadísticas detalladas de una API Key
 */
router.get('/keys/:id/stats', verifyAdminToken, async (req, res) => {
    try {
        const { id } = req.params;

        const apiKey = await BridgeApiKey.findById(id);

        if (!apiKey) {
            return res.status(404).json({
                success: false,
                error: 'API key not found'
            });
        }

        res.status(200).json({
            success: true,
            data: {
                _id: apiKey.id,
                name: apiKey.name,
                platform: apiKey.platform,
                user: apiKey.user,
                stats: {
                    ...apiKey.stats,
                    successRate: apiKey.stats.totalRequests > 0
                        ? ((apiKey.stats.successfulRequests / apiKey.stats.totalRequests) * 100).toFixed(2) + '%'
                        : '0%'
                },
                lastUsedAt: apiKey.lastUsedAt,
                createdAt: apiKey.createdAt,
                active: apiKey.active,
                isExpired: apiKey.isExpired()
            }
        });
    } catch (error) {
        responderError(res, error, 'Failed to get API key stats', { keyId: req.params.id });
    }
});

/**
 * POST /api/v1/bridge/admin/keys/:id/regenerate
 * Regenerar API Key (crear nueva clave manteniendo config; la anterior deja de valer)
 */
router.post('/keys/:id/regenerate', verifyAdminToken, async (req, res) => {
    try {
        const { id } = req.params;

        const resultado = await BridgeApiKey.regenerate(id);

        if (!resultado) {
            return res.status(404).json({
                success: false,
                error: 'API key not found'
            });
        }

        const { record: apiKey, key } = resultado;

        logger.info({
            apiKeyId: apiKey.id,
            platform: apiKey.platform,
            regeneratedBy: nombreDe(req.admin)
        }, 'Bridge Admin: API key regenerated');

        res.status(200).json({
            success: true,
            message: 'API key regenerated successfully',
            data: {
                _id: apiKey.id,
                key, // SOLO se ve completa ahora
                name: apiKey.name,
                platform: apiKey.platform,
                updatedAt: apiKey.updatedAt
            }
        });
    } catch (error) {
        responderError(res, error, 'Failed to regenerate API key', { keyId: req.params.id });
    }
});

module.exports = router;
