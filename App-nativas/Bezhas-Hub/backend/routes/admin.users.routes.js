const express = require('express');
const bcrypt = require('bcryptjs');
const router = express.Router();
const User = require('../models/pg/User');
const AuditLog = require('../models/pg/AuditLog');
const { UserRole, derivarRol } = require('../config/userRoles');
const { requireAuth, requireAdmin, isSuperAdmin } = require('../middleware/auth.middleware');
const { adminUserUpdateSchema, userFilterSchema } = require('../lib/validations/user.validation');
const logger = require('../utils/logger');

/**
 * Administración de usuarios. Persistencia: PostgreSQL (`users`; migración 033 para baneo y verificación).
 *
 * Antes trabajaba sobre el `User` en memoria de `mockModels`: nada se guardaba de verdad, y `requireAdmin` leía un `req.user.role` que el usuario
 * de Postgres no tiene (ningún administrador real podía usarlas). Reglas que se mantienen o se añaden:
 *  - Una cuenta de SUPER_ADMIN_WALLETS no se modifica, banea ni cambia de contraseña desde aquí.
 *  - Nadie se baja el rol ni se banea a sí mismo.
 *  - Dar o quitar ADMIN sólo lo hacen los SUPER_ADMIN_WALLETS (un administrador normal no puede crear ni destituir a otros administradores).
 *  - Cada cambio queda en el registro de auditoría (quién, a quién, qué).
 *  - Los errores 500 no devuelven el mensaje interno.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MIN_PASSWORD = 8;

const actorId = (req) => String(req.user?.id || req.user?._id || '');

function vistaListado(r) {
    return {
        _id: r.id,
        walletAddress: r.wallet_address,
        username: r.username,
        firstName: r.first_name,
        lastName: r.last_name,
        email: r.email,
        avatarUrl: r.profile_image,
        role: derivarRol(r.roles),
        roles: r.roles,
        subscription: r.subscription,
        isVerified: r.is_verified === true,
        isBanned: r.is_banned === true,
        banReason: r.ban_reason || undefined,
        createdAt: r.created_at,
        updatedAt: r.updated_at
    };
}

function vistaDetalle(r) {
    return { ...vistaListado(r), bio: r.bio, coverUrl: r.cover_image, interests: r.interests || [], bannedAt: r.banned_at || undefined };
}

function interno(res, error, mensaje) {
    logger.error({ err: error }, `admin.users: ${mensaje}`);
    return res.status(500).json({ success: false, error: mensaje });
}

/** Anota la acción en el registro de auditoría (nunca rompe la operación si el registro falla: `AuditLog.log` no lanza). */
function auditar(req, accion, objetivo, anterior, nuevo) {
    return AuditLog.log({
        user: UUID.test(actorId(req)) ? actorId(req) : null,
        performedBy: req.user?.walletAddress || actorId(req) || 'admin',
        action: accion,
        resource: 'user',
        resourceId: objetivo,
        section: 'admin-users',
        previousState: anterior,
        newState: nuevo
    });
}

/** Carga el usuario objetivo o responde 404; responde 403 si es un Super Admin (cuando `protegido`). Devuelve la fila o null (ya respondido). */
async function cargarObjetivo(req, res, { protegido = true, mensaje403 } = {}) {
    const { userId } = req.params;
    if (!UUID.test(userId)) { res.status(404).json({ success: false, error: 'User not found' }); return null; }
    const fila = await User.findForAdmin(userId);
    if (!fila) { res.status(404).json({ success: false, error: 'User not found' }); return null; }
    if (protegido && isSuperAdmin(fila.wallet_address)) {
        res.status(403).json({ success: false, error: mensaje403 || 'Cannot modify Super Admin accounts. This wallet is protected by the platform owner.' });
        return null;
    }
    return fila;
}

/**
 * @route   GET /api/admin/users
 * @desc    Listado con filtros y paginación (page, limit ≤ 100)
 * @access  Admin only
 */
