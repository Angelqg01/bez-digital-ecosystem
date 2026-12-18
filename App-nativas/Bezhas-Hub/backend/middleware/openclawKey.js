const crypto = require('crypto');
const logger = require('../utils/logger');

/**
 * Autenticación de las rutas /api/openclaw con la clave del servicio (OPENCLAW_API_KEY).
 *
 * SEGURIDAD: antes `NODE_ENV !== 'production'` saltaba la comprobación entera. Cualquier despliegue sin NODE_ENV=production (staging,
 * una instancia mal configurada) dejaba abiertas provisión, revocación y rotación de credenciales de clientes. Ahora:
 *   - test:        se omite (los tests no llevan clave);
 *   - development: se omite SÓLO si no hay clave configurada, y se avisa en el log;
 *   - cualquier otro entorno: la clave es obligatoria; sin ella configurada responde 503 (falla cerrado) y sin cabecera, 401.
 * La comparación es en tiempo constante.
 */
function iguales(recibida, esperada) {
    const a = crypto.createHash('sha256').update(String(recibida)).digest();
    const b = crypto.createHash('sha256').update(String(esperada)).digest();
    return crypto.timingSafeEqual(a, b);
}

function requireOpenClawKey(req, res, next) {
    const entorno = process.env.NODE_ENV;
    const esperada = process.env.OPENCLAW_API_KEY;

    if (entorno === 'test') return next();
    if (!esperada) {
        if (entorno === 'development') {
            logger.warn('OPENCLAW_API_KEY sin configurar: las rutas /api/openclaw quedan abiertas (sólo en development)');
            return next();
        }
        return res.status(503).json({ success: false, error: 'OpenCLaw API key not configured' });
    }

    const recibida = req.headers['x-api-key'] || req.headers['x-openclaw-key'];
    if (!recibida || !iguales(recibida, esperada)) {
        return res.status(401).json({ success: false, error: 'Invalid or missing OpenCLaw API key' });
    }
    next();
}

module.exports = { requireOpenClawKey, iguales };
