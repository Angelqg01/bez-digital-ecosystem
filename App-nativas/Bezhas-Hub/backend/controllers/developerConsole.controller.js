const ApiKey = require('../models/pg/ApiKey');
const ErrorResponse = require('../utils/errorResponse');
const asyncHandler = require('../middleware/async');
const { sectorValido, permisosNoPermitidos } = require('../config/sectorPermissions');
const { validarUrlWebhook } = require('../utils/webhookUrl');
const logger = require('../utils/logger');

/**
 * Consola de desarrollador: claves de API de cada usuario. Persistencia: PostgreSQL (`api_keys`, models/pg/ApiKey).
 *
 * Antes tenía dos ramas: una para Mongo (que llamaba a métodos de Mongoose sobre el modelo pg, que no existen) y un `Map` en memoria
 * cuando Mongo no estaba. Con el `Map`, las claves se perdían al reiniciar, no las reconocía el gateway (que valida contra `api_keys`) y
 * un usuario sin identidad actuaba como `mock-admin-id`. Ahora hay una sola vía, siempre con un usuario autenticado.
 *
 * La clave completa NO se guarda (migración 031): se muestra una única vez al crearla o rotarla.
 */

const MAX_CLAVES = { user: 10, admin: 50 };
const LIMITE_POR_DEFECTO = { requestsPerMinute: 60, requestsPerDay: 10000 };
const ENTORNOS = ['development', 'production'];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const esAdmin = (req) => String(req.user?.role || '').toLowerCase() === 'admin';
const usuarioId = (req) => {
    const id = String(req.user?.id || req.user?._id || '');
    return UUID.test(id) ? id : null;
};

/**
 * ¿La clave es del usuario autenticado (o es administrador)? Rotar, revocar, probar y ver estadísticas o webhooks de una clave ajena eran
 * posibles para cualquier usuario con sesión (no se comprobaba la propiedad) y la rotación devolvía la clave nueva completa: toma de control.
 */
const esPropietario = (apiKey, req) => {
    const yo = usuarioId(req);
    return (!!yo && String(apiKey.user) === yo) || esAdmin(req);
};

/** Carga la clave y comprueba existencia (una revocada cuenta como inexistente) y propiedad. Lanza ErrorResponse si no procede. */
async function cargarPropia(req, id = req.params.id) {
    const row = await ApiKey.findById(id);
    if (!row || row.status === 'revoked') throw new ErrorResponse('API Key no encontrada', 404);
    const apiKey = ApiKey.toApi(row);
    if (!esPropietario(apiKey, req)) throw new ErrorResponse('No autorizado', 403);
    return { row, apiKey };
}

function exigirUsuario(req) {
    const id = usuarioId(req);
    if (!id) throw new ErrorResponse('Sesión no válida', 401);
    return id;
}

/** Los errores de validación del modelo son del cliente (400); el resto se registra y no expone el mensaje interno. */
function aErrorResponse(err, mensaje) {
    if (err instanceof ErrorResponse) return err;
    if (err && err.code === 'VALIDATION') return new ErrorResponse(err.message, 400);
    logger.error({ err }, `Developer console: ${mensaje}`);
    return new ErrorResponse(mensaje, 500);
}

/**
 * @desc    Crear nueva API Key
 * @route   POST /api/developer/keys
 * @access  Private
 */
exports.createApiKey = asyncHandler(async (req, res, next) => {
    try {
        const userId = exigirUsuario(req);
        const { name, description, sector, permissions, environment, rateLimit } = req.body || {};

        // Validación básica
        if (!name || !sector) return next(new ErrorResponse('Nombre y sector son requeridos', 400));
        if (typeof name !== 'string' || !name.trim() || name.length > 100) return next(new ErrorResponse('El nombre debe tener entre 1 y 100 caracteres', 400));
        if (description !== undefined && description !== null && (typeof description !== 'string' || description.length > 500)) {
            return next(new ErrorResponse('La descripción no puede superar 500 caracteres', 400));
        }
        if (!sectorValido(sector)) return next(new ErrorResponse('Sector no válido', 400));
        const entorno = environment || 'development';
        if (!ENTORNOS.includes(entorno)) return next(new ErrorResponse(`environment debe ser: ${ENTORNOS.join(', ')}`, 400));

        // Sólo scopes de su sector: antes se guardaban los del cuerpo tal cual (un desarrollador podía darse `payments:swap` o `gov:vote:cast`).
        if (permissions !== undefined && !Array.isArray(permissions)) return next(new ErrorResponse('permissions debe ser una lista', 400));
        const permisos = permissions === undefined ? [] : permissions;
        const ajenos = permisosNoPermitidos(sector, permisos);
        if (ajenos.length) return next(new ErrorResponse(`Permisos no válidos para el sector ${sector}: ${ajenos.join(', ')}`, 400));

        // Límites de uso: un usuario sólo puede BAJARLOS respecto al valor por defecto (antes se guardaba cualquier cifra del cuerpo).
        let limite = { ...LIMITE_POR_DEFECTO };
        if (rateLimit !== undefined && rateLimit !== null) {
            for (const campo of ['requestsPerMinute', 'requestsPerDay']) {
                const v = rateLimit[campo];
                if (v === undefined) continue;
                if (!Number.isInteger(v) || v < 1 || (!esAdmin(req) && v > LIMITE_POR_DEFECTO[campo])) {
                    return next(new ErrorResponse(`${campo} debe ser un entero entre 1 y ${esAdmin(req) ? 'un valor razonable' : LIMITE_POR_DEFECTO[campo]}`, 400));
                }
                limite[campo] = v;
            }
        }

        const key = ApiKey.generateKey(userId, sector, entorno);
        const max = esAdmin(req) ? MAX_CLAVES.admin : MAX_CLAVES.user;
        const resultado = await ApiKey.createWithLimit({
            userId, name: name.trim(), description, sector, key, permissions: permisos, environment: entorno, rateLimit: limite
        }, max);
        if (resultado.limite) return next(new ErrorResponse(`Has alcanzado el límite de ${max} API Keys`, 403));

        res.status(201).json({
            success: true,
            data: { ...ApiKey.toApi(resultado.row), key }, // clave completa SOLO aquí
            message: '⚠️ Guarda esta clave. No podrás verla nuevamente.'
        });
    } catch (error) {
        if (error.code === '23503') return next(new ErrorResponse('Usuario no válido', 403));
        return next(aErrorResponse(error, 'Error al crear API Key'));
    }
});

