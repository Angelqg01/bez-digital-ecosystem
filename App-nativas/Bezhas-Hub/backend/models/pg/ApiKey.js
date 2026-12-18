const pool = require('../../db/pool');
const crypto = require('crypto');
const { v4: uuidv4 } = require('uuid');

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CAMPOS_ACTUALIZABLES = ['name', 'description', 'permissions', 'status', 'rateLimit', 'webhooks', 'ipWhitelist'];
const ESTADOS_EDITABLES = ['active', 'suspended'];   // 'revoked' sólo por la ruta de revocar (es irreversible)

function validacion(mensaje) {
    return Object.assign(new Error(mensaje), { code: 'VALIDATION' });
}

/**
 * Forma pública de una clave (la que devuelve la consola de desarrollador). NUNCA incluye `key` ni `key_hash`, y los webhooks salen sin
 * su secreto (sólo se ve al crearlos).
 */
function toApi(row) {
    if (!row) return null;
    return {
        _id: row.id,
        id: row.id,
        name: row.name,
        description: row.description,
        sector: row.sector,
        user: row.user_id,
        keyPrefix: row.key_prefix,
        permissions: row.permissions || [],
        environment: row.environment,
        status: row.status,
        usage: row.usage || {},
        rateLimit: row.rate_limit || {},
        ipWhitelist: row.ip_whitelist || [],
        webhooks: (row.webhooks || []).map(({ secret, ...w }) => w),
        lastRotated: row.last_rotated,
        expiresAt: row.expires_at,
        createdAt: row.created_at,
        updatedAt: row.updated_at
    };
}

class ApiKeyPG {
    static toApi(row) { return toApi(row); }

    /**
     * Crea una clave. La clave completa NO se guarda (migración 031): sólo su hash y su prefijo. Quien llama recibe `key` en claro por su
     * propia variable y debe enseñarla una única vez.
     */
    static async create(data) {
        const keyHash = data.keyHash || (data.key ? ApiKeyPG.hashKey(data.key) : null);
        if (!keyHash) throw validacion('Falta la clave o su hash');
        const keyPrefix = data.key ? String(data.key).slice(0, 16) : (data.keyPrefix || null);
        const query = `
            INSERT INTO api_keys (
                user_id, name, description, key_prefix, key_hash, sector,
                permissions, status, rate_limit, usage, achievements,
                environment, ip_whitelist, webhooks, metadata,
                last_rotated, expires_at, org_id, site_id,
                signing_secret, signature_required
            ) VALUES (
                $1, $2, $3, $4, $5, $6,
                $7::jsonb, $8, $9::jsonb, $10::jsonb, $11::jsonb,
                $12, $13::jsonb, $14::jsonb, $15::jsonb,
                $16, $17, $18::uuid, $19::uuid,
                $20, $21
            ) RETURNING *;
        `;
        const values = [
            data.userId,
            data.name,
            data.description || null,
            keyPrefix,
            keyHash,
            data.sector,
            JSON.stringify(data.permissions || []),
            data.status || 'active',
            JSON.stringify(data.rateLimit || { requestsPerMinute: 60, requestsPerDay: 10000 }),
            JSON.stringify(data.usage || { totalRequests: 0, requestsToday: 0, requestsThisMonth: 0, smartContractCalls: 0, identityValidations: 0 }),
            JSON.stringify(data.achievements || []),
            data.environment || 'development',
            JSON.stringify(data.ipWhitelist || []),
            JSON.stringify(data.webhooks || []),
            JSON.stringify(data.metadata || {}),
            data.lastRotated || null,
            data.expiresAt || null,
            data.orgId || null,
            data.siteId || null,
            data.signingSecret || null,
            data.signatureRequired === true
        ];

        const result = await pool.query(query, values);
        return result.rows[0];
    }

    /** Busca por la clave completa (calcula el hash: la clave ya no se guarda). */
    static async findByKey(key) {
        const result = await pool.query('SELECT * FROM api_keys WHERE key_hash = $1', [ApiKeyPG.hashKey(key)]);
        return result.rows[0];
    }