router.get('/', requireAuth, requireAdmin, async (req, res) => {
    try {
        const { role, subscription, isVerified, isBanned, search, page, limit } = req.query;
        const filtros = {
            role,
            subscription,
            isVerified: isVerified === 'true' ? true : isVerified === 'false' ? false : undefined,
            isBanned: isBanned === 'true' ? true : isBanned === 'false' ? false : undefined,
            search
        };
        const validacion = userFilterSchema.safeParse(filtros);
        if (!validacion.success) {
            return res.status(400).json({ success: false, error: 'Invalid filter parameters', details: validacion.error.errors });
        }
        const r = await User.listForAdmin({ ...filtros, page, limit });
        res.json({ success: true, users: r.users.map(vistaListado), total: r.total, page: r.page, limit: r.limit });
    } catch (error) {
        interno(res, error, 'Error fetching users');
    }
});

/**
 * @route   GET /api/admin/users/stats/overview
 * @access  Admin only
 */
router.get('/stats/overview', requireAuth, requireAdmin, async (req, res) => {
    try {
        res.json({ success: true, stats: await User.adminStats() });
    } catch (error) {
        interno(res, error, 'Error fetching statistics');
    }
});

/**
 * @route   GET /api/admin/users/:userId
 * @access  Admin only
 */
router.get('/:userId', requireAuth, requireAdmin, async (req, res) => {
    try {
        const fila = await cargarObjetivo(req, res, { protegido: false });
        if (!fila) return;
        res.json({ success: true, user: vistaDetalle(fila) });
    } catch (error) {
        interno(res, error, 'Error fetching user');
    }
});

/**
 * @route   PUT /api/admin/users/:userId
 * @desc    Cambia rol, suscripción, verificación o baneo
 * @access  Admin only
 */
router.put('/:userId', requireAuth, requireAdmin, async (req, res) => {
    try {
        const updates = req.body || {};
        const validacion = adminUserUpdateSchema.safeParse({ userId: req.params.userId, ...updates });
        if (!validacion.success) {
            return res.status(400).json({ success: false, error: 'Invalid update data', details: validacion.error.errors });
        }

        const objetivo = await cargarObjetivo(req, res);
        if (!objetivo) return;
        const { role, subscription, isVerified, isBanned } = validacion.data;
        const yo = actorId(req);
        const esYo = yo === req.params.userId;
        const rolActual = derivarRol(objetivo.roles);

        if (esYo && role !== undefined && role !== UserRole.ADMIN) {
            return res.status(400).json({ success: false, error: 'Cannot demote yourself from admin role' });
        }
        if (esYo && isBanned === true) {
            return res.status(400).json({ success: false, error: 'Cannot ban yourself' });
        }
        // Crear o destituir administradores sólo lo hace un Super Admin.
        if (role !== undefined && (role === UserRole.ADMIN || rolActual === UserRole.ADMIN) && role !== rolActual && !isSuperAdmin(req.user?.walletAddress)) {
            return res.status(403).json({ success: false, error: 'Only a Super Admin can grant or revoke the ADMIN role' });
        }

        if (role !== undefined && role !== rolActual) await User.setRole(req.params.userId, role);
        if (subscription !== undefined) await User.setSubscription(req.params.userId, subscription);
        if (isVerified !== undefined) await User.setVerified(req.params.userId, isVerified);
        if (isBanned !== undefined) await User.setBan(req.params.userId, isBanned, { reason: updates.banReason, by: yo });

        const nuevo = await User.findForAdmin(req.params.userId);
        await auditar(req, 'USER_UPDATED', req.params.userId,
            { role: rolActual, subscription: objetivo.subscription, isVerified: objetivo.is_verified, isBanned: objetivo.is_banned },
            { role: derivarRol(nuevo.roles), subscription: nuevo.subscription, isVerified: nuevo.is_verified, isBanned: nuevo.is_banned });

        res.json({
            success: true,
            message: 'User updated successfully',
            user: { _id: nuevo.id, walletAddress: nuevo.wallet_address, username: nuevo.username, role: derivarRol(nuevo.roles), subscription: nuevo.subscription, isVerified: nuevo.is_verified, isBanned: nuevo.is_banned }
        });
    } catch (error) {
        interno(res, error, 'Error updating user');
    }
});

/**
 * @route   POST /api/admin/users/:userId/ban
 * @desc    Banea o desbanea (body: { ban = true, reason })
 * @access  Admin only
 */
