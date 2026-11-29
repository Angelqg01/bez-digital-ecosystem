const crypto = require('crypto');
const pool = require('../../db/pool');

/**
 * Claves de API del Universal Bridge (migración 029; antes `BridgeApiKey.model.js` en Mongo).
 *
 * La clave NUNCA se guarda: sólo sha256(clave) y los 12 primeros caracteres. `create` y `regenerate` devuelven la clave completa
 * una única vez; después no se puede recuperar. Las estadísticas se actualizan con UPDATE atómico.
 */

const PLATFORMS = ['vinted', 'amazon', 'ebay', 'maersk', 'fedex', 'dhl', 'stripe', 'paypal', 'other'];
const PERMISOS = ['inventory', 'logistics', 'payments', 'orders'];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CAMPOS_ACTUALIZABLES = ['name', 'description', 'active', 'permissions', 'rateLimit', 'expiresAt', 'ipWhitelist'];

const hashKey = (key) => crypto.createHash('sha256').update(String(key)).digest('hex');
const generateKey = () => `bez_${crypto.randomBytes(32).toString('hex')}`;
const isValidKeyFormat = (key) => typeof key === 'string' && key.length >= 32 && key.length <= 128 && key.startsWith('bez_');

function error(code, message) {
    return Object.assign(new Error(message), { code });
}

function normalizarPermisos(permisos = {}) {
    const p = permisos && typeof permisos === 'object' ? permisos : {};
    return Object.fromEntries(PERMISOS.map((k) => [k, p[k] === true]));
}

function entero(valor, defecto, nombre) {
    if (valor === undefined || valor === null || valor === '') return defecto;
    const n = Number(valor);
    if (!Number.isInteger(n) || n <= 0) throw error('VALIDATION', `${nombre} debe ser un entero positivo`);
    return n;
}

function fecha(valor, nombre) {
    if (valor === undefined || valor === null || valor === '') return null;
    const d = new Date(valor);
    if (Number.isNaN(d.getTime())) throw error('VALIDATION', `${nombre} no es una fecha válida`);
    return d;
}

function listaIps(valor) {
    if (valor === undefined || valor === null) return [];
    if (!Array.isArray(valor) || valor.some((ip) => typeof ip !== 'string' || !ip.trim() || ip.length > 64)) {
        throw error('VALIDATION', 'ipWhitelist debe ser una lista de direcciones IP');
    }
    return valor.map((ip) => ip.trim());
}

function hydrate(row) {
    if (!row) return null;
    const expiresAt = row.expires_at || null;
    const key = {
        id: row.id,
        _id: row.id,
        keyPrefix: row.key_prefix,
        name: row.name,
        description: row.description,
        userId: row.user_id,
        platform: row.platform,
        permissions: row.permissions,
        rateLimit: { requestsPerMinute: row.requests_per_minute, requestsPerDay: row.requests_per_day },
        active: row.active,
        lastUsedAt: row.last_used_at,
        stats: {
            totalRequests: Number(row.total_requests),
            successfulRequests: Number(row.successful_requests),
            failedRequests: Number(row.failed_requests),
            lastError: row.last_error
        },
        ipWhitelist: row.ip_whitelist || [],
        expiresAt,
        metadata: row.metadata || {},
        createdAt: row.created_at,
        updatedAt: row.updated_at,
        isExpired() { return !!this.expiresAt && Date.now() > new Date(this.expiresAt).getTime(); },
        isActive() { return this.active && !this.isExpired(); },
        hasPermission(permiso) { return this.permissions?.[permiso] === true; }
    };
    // Sólo si la consulta unió con users (listado y estadísticas del admin).
    if (row.user_username !== undefined || row.user_email !== undefined) {
        key.user = { _id: row.user_id, id: row.user_id, username: row.user_username, email: row.user_email };
    }
    return key;
}

class BridgeApiKeyPG {
    static get PLATFORMS() { return PLATFORMS; }
    static get PERMISOS() { return PERMISOS; }
    static hashKey(key) { return hashKey(key); }
    static generateKey() { return generateKey(); }
    static isValidKeyFormat(key) { return isValidKeyFormat(key); }

    /** Crea una clave. Devuelve `{ record, key }`: `key` es la única vez que se ve completa. */
    static async create({ userId, name, description, platform, permissions, rateLimit = {}, expiresAt, ipWhitelist } = {}) {
        if (!UUID.test(String(userId))) throw error('VALIDATION', 'userId no es un identificador válido');
        if (!name || typeof name !== 'string' || !name.trim()) throw error('VALIDATION', 'name es obligatorio');
        if (!PLATFORMS.includes(platform)) throw error('VALIDATION', `platform debe ser uno de: ${PLATFORMS.join(', ')}`);

        const key = generateKey();
        const { rows } = await pool.query(
            `INSERT INTO bridge_api_keys
                (key_hash, key_prefix, name, description, user_id, platform, permissions,
                 requests_per_minute, requests_per_day, expires_at, ip_whitelist)
             VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8, $9, $10, $11)
             RETURNING *`,
            [
                hashKey(key), key.slice(0, 12), name.trim(), description || null, userId, platform,
                JSON.stringify(normalizarPermisos(permissions)),
                entero(rateLimit?.requestsPerMinute, 100, 'requestsPerMinute'),
                entero(rateLimit?.requestsPerDay, 10000, 'requestsPerDay'),
                fecha(expiresAt, 'expiresAt'),
                listaIps(ipWhitelist)
            ]
        );
        return { record: hydrate(rows[0]), key };
    }