/**
 * @desc    Obtener todas las API Keys del usuario
 * @route   GET /api/developer/keys
 * @access  Private
 */
exports.getApiKeys = asyncHandler(async (req, res, next) => {
    try {
        const userId = exigirUsuario(req);
        const apiKeys = (await ApiKey.listForUser(userId)).map(ApiKey.toApi);
        res.status(200).json({ success: true, count: apiKeys.length, data: apiKeys });
    } catch (error) {
        return next(aErrorResponse(error, 'Error al obtener API Keys'));
    }
});

/**
 * @desc    Obtener detalles de una API Key específica
 * @route   GET /api/developer/keys/:id
 * @access  Private
 */
exports.getApiKeyById = asyncHandler(async (req, res, next) => {
    try {
        const { apiKey } = await cargarPropia(req);
        res.status(200).json({ success: true, data: apiKey });
    } catch (error) {
        return next(aErrorResponse(error, 'Error al obtener API Key'));
    }
});

/**
 * @desc    Actualizar API Key (permisos, nombre, rate limits)
 * @route   PUT /api/developer/keys/:id
 * @access  Private
 */
exports.updateApiKey = asyncHandler(async (req, res, next) => {
    try {
        const { row } = await cargarPropia(req);
        const body = req.body || {};

        // Sólo scopes del sector de la clave, y límites que no superen el valor por defecto (salvo administrador).
        if (body.permissions !== undefined) {
            const ajenos = permisosNoPermitidos(row.sector, body.permissions);
            if (ajenos.length) return next(new ErrorResponse(`Permisos no válidos para el sector ${row.sector}: ${ajenos.join(', ')}`, 400));
        }
        if (body.rateLimit && !esAdmin(req)) {
            for (const campo of ['requestsPerMinute', 'requestsPerDay']) {
                if (body.rateLimit[campo] !== undefined && body.rateLimit[campo] > LIMITE_POR_DEFECTO[campo]) {
                    return next(new ErrorResponse(`${campo} no puede superar ${LIMITE_POR_DEFECTO[campo]}`, 400));
                }
            }
        }

        const updated = await ApiKey.updateFields(row.id, body);
        if (!updated) return next(new ErrorResponse('API Key no encontrada', 404));
        res.status(200).json({ success: true, data: ApiKey.toApi(updated) });
    } catch (error) {
        return next(aErrorResponse(error, 'Error al actualizar API Key'));
    }
});

/**
 * @desc    Eliminar/Revocar API Key
 * @route   DELETE /api/developer/keys/:id
 * @access  Private
 */
exports.deleteApiKey = asyncHandler(async (req, res, next) => {
    try {
        const { row } = await cargarPropia(req);
        await ApiKey.revokeById(row.id); // soft delete
        res.status(200).json({ success: true, data: {}, message: 'API Key revocada exitosamente' });
    } catch (error) {
        return next(aErrorResponse(error, 'Error al revocar API Key'));
    }
});

/**
 * @desc    Rotar API Key (generar nueva clave)
 * @route   POST /api/developer/keys/:id/rotate
 * @access  Private
 */
exports.rotateApiKey = asyncHandler(async (req, res, next) => {
    try {
        const { row } = await cargarPropia(req);
        const rotada = await ApiKey.rotate(row.id);
        if (!rotada) return next(new ErrorResponse('API Key no encontrada', 404));
        res.status(200).json({
            success: true,
            data: { ...ApiKey.toApi(rotada.row), key: rotada.key }, // devolver la clave completa, una sola vez
            message: '⚠️ Nueva clave generada. Actualiza tu aplicación.'
        });
    } catch (error) {
        return next(aErrorResponse(error, 'Error al rotar API Key'));
    }
});

/**
 * @desc    Obtener estadísticas de uso de una API Key
 * @route   GET /api/developer/keys/:id/usage
 * @access  Private
 */
