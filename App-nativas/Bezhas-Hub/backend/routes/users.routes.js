const express = require('express');
const router = express.Router();
const User = require('../models/pg/User');
const UserActivity = require('../models/pg/UserActivity');
const { requireAuth, authenticateFromJwt } = require('../middleware/auth.middleware');
const { userProfileSchema } = require('../lib/validations/user.validation');
const logger = require('../utils/logger');

/**
 * Perfil y actividad de usuario. Persistencia: PostgreSQL (`users`, `user_stats`, `user_activity`; migración 032).
 *
 * Antes los perfiles vivían en una base en memoria (`mockModels`) y la actividad en `Map` de proceso que no se vaciaban nunca; y,
 * sobre todo, NINGUNA ruta pedía sesión:
 *  - `PUT /profile/:address` dejaba que cualquiera cambiase el nombre, el email o el avatar de cualquier wallet;
 *  - `GET /profile/:address` devolvía el email de cualquiera y CREABA un usuario por cada dirección consultada;
 *  - las rutas de seguimiento y de lectura de actividad no comprobaban de quién eran los datos.
 * Ahora: el perfil público no lleva email ni rol (el dueño sí los ve), editar y todo lo de actividad exigen un JWT firmado y que la
 * dirección sea la de la sesión, y consultar un perfil no crea nada.
 */

const WALLET = /^0x[0-9a-fA-F]{40}$/;

const esDueno = (user, address) => !!user?.walletAddress && String(user.walletAddress).toLowerCase() === String(address).toLowerCase();

function perfilPublico(row, stats) {
    return {
        _id: row.id,
        address: row.wallet_address,
        username: row.username,
        firstName: row.first_name,
        lastName: row.last_name,
        bio: row.bio,
        avatarUrl: row.profile_image,
        coverUrl: row.cover_image,
        interests: row.interests || [],
        isVerified: row.is_email_verified === true,
        createdAt: row.created_at,
        stats
    };
}

/** Datos que sólo ve el dueño de la cuenta. */
function camposPrivados(row) {
    return { email: row.email, role: Array.isArray(row.roles) && row.roles.includes('ADMIN') ? 'ADMIN' : 'USER', roles: row.roles, subscription: row.subscription };
}

/** Exige que la dirección de la ruta o del cuerpo sea la de la sesión. Va después de `requireAuth`. */
function soloMiDireccion(extraer) {
    return (req, res, next) => {
        const address = extraer(req);
        if (!address || !WALLET.test(String(address))) {
            return res.status(400).json({ success: false, error: 'Dirección de wallet no válida' });
        }
        if (!esDueno(req.user, address)) {
            return res.status(403).json({ success: false, error: 'Sólo puedes consultar o modificar los datos de tu propia cuenta' });
        }
        next();
    };
}

function errorInterno(res, err, mensaje) {
    if (err && err.code === 'VALIDATION') return res.status(400).json({ success: false, error: err.message });
    logger.error({ err }, `users: ${mensaje}`);
    return res.status(500).json({ success: false, error: mensaje });
}

// Obtener perfil de usuario por dirección de wallet (público; el dueño ve además sus datos privados)
router.get('/profile/:address', async (req, res) => {
    try {
        const { address } = req.params;
        if (!WALLET.test(address)) return res.status(400).json({ success: false, error: 'Dirección de wallet no válida' });

        const row = await User.findProfileByWallet(address);
        if (!row) return res.status(404).json({ success: false, error: 'Perfil no encontrado' }); // ya no se crea un usuario por consultar

        const stats = await UserActivity.statsOnly(row.id);
        const profile = perfilPublico(row, stats);

        const sesion = await authenticateFromJwt(req).catch(() => null);
        if (sesion && esDueno(sesion, address)) Object.assign(profile, camposPrivados(row));

        res.json({ success: true, profile });
    } catch (error) {
        errorInterno(res, error, 'Error al obtener el perfil del usuario');
    }
});

// Actualizar perfil de usuario: sólo el dueño
router.put('/profile/:address', requireAuth, soloMiDireccion((req) => req.params.address), async (req, res) => {
    try {
        const validation = userProfileSchema.safeParse(req.body || {});
        if (!validation.success) {
            return res.status(400).json({ success: false, error: 'Invalid profile data', details: validation.error.errors });
        }

        const updated = await User.updateProfile(req.user.id || req.user._id, validation.data);
        if (!updated) return res.status(404).json({ success: false, error: 'Perfil no encontrado' });

        res.json({
            success: true,
            profile: { ...perfilPublico(updated, await UserActivity.statsOnly(updated.id)), ...camposPrivados(updated), updatedAt: updated.updated_at }
        });
    } catch (error) {
        if (error.code === 'CONFLICT') return res.status(409).json({ success: false, error: error.message, field: error.field });
        errorInterno(res, error, 'Error al actualizar el perfil');
    }
});

// Registrar visita a la página
router.post('/track-visit', requireAuth, soloMiDireccion((req) => req.body?.address), async (req, res) => {
    try {
        await UserActivity.record(req.user.id || req.user._id, 'visit', { page: req.body.page });
        res.json({ success: true, message: 'Visita registrada correctamente' });
    } catch (error) {
        errorInterno(res, error, 'Error al registrar la visita');
    }
});

// Sincronizar actividad del usuario
router.post('/sync-activity', requireAuth, soloMiDireccion((req) => req.body?.address), async (req, res) => {
    try {
        const { sectionsViewed, timeSpent, interactions } = req.body;
        const stats = await UserActivity.record(req.user.id || req.user._id, 'sync', { sectionsViewed, timeSpent, interactions });
        res.json({ success: true, message: 'Actividad sincronizada correctamente', profile: { address: req.user.walletAddress, stats } });
    } catch (error) {
        errorInterno(res, error, 'Error al sincronizar actividad');
    }
});

// Registrar interacción específica
router.post('/track-interaction', requireAuth, soloMiDireccion((req) => req.body?.address), async (req, res) => {
    try {
        const { action, sectionId, metadata } = req.body;
        if (!action) return res.status(400).json({ success: false, error: 'Dirección y acción son requeridas' });
        await UserActivity.record(req.user.id || req.user._id, 'interaction', { action, sectionId, metadata });
        res.json({ success: true, message: 'Interacción registrada correctamente' });
    } catch (error) {
        errorInterno(res, error, 'Error al registrar la interacción');
    }
});

// Obtener historial de actividad del usuario: sólo el dueño
router.get('/activity/:address', requireAuth, soloMiDireccion((req) => req.params.address), async (req, res) => {
    try {
        const { limit = 50, type } = req.query;
        const activities = await UserActivity.list(req.user.id || req.user._id, { limit, type });
        res.json({ success: true, activities, total: activities.length });
    } catch (error) {
        errorInterno(res, error, 'Error al obtener el historial de actividad');
    }
});

// Obtener estadísticas agregadas: sólo el dueño
router.get('/stats/:address', requireAuth, soloMiDireccion((req) => req.params.address), async (req, res) => {
    try {
        res.json({ success: true, stats: await UserActivity.getStats(req.user.id || req.user._id) });
    } catch (error) {
        errorInterno(res, error, 'Error al obtener las estadísticas');
    }
});

module.exports = router;