    /** Busca por la clave completa (calcula el hash). */
    static async findByKey(key) {
        if (!isValidKeyFormat(key)) return null;
        const { rows } = await pool.query('SELECT * FROM bridge_api_keys WHERE key_hash = $1', [hashKey(key)]);
        return hydrate(rows[0]);
    }

    static async findById(id) {
        if (!UUID.test(String(id))) return null;
        const { rows } = await pool.query(
            `SELECT k.*, u.username AS user_username, u.email AS user_email
               FROM bridge_api_keys k LEFT JOIN users u ON u.id = k.user_id
              WHERE k.id = $1`,
            [id]
        );
        return hydrate(rows[0]);
    }

    static async list({ page = 1, limit = 20, platform, active } = {}) {
        const where = [];
        const params = [];
        if (platform) { params.push(platform); where.push(`k.platform = $${params.length}`); }
        if (active !== undefined) { params.push(active === true || active === 'true'); where.push(`k.active = $${params.length}`); }
        const filtro = where.length ? `WHERE ${where.join(' AND ')}` : '';
        const tam = Math.min(Math.max(parseInt(limit, 10) || 20, 1), 100);
        const pag = Math.max(parseInt(page, 10) || 1, 1);

        const total = await pool.query(`SELECT COUNT(*)::int AS n FROM bridge_api_keys k ${filtro}`, params);
        const { rows } = await pool.query(
            `SELECT k.*, u.username AS user_username, u.email AS user_email
               FROM bridge_api_keys k LEFT JOIN users u ON u.id = k.user_id
               ${filtro}
              ORDER BY k.created_at DESC, k.id
              LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
            [...params, tam, (pag - 1) * tam]
        );
        return { keys: rows.map(hydrate), total: total.rows[0].n, page: pag, limit: tam };
    }

    /** Actualiza sólo los campos permitidos. Un campo desconocido es un error (no se ignora en silencio). */
    static async update(id, updates = {}) {
        if (!UUID.test(String(id))) return null;
        const desconocidos = Object.keys(updates).filter((k) => !CAMPOS_ACTUALIZABLES.includes(k));
        if (desconocidos.length) throw error('VALIDATION', `Campos no permitidos: ${desconocidos.join(', ')}`);

        const sets = [];
        const params = [];
        const poner = (columna, valor, cast = '') => { params.push(valor); sets.push(`${columna} = $${params.length}${cast}`); };

        if (updates.name !== undefined) {
            if (typeof updates.name !== 'string' || !updates.name.trim()) throw error('VALIDATION', 'name no puede estar vacío');
            poner('name', updates.name.trim());
        }
        if (updates.description !== undefined) poner('description', updates.description || null);
        if (updates.active !== undefined) poner('active', updates.active === true);
        if (updates.permissions !== undefined) poner('permissions', JSON.stringify(normalizarPermisos(updates.permissions)), '::jsonb');
        if (updates.rateLimit !== undefined) {
            if (updates.rateLimit?.requestsPerMinute !== undefined) poner('requests_per_minute', entero(updates.rateLimit.requestsPerMinute, 100, 'requestsPerMinute'));
            if (updates.rateLimit?.requestsPerDay !== undefined) poner('requests_per_day', entero(updates.rateLimit.requestsPerDay, 10000, 'requestsPerDay'));
        }
        if (updates.expiresAt !== undefined) poner('expires_at', fecha(updates.expiresAt, 'expiresAt'));
        if (updates.ipWhitelist !== undefined) poner('ip_whitelist', listaIps(updates.ipWhitelist));

        if (!sets.length) return BridgeApiKeyPG.findById(id);
        params.push(id);
        const { rows } = await pool.query(
            `UPDATE bridge_api_keys SET ${sets.join(', ')}, updated_at = CURRENT_TIMESTAMP WHERE id = $${params.length} RETURNING *`,
            params
        );
        return hydrate(rows[0]);
    }

    static async remove(id) {
        if (!UUID.test(String(id))) return null;
        const { rows } = await pool.query('DELETE FROM bridge_api_keys WHERE id = $1 RETURNING *', [id]);
        return hydrate(rows[0]);
    }

    /** Genera otra clave para la misma configuración, invalida la anterior y pone las estadísticas a cero. */
    static async regenerate(id) {
        if (!UUID.test(String(id))) return null;
        const key = generateKey();
        const { rows } = await pool.query(
            `UPDATE bridge_api_keys
                SET key_hash = $2, key_prefix = $3,
                    total_requests = 0, successful_requests = 0, failed_requests = 0,
                    last_error = NULL, last_used_at = NULL, updated_at = CURRENT_TIMESTAMP
              WHERE id = $1 RETURNING *`,
            [id, hashKey(key), key.slice(0, 12)]
        );
        return rows[0] ? { record: hydrate(rows[0]), key } : null;
    }

    /** Cuenta una petición de forma atómica (varias a la vez no pierden cuentas). */
    static async recordRequest(id, ok = true, mensajeError = null) {
        if (!UUID.test(String(id))) return;
        await pool.query(
            `UPDATE bridge_api_keys
                SET total_requests = total_requests + 1,
                    successful_requests = successful_requests + CASE WHEN $2 THEN 1 ELSE 0 END,
                    failed_requests = failed_requests + CASE WHEN $2 THEN 0 ELSE 1 END,
                    last_error = CASE WHEN $2 THEN last_error ELSE $3 END,
                    last_used_at = CURRENT_TIMESTAMP
              WHERE id = $1`,
            [id, ok === true, mensajeError ? String(mensajeError).slice(0, 500) : null]
        );
    }
}

module.exports = BridgeApiKeyPG;