router.post('/:userId/ban', requireAuth, requireAdmin, async (req, res) => {
    try {
        const { ban = true, reason } = req.body || {};
        if (typeof ban !== 'boolean') return res.status(400).json({ success: false, error: 'ban must be a boolean' });
        if (reason !== undefined && (typeof reason !== 'string' || reason.length > 500)) return res.status(400).json({ success: false, error: 'reason must be a string of up to 500 characters' });

        const objetivo = await cargarObjetivo(req, res, { mensaje403: 'Cannot ban Super Admin accounts' });
        if (!objetivo) return;
        if (actorId(req) === req.params.userId) return res.status(400).json({ success: false, error: 'Cannot ban yourself' });
        // Un administrador no banea a otro administrador: eso es cosa de un Super Admin.
        if (ban && derivarRol(objetivo.roles) === UserRole.ADMIN && !isSuperAdmin(req.user?.walletAddress)) {
            return res.status(403).json({ success: false, error: 'Only a Super Admin can ban an administrator' });
        }

        const nuevo = await User.setBan(req.params.userId, ban, { reason, by: actorId(req) });
        await auditar(req, ban ? 'USER_BANNED' : 'USER_UNBANNED', req.params.userId, { isBanned: objetivo.is_banned }, { isBanned: nuevo.is_banned, reason: ban ? reason : undefined });

        res.json({
            success: true,
            message: ban ? 'User banned successfully' : 'User unbanned successfully',
            user: { _id: nuevo.id, walletAddress: nuevo.wallet_address, username: nuevo.username, isBanned: nuevo.is_banned }
        });
    } catch (error) {
        interno(res, error, 'Error updating ban status');
    }
});

/**
 * @route   POST /api/admin/users/:userId/password
 * @desc    Cambia la contraseña de un usuario (restablecimiento por un administrador)
 * @access  Admin only
 */
router.post('/:userId/password', requireAuth, requireAdmin, async (req, res) => {
    try {
        const { password } = req.body || {};
        if (typeof password !== 'string' || password.length < MIN_PASSWORD || password.length > 128) {
            return res.status(400).json({ success: false, error: `La contraseña debe tener entre ${MIN_PASSWORD} y 128 caracteres` });
        }

        const objetivo = await cargarObjetivo(req, res, { mensaje403: 'No se puede cambiar la contraseña de un Super Admin' });
        if (!objetivo) return;
        // Cambiar la contraseña de otro administrador equivale a tomar su cuenta: sólo un Super Admin.
        if (derivarRol(objetivo.roles) === UserRole.ADMIN && actorId(req) !== req.params.userId && !isSuperAdmin(req.user?.walletAddress)) {
            return res.status(403).json({ success: false, error: 'Only a Super Admin can change an administrator password' });
        }

        await User.setPasswordHash(req.params.userId, await bcrypt.hash(password, 12));
        await auditar(req, 'USER_PASSWORD_RESET', req.params.userId, undefined, { changed: true }); // la contraseña NO se registra

        res.json({ success: true, message: 'Contraseña actualizada exitosamente' });
    } catch (error) {
        interno(res, error, 'Error actualizando contraseña');
    }
});

/**
 * @route   POST /api/admin/users/:userId/verify
 * @desc    Verifica o quita la verificación del perfil (body: { verify = true })
 * @access  Admin only
 */
router.post('/:userId/verify', requireAuth, requireAdmin, async (req, res) => {
    try {
        const { verify = true } = req.body || {};
        if (typeof verify !== 'boolean') return res.status(400).json({ success: false, error: 'verify must be a boolean' });

        const objetivo = await cargarObjetivo(req, res, { protegido: false });
        if (!objetivo) return;

        const nuevo = await User.setVerified(req.params.userId, verify);
        await auditar(req, verify ? 'USER_VERIFIED' : 'USER_UNVERIFIED', req.params.userId, { isVerified: objetivo.is_verified }, { isVerified: nuevo.is_verified });

        res.json({
            success: true,
            message: verify ? 'User verified successfully' : 'User unverified',
            user: { _id: nuevo.id, walletAddress: nuevo.wallet_address, username: nuevo.username, isVerified: nuevo.is_verified }
        });
    } catch (error) {
        interno(res, error, 'Error updating verification status');
    }
});

module.exports = router;