exports.getApiKeyUsageStats = asyncHandler(async (req, res, next) => {
    try {
        const { apiKey } = await cargarPropia(req);
        res.status(200).json({ success: true, data: { ...apiKey.usage, rateLimit: apiKey.rateLimit } });
    } catch (error) {
        return next(aErrorResponse(error, 'Error al obtener el uso de la API Key'));
    }
});

/**
 * @desc    Probar API Key con request simulado
 * @route   POST /api/developer/keys/:id/test
 * @access  Private
 */
exports.testApiKey = asyncHandler(async (req, res, next) => {
    try {
        const { apiKey } = await cargarPropia(req);
        const { endpoint, permission } = req.body || {};

        if (apiKey.status !== 'active') {
            return res.status(200).json({ success: false, test: { status: 'failed', reason: `API Key está ${apiKey.status}` } });
        }
        if (apiKey.expiresAt && new Date(apiKey.expiresAt).getTime() < Date.now()) {
            return res.status(200).json({ success: false, test: { status: 'failed', reason: 'API Key caducada' } });
        }
        if (permission && !apiKey.permissions.includes(permission)) {
            return res.status(200).json({ success: false, test: { status: 'failed', reason: `Permiso '${permission}' no otorgado` } });
        }

        res.status(200).json({
            success: true,
            test: {
                status: 'success',
                message: 'API Key es válida y funcional',
                endpoint: typeof endpoint === 'string' ? endpoint.slice(0, 200) : 'N/A',
                permissions: apiKey.permissions
            }
        });
    } catch (error) {
        return next(aErrorResponse(error, 'Error al probar la API Key'));
    }
});

/**
 * @desc    Agregar webhook a una API Key
 * @route   POST /api/developer/keys/:id/webhooks
 * @access  Private
 */
exports.addWebhook = asyncHandler(async (req, res, next) => {
    try {
        const { url, events, secret } = req.body || {};

        // Validación básica
        if (!url || !Array.isArray(events) || events.length === 0) return next(new ErrorResponse('URL y eventos son requeridos', 400));
        if (events.length > 50 || events.some((e) => typeof e !== 'string' || !e || e.length > 100)) return next(new ErrorResponse('eventos no válidos', 400));
        if (secret !== undefined && (typeof secret !== 'string' || secret.length < 16 || secret.length > 200)) {
            return next(new ErrorResponse('El secreto debe tener entre 16 y 200 caracteres', 400));
        }
        // La URL no puede apuntar a la red interna (SSRF): antes bastaba con que `new URL()` la aceptara.
        const mala = validarUrlWebhook(url);
        if (mala) return next(new ErrorResponse(mala, 400));

        const { row } = await cargarPropia(req);
        const webhook = await ApiKey.addWebhook(row.id, { url, events, secret });
        if (!webhook) return next(new ErrorResponse('API Key no encontrada', 404));
        if (webhook.limite) return next(new ErrorResponse('Máximo 20 webhooks por clave', 403));

        res.status(201).json({ success: true, data: webhook, message: 'Webhook agregado exitosamente' }); // el secreto se ve sólo ahora
    } catch (error) {
        return next(aErrorResponse(error, 'Error al agregar el webhook'));
    }
});

/**
 * @desc    Eliminar webhook de una API Key
 * @route   DELETE /api/developer/keys/:keyId/webhooks/:webhookId
 * @access  Private
 */
exports.deleteWebhook = asyncHandler(async (req, res, next) => {
    try {
        const { keyId, webhookId } = req.params;
        const { row } = await cargarPropia(req, keyId);
        const existia = await ApiKey.removeWebhook(row.id, webhookId);
        if (!existia) return next(new ErrorResponse('Webhook no encontrado', 404));
        res.status(200).json({ success: true, message: 'Webhook eliminado exitosamente' });
    } catch (error) {
        return next(aErrorResponse(error, 'Error al eliminar el webhook'));
    }
});

/**
 * @desc    Obtener webhooks de una API Key (sin sus secretos: sólo se ven al crearlos)
 * @route   GET /api/developer/keys/:id/webhooks
 * @access  Private
 */
exports.getWebhooks = asyncHandler(async (req, res, next) => {
    try {
        const { apiKey } = await cargarPropia(req);
        res.status(200).json({ success: true, data: apiKey.webhooks });
    } catch (error) {
        return next(aErrorResponse(error, 'Error al obtener los webhooks'));
    }
});

/**
 * @desc    Obtener estadísticas agregadas de uso de todas las API Keys de una wallet
 * @route   GET /api/developer/usage-stats/:address
 * @access  Public (no requiere auth, usa address de wallet)
 */
exports.getUsageStats = asyncHandler(async (req, res, next) => {
    const { address } = req.params;
    if (!address || !/^0x[0-9a-fA-F]{40}$/.test(address)) return next(new ErrorResponse('Address de wallet requerida', 400));

    try {
        res.json({ success: true, data: await ApiKey.usageByWallet(address) });
    } catch (error) {
        return next(aErrorResponse(error, 'Error al obtener las estadísticas de uso'));
    }
});
