const pool = require('../../db/pool');
const vault = require('../../services/treasuryVault');

/**
 * Clientes del bridge de OpenClaw (migración 029; antes `OpenClawClient.model.js` en Mongo).
 *
 * Las credenciales por plataforma ({ apiKey, webhookSecret, ... }) se guardan CIFRADAS (AES-256-GCM, services/treasuryVault.js) y sólo
 * se descifran al leer `client.credentials`, que se expone como `Map` igual que hacía Mongoose. Sin TREASURY_VAULT_KEY no se puede
 * provisionar, rotar ni leer credenciales: falla cerrado (code VAULT_NOT_CONFIGURED), nunca guarda en claro.
 */

const PLANES = ['starter', 'pro', 'enterprise', 'vip'];
const ESTADOS = ['active', 'revoked', 'expired', 'pending'];
const WALLET = /^0x[0-9a-f]{40}$/;

function error(code, message) {
    return Object.assign(new Error(message), { code });
}

function wallet(valor) {
    const w = String(valor || '').trim().toLowerCase();
    if (!WALLET.test(w)) throw error('VALIDATION', 'walletAddress no es una dirección válida');
    return w;
}

const aMapa = (objeto) => new Map(Object.entries(objeto || {}));
const aObjeto = (mapa) => (mapa instanceof Map ? Object.fromEntries(mapa) : { ...(mapa || {}) });

function hydrate(row) {
    if (!row) return null;
    let credenciales; // descifrado perezoso: listados y estadísticas no necesitan la clave del vault
    const client = {
        id: row.id,
        _id: row.id,
        walletAddress: row.wallet_address,
        clientId: row.client_id,
        plan: row.plan,
        platforms: row.platforms || [],
        txHash: row.tx_hash,
        status: row.status,
        webhookUrl: row.webhook_url,
        usage: { requestsToday: row.requests_today, webhooksToday: row.webhooks_today, lastUsed: row.last_used },
        provisionedAt: row.provisioned_at,
        expiresAt: row.expires_at,
        revokedAt: row.revoked_at,
        revokeReason: row.revoke_reason,
        createdAt: row.created_at,
        updatedAt: row.updated_at
    };
    Object.defineProperty(client, 'credentials', {
        enumerable: false, // que un `JSON.stringify(client)` o un log no vuelque las credenciales
        get() {
            if (credenciales === undefined) credenciales = aMapa(vault.descifrar(row.credentials_enc));
            return credenciales;
        }
    });
    return client;
}

class OpenClawClientPG {
    static get PLANES() { return PLANES; }
    static get ESTADOS() { return ESTADOS; }

    /** Alta o renovación del cliente de una wallet (una fila por wallet): deja el cliente activo, sin revocación y con el uso a cero. */
    static async provision({ walletAddress, clientId, plan = 'starter', platforms = [], credentials, txHash = null, expiresAt = null }) {
        if (!PLANES.includes(plan)) throw error('VALIDATION', `plan debe ser uno de: ${PLANES.join(', ')}`);
        if (!clientId) throw error('VALIDATION', 'clientId es obligatorio');
        if (!Array.isArray(platforms) || platforms.some((p) => typeof p !== 'string')) throw error('VALIDATION', 'platforms debe ser una lista de textos');
        const { rows } = await pool.query(
            `INSERT INTO openclaw_clients (wallet_address, client_id, plan, platforms, credentials_enc, tx_hash, status, expires_at)
             VALUES ($1, $2, $3, $4, $5, $6, 'active', $7)
             ON CONFLICT (wallet_address) DO UPDATE SET
                client_id = EXCLUDED.client_id, plan = EXCLUDED.plan, platforms = EXCLUDED.platforms,
                credentials_enc = EXCLUDED.credentials_enc, tx_hash = EXCLUDED.tx_hash, status = 'active',
                expires_at = EXCLUDED.expires_at, provisioned_at = CURRENT_TIMESTAMP,
                revoked_at = NULL, revoke_reason = NULL,
                requests_today = 0, webhooks_today = 0, last_used = NULL, updated_at = CURRENT_TIMESTAMP
             RETURNING *`,
            [wallet(walletAddress), clientId, plan, platforms, vault.cifrar(aObjeto(credentials)), txHash, expiresAt ? new Date(expiresAt) : null]
        );
        return hydrate(rows[0]);
    }