    static async findById(id) {
        if (!UUID.test(String(id))) return null;
        const { rows } = await pool.query('SELECT * FROM api_keys WHERE id = $1::uuid', [id]);
        return rows[0] || null;
    }

    /** Claves no revocadas de un usuario, de la más reciente a la más antigua. */
    static async listForUser(userId) {
        if (!UUID.test(String(userId))) return [];
        const { rows } = await pool.query("SELECT * FROM api_keys WHERE user_id = $1::uuid AND status <> 'revoked' ORDER BY created_at DESC", [userId]);
        return rows;
    }

    /**
     * Crea una clave respetando el máximo de claves vivas por usuario. Contar y crear van en una transacción con un bloqueo por usuario:
     * antes eran dos pasos y varias peticiones simultáneas se saltaban el límite. Devuelve `{ row }` o `{ limite: true }`.
     */
    static async createWithLimit(data, max) {
        const cn = await pool.getClient();
        try {
            await cn.query('BEGIN');
            await cn.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`api_keys:${data.userId}`]);
            const { rows: [{ n }] } = await cn.query("SELECT COUNT(*)::int AS n FROM api_keys WHERE user_id = $1::uuid AND status <> 'revoked'", [data.userId]);
            if (n >= max) { await cn.query('ROLLBACK'); return { limite: true }; }
            const keyHash = data.keyHash || ApiKeyPG.hashKey(data.key);
            const { rows } = await cn.query(
                `INSERT INTO api_keys (user_id, name, description, key_prefix, key_hash, sector, permissions, environment, rate_limit, ip_whitelist)
                 VALUES ($1::uuid, $2, $3, $4, $5, $6, $7::jsonb, $8, $9::jsonb, $10::jsonb) RETURNING *`,
                [
                    data.userId, data.name, data.description || null, String(data.key).slice(0, 16), keyHash, data.sector,
                    JSON.stringify(data.permissions || []), data.environment || 'development',
                    JSON.stringify(data.rateLimit || { requestsPerMinute: 60, requestsPerDay: 10000 }),
                    JSON.stringify(data.ipWhitelist || [])
                ]
            );
            await cn.query('COMMIT');
            return { row: rows[0] };
        } catch (err) {
            await cn.query('ROLLBACK').catch(() => {});
            throw err;
        } finally {
            cn.release();
        }
    }

    /** Actualiza sólo los campos permitidos. Un campo desconocido es un error. `revoked` no se puede poner ni quitar por aquí. */
    static async updateFields(id, updates = {}) {
        if (!UUID.test(String(id))) return null;
        const desconocidos = Object.keys(updates).filter((k) => !CAMPOS_ACTUALIZABLES.includes(k));
        if (desconocidos.length) throw validacion(`Campos no permitidos: ${desconocidos.join(', ')}`);
        const sets = [];
        const params = [];
        const poner = (col, val, cast = '') => { params.push(val); sets.push(`${col} = $${params.length}${cast}`); };
        if (updates.name !== undefined) {
            if (typeof updates.name !== 'string' || !updates.name.trim() || updates.name.length > 100) throw validacion('name debe tener entre 1 y 100 caracteres');
            poner('name', updates.name.trim());
        }
        if (updates.description !== undefined) {
            if (updates.description !== null && (typeof updates.description !== 'string' || updates.description.length > 500)) throw validacion('description no puede superar 500 caracteres');
            poner('description', updates.description);
        }
        if (updates.permissions !== undefined) {
            if (!Array.isArray(updates.permissions) || updates.permissions.some((p) => typeof p !== 'string')) throw validacion('permissions debe ser una lista de textos');
            poner('permissions', JSON.stringify(updates.permissions), '::jsonb');
        }
        if (updates.status !== undefined) {
            if (!ESTADOS_EDITABLES.includes(updates.status)) throw validacion(`status sólo puede ser: ${ESTADOS_EDITABLES.join(', ')}`);
            poner('status', updates.status);
        }
        if (updates.rateLimit !== undefined) {
            const r = updates.rateLimit || {};
            const ok = (v) => v === undefined || (Number.isInteger(v) && v > 0);
            if (typeof r !== 'object' || !ok(r.requestsPerMinute) || !ok(r.requestsPerDay)) throw validacion('rateLimit debe tener enteros positivos');
            sets.push(`rate_limit = rate_limit || $${params.push(JSON.stringify(r))}::jsonb`);
        }
        if (updates.webhooks !== undefined) throw validacion('Los webhooks se gestionan en sus propias rutas');
        if (updates.ipWhitelist !== undefined) {
            if (!Array.isArray(updates.ipWhitelist) || updates.ipWhitelist.some((ip) => typeof ip !== 'string' || !ip.trim() || ip.length > 64)) throw validacion('ipWhitelist debe ser una lista de IP');
            poner('ip_whitelist', JSON.stringify(updates.ipWhitelist.map((ip) => ip.trim())), '::jsonb');
        }
        if (!sets.length) return ApiKeyPG.findById(id);
        params.push(id);
        // No toca claves revocadas: una clave revocada no se reactiva ni se edita.
        const { rows } = await pool.query(
            `UPDATE api_keys SET ${sets.join(', ')}, updated_at = CURRENT_TIMESTAMP WHERE id = $${params.length}::uuid AND status <> 'revoked' RETURNING *`,
            params
        );
        return rows[0] || null;
    }

    /** Revoca por id (soft delete). Idempotente. */
    static async revokeById(id) {
        if (!UUID.test(String(id))) return null;
        const { rows } = await pool.query("UPDATE api_keys SET status = 'revoked', updated_at = CURRENT_TIMESTAMP WHERE id = $1::uuid RETURNING *", [id]);
        return rows[0] || null;
    }

    /** Rota la clave: nueva clave, hash y prefijo; la anterior deja de valer. No rota claves revocadas. Devuelve `{ row, key }`. */
    static async rotate(id) {
        const actual = await ApiKeyPG.findById(id);
        if (!actual || actual.status === 'revoked') return null;
        const key = ApiKeyPG.generateKey(actual.user_id, actual.sector, actual.environment);
        const { rows } = await pool.query(
            `UPDATE api_keys SET key_hash = $2, key_prefix = $3, last_rotated = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP
              WHERE id = $1::uuid AND status <> 'revoked' RETURNING *`,
            [id, ApiKeyPG.hashKey(key), key.slice(0, 16)]
        );
        return rows[0] ? { row: rows[0], key } : null;
    }

    /** Añade un webhook de forma atómica (varias altas simultáneas no se pisan). Devuelve el webhook completo, con su secreto. */
    static async addWebhook(id, { url, events, secret }) {
        if (!UUID.test(String(id))) return null;
        const webhook = { id: uuidv4(), url, events, secret: secret || crypto.randomBytes(32).toString('hex'), active: true };
        const { rows } = await pool.query(
            `UPDATE api_keys SET webhooks = webhooks || $2::jsonb, updated_at = CURRENT_TIMESTAMP
              WHERE id = $1::uuid AND status <> 'revoked' AND jsonb_array_length(webhooks) < 20 RETURNING id`,
            [id, JSON.stringify([webhook])]
        );
        return rows[0] ? webhook : { limite: true };
    }

    /** Quita un webhook por su id. Devuelve true si existía. */
    static async removeWebhook(id, webhookId) {
        if (!UUID.test(String(id))) return false;
        const { rowCount } = await pool.query(
            `UPDATE api_keys
                SET webhooks = COALESCE((SELECT jsonb_agg(w) FROM jsonb_array_elements(webhooks) w WHERE w->>'id' <> $2), '[]'::jsonb),
                    updated_at = CURRENT_TIMESTAMP
              WHERE id = $1::uuid AND EXISTS (SELECT 1 FROM jsonb_array_elements(webhooks) w WHERE w->>'id' = $2)`,
            [id, String(webhookId)]
        );
        return rowCount > 0;
    }

    /** Uso agregado de todas las claves vivas de la wallet (por `users.wallet_address`). */
    static async usageByWallet(address) {
        const { rows } = await pool.query(
            `SELECT
                COALESCE(SUM((k.usage->>'requestsThisMonth')::numeric), 0) AS "requestsThisMonth",
                COALESCE(SUM((k.usage->>'totalRequests')::numeric), 0) AS "totalRequests",
                COALESCE(SUM((k.usage->>'smartContractCalls')::numeric), 0) AS "smartContractCalls",
                COALESCE(SUM((k.usage->>'identityValidations')::numeric), 0) AS "identityValidations",
                COALESCE(SUM((k.usage->>'requestsToday')::numeric), 0) AS "requestsToday"
               FROM api_keys k JOIN users u ON u.id = k.user_id
              WHERE lower(u.wallet_address) = lower($1) AND k.status <> 'revoked'`,
            [String(address)]
        );
        return Object.fromEntries(Object.entries(rows[0]).map(([k, v]) => [k, Number(v)]));
    }

    /** Clave activa por su hash SHA-256 (auth máquina-a-máquina). */
    static async findActiveByHash(keyHash) {
        const result = await pool.query(
            `SELECT * FROM api_keys WHERE key_hash = $1 AND status = 'active' LIMIT 1`,
            [keyHash],
        );
        return result.rows[0] || null;
    }

    static async findByUserId(userId) {
        const result = await pool.query('SELECT * FROM api_keys WHERE user_id = $1 ORDER BY created_at DESC', [userId]);
        return result.rows;
    }

    /** Claves de una organización (panel B2B + facturación por sede). */
    static async findByOrg(orgId) {
        const result = await pool.query(
            'SELECT * FROM api_keys WHERE org_id = $1::uuid ORDER BY created_at DESC',
            [orgId],
        );
        return result.rows;
    }

    /** Revoca una clave dentro de su organización (defensa anti cross-tenant). */
    static async revoke(id, orgId) {
        const result = await pool.query(
            `UPDATE api_keys SET status = 'revoked' WHERE id = $1::uuid AND org_id = $2::uuid RETURNING id, status`,
            [id, orgId],
        );
        return result.rows[0] || null;
    }

    static async updateUsage(id, updates) {
        // updates can have requestsToday, totalRequests, etc.
        // Needs a merge, but simpler to read, merge, update.
        // Actually, could use jsonb_set in DB.
        const current = await pool.query('SELECT usage FROM api_keys WHERE id = $1', [id]);
        if (!current.rows[0]) return null;

        const newUsage = { ...current.rows[0].usage, ...updates, lastUsed: new Date().toISOString() };
        
        const query = `UPDATE api_keys SET usage = $1::jsonb WHERE id = $2 RETURNING *`;
        const result = await pool.query(query, [JSON.stringify(newUsage), id]);
        return result.rows[0];
    }

    /**
     * Activa/desactiva el scope de una SubApp sobre la clave (columna
     * `permissions` jsonb = lista de scopes). Idempotente. Lo usa el Plugin
     * WordPress al togglear una SubApp desde la consola embebida.
     */
    static async setSubappScope(id, scope, enabled) {
        if (!scope) return null;
        const current = await pool.query('SELECT permissions FROM api_keys WHERE id = $1::uuid', [id]);
        if (!current.rows[0]) return null;
        const perms = Array.isArray(current.rows[0].permissions) ? current.rows[0].permissions : [];
        const set = new Set(perms);
        if (enabled) set.add(scope); else set.delete(scope);
        const next = Array.from(set);
        const result = await pool.query(
            'UPDATE api_keys SET permissions = $1::jsonb WHERE id = $2::uuid RETURNING id, permissions',
            [JSON.stringify(next), id],
        );
        return result.rows[0] || null;
    }

    /** Persiste el plan contratado en la metadata de la clave. */
    static async setPlan(id, planId) {
        const current = await pool.query('SELECT metadata FROM api_keys WHERE id = $1::uuid', [id]);
        if (!current.rows[0]) return null;
        const meta = { ...(current.rows[0].metadata || {}), plan: planId, planUpdatedAt: new Date().toISOString() };
        const result = await pool.query(
            'UPDATE api_keys SET metadata = $1::jsonb WHERE id = $2::uuid RETURNING id, metadata',
            [JSON.stringify(meta), id],
        );
        return result.rows[0] || null;
    }

    /**
     * Registra un plan como PENDIENTE de pago. El plan no se activa hasta que
     * confirmPendingPlan verifique la transferencia BEZ on-chain.
     * @param {object} pending  { planId, amountEUR, expectedBez, quotedAt }
     */
    static async setPendingPlan(id, pending) {
        const current = await pool.query('SELECT metadata FROM api_keys WHERE id = $1::uuid', [id]);
        if (!current.rows[0]) return null;
        const meta = { ...(current.rows[0].metadata || {}), pendingPlan: pending };
        const result = await pool.query(
            'UPDATE api_keys SET metadata = $1::jsonb WHERE id = $2::uuid RETURNING id, metadata',
            [JSON.stringify(meta), id],
        );
        return result.rows[0] || null;
    }

    /** Lee el plan pendiente (o null). */
    static async getPendingPlan(id) {
        const current = await pool.query('SELECT metadata FROM api_keys WHERE id = $1::uuid', [id]);
        return current.rows[0]?.metadata?.pendingPlan || null;
    }

    /**
     * Activa el plan pendiente tras verificar el pago: fija metadata.plan,
     * limpia pendingPlan y guarda el tx de pago para auditoría/anti-reuso.
     */
    static async confirmPendingPlan(id, { txHash, chainId, amountBez }) {
        const current = await pool.query('SELECT metadata FROM api_keys WHERE id = $1::uuid', [id]);
        if (!current.rows[0]) return null;
        const meta = { ...(current.rows[0].metadata || {}) };
        const pending = meta.pendingPlan;
        if (!pending) return null;
        delete meta.pendingPlan;
        meta.plan = pending.planId;
        meta.planUpdatedAt = new Date().toISOString();
        meta.planPayment = { txHash, chainId, amountBez, amountEUR: pending.amountEUR, verifiedAt: meta.planUpdatedAt };
        const result = await pool.query(
            'UPDATE api_keys SET metadata = $1::jsonb WHERE id = $2::uuid RETURNING id, metadata',
            [JSON.stringify(meta), id],
        );
        return result.rows[0] || null;
    }

    /** True si algún tenant ya usó este txHash para activar un plan (anti-reuso global). */
    static async isPlanTxUsed(txHash) {
        const result = await pool.query(
            "SELECT 1 FROM api_keys WHERE metadata->'planPayment'->>'txHash' = $1 LIMIT 1",
            [txHash],
        );
        return result.rows.length > 0;
    }

    static generateKey(userId, sector, environment = 'development') {
        const prefix = environment === 'production' ? 'bzh_live' : 'bzh_test';
        const randomPart = crypto.randomBytes(24).toString('hex');
        return `${prefix}_${sector}_${randomPart}`;
    }

    static hashKey(key) {
        return crypto.createHash('sha256').update(key).digest('hex');
    }

    /**
     * Secreto HMAC con el que el cliente firma cada petición (middleware
     * apiSecurity.verifySignature). Se entrega UNA vez al emitir la clave:
     * así una API key filtrada no basta por sí sola para operar.
     */
    static generateSigningSecret() {
        return `whsec_${crypto.randomBytes(32).toString('base64url')}`;
    }

    static verifyKey(keyHash, key) {
        const hash = crypto.createHash('sha256').update(key).digest('hex');
        return keyHash === hash;
    }
}

module.exports = ApiKeyPG;
