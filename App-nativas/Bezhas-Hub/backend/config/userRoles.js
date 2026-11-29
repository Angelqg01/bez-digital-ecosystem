'use strict';

/**
 * Modelo de roles de usuario (Postgres).
 *
 * `users.roles` (lista JSONB) es la FUENTE DE VERDAD; el campo `role` del objeto de usuario es el rol más alto de esa lista, para el código que lo
 * pide en singular. Antes `role` sólo existía en el usuario en memoria de `mockModels`: con usuarios de Postgres era `undefined` y `requireAdmin`
 * rechazaba a todo el mundo (los administradores reales no podían usar las rutas de administración).
 *
 * Decisiones:
 *  - ADMIN es el único rol de administración. `DEVELOPER` es un desarrollador de la API (claves, webhooks), no un administrador: antes
 *    `requireAdmin` y `requireModerator` lo trataban como tal.
 *  - Dar o quitar ADMIN lo hacen sólo las wallets de SUPER_ADMIN_WALLETS.
 *  - Una cuenta baneada no entra, y banear/verificar/cambiar rol queda en el registro de auditoría.
 */
const UserRole = Object.freeze({
    USER: 'USER',
    CERTIFIED_USER: 'CERTIFIED_USER',
    EDITOR: 'EDITOR',
    MODERATOR: 'MODERATOR',
    DEVELOPER: 'DEVELOPER',
    ADMIN: 'ADMIN',
    HUMAN_RESOURCES: 'HUMAN_RESOURCES'
});

const SubscriptionTier = Object.freeze({ FREE: 'FREE', PREMIUM: 'PREMIUM', VIP: 'VIP' });

// De mayor a menor privilegio.
const PRIORIDAD = [UserRole.ADMIN, UserRole.MODERATOR, UserRole.EDITOR, UserRole.HUMAN_RESOURCES, UserRole.DEVELOPER, UserRole.CERTIFIED_USER, UserRole.USER];

/** Rol más alto de una lista de roles (USER si no hay ninguno reconocido). */
function derivarRol(roles) {
    const lista = Array.isArray(roles) ? roles : [];
    return PRIORIDAD.find((r) => lista.includes(r)) || UserRole.USER;
}

/** ¿El usuario tiene ese rol? Mira `roles` (Postgres) y, por compatibilidad, `role`. */
function tieneRol(user, rol) {
    if (!user) return false;
    return (Array.isArray(user.roles) && user.roles.includes(rol)) || user.role === rol;
}

/** Lista de roles que corresponde a «tener este rol»: USER siempre, más el rol (si no es USER). */
function rolesPara(rol) {
    return rol === UserRole.USER ? [UserRole.USER] : [UserRole.USER, rol];
}

module.exports = { UserRole, SubscriptionTier, PRIORIDAD, derivarRol, tieneRol, rolesPara };