    static async findByWallet(walletAddress) {
        let w;
        try { w = wallet(walletAddress); } catch { return null; } // 'anonymous' y similares no existen, no es un error
        const { rows } = await pool.query('SELECT * FROM openclaw_clients WHERE wallet_address = $1', [w]);
        return hydrate(rows[0]);
    }

    static async findActiveByWallet(walletAddress) {
        const client = await OpenClawClientPG.findByWallet(walletAddress);
        return client && client.status === 'active' ? client : null;
    }

    /** Revoca de forma atómica. Devuelve null si no existe. Revocar uno ya revocado conserva la fecha y el motivo originales. */
    static async revoke(walletAddress, reason = 'manual_revoke') {
        let w;
        try { w = wallet(walletAddress); } catch { return null; }
        const { rows } = await pool.query(
            `UPDATE openclaw_clients
                SET status = 'revoked',
                    revoked_at = COALESCE(CASE WHEN status = 'revoked' THEN revoked_at END, CURRENT_TIMESTAMP),
                    revoke_reason = CASE WHEN status = 'revoked' THEN revoke_reason ELSE $2 END,
                    updated_at = CURRENT_TIMESTAMP
              WHERE wallet_address = $1 RETURNING *`,
            [w, reason]
        );
        return hydrate(rows[0]);
    }

    /**
     * Rota las credenciales de un cliente ACTIVO. `transformar(Map)` recibe las actuales y devuelve las nuevas; se ejecuta con la fila
     * bloqueada, así dos rotaciones simultáneas se serializan en vez de pisarse.
     */
    static async rotateCredentials(walletAddress, transformar) {
        let w;
        try { w = wallet(walletAddress); } catch { return null; }
        const cn = await pool.getClient();
        try {
            await cn.query('BEGIN');
            const { rows } = await cn.query("SELECT * FROM openclaw_clients WHERE wallet_address = $1 AND status = 'active' FOR UPDATE", [w]);
            if (!rows[0]) { await cn.query('ROLLBACK'); return null; }
            const actuales = aMapa(vault.descifrar(rows[0].credentials_enc));
            const nuevas = await transformar(actuales);
            const { rows: out } = await cn.query(
                'UPDATE openclaw_clients SET credentials_enc = $2, updated_at = CURRENT_TIMESTAMP WHERE id = $1 RETURNING *',
                [rows[0].id, vault.cifrar(aObjeto(nuevas))]
            );
            await cn.query('COMMIT');
            return hydrate(out[0]);
        } catch (err) {
            await cn.query('ROLLBACK').catch(() => {});
            throw err;
        } finally {
            cn.release();
        }
    }

    /** Clientes activos cuya fecha de expiración ya pasó. */
    static async listExpiredActive(ahora = new Date()) {
        const { rows } = await pool.query("SELECT * FROM openclaw_clients WHERE status = 'active' AND expires_at < $1", [ahora]);
        return rows.map(hydrate);
    }

    static async list() {
        const { rows } = await pool.query('SELECT * FROM openclaw_clients ORDER BY created_at DESC');
        return rows.map(hydrate);
    }

    /** Totales para el panel: total, por estado y activos por plan. */
    static async stats() {
        const { rows } = await pool.query('SELECT plan, status, COUNT(*)::int AS n FROM openclaw_clients GROUP BY plan, status');
        const porPlan = Object.fromEntries(PLANES.map((p) => [p, 0]));
        const total = { total: 0, active: 0, revoked: 0 };
        for (const r of rows) {
            total.total += r.n;
            if (r.status === 'active') { total.active += r.n; porPlan[r.plan] += r.n; }
            if (r.status === 'revoked') total.revoked += r.n;
        }
        return { totalClients: total.total, activeClients: total.active, revokedClients: total.revoked, planBreakdown: porPlan };
    }

    /** Cuenta una petición de forma atómica. */
    static async recordRequest(walletAddress) {
        let w;
        try { w = wallet(walletAddress); } catch { return; }
        await pool.query(
            'UPDATE openclaw_clients SET requests_today = requests_today + 1, last_used = CURRENT_TIMESTAMP WHERE wallet_address = $1',
            [w]
        );
    }

    static async deleteByWallet(walletAddress) {
        let w;
        try { w = wallet(walletAddress); } catch { return 0; }
        const r = await pool.query('DELETE FROM openclaw_clients WHERE wallet_address = $1', [w]);
        return r.rowCount;
    }
}

module.exports = OpenClawClientPG;
