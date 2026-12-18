const pool = require('../../db/pool');

class BridgeSyncedItemPG {
    static async create(data) {
        const query = `
            INSERT INTO bridge_synced_items (
                bezhas_id, external_id, platform, title, description, price, stock, status, metadata
            ) VALUES (
                $1, $2, $3, $4, $5, $6::jsonb, $7, $8, $9::jsonb
            ) RETURNING *;
        `;
        const values = [
            data.beZhasId,
            data.externalId,
            data.platform,
            data.title,
            data.description,
            JSON.stringify(data.price || {}),
            data.stock || 0,
            data.status || 'active',
            JSON.stringify(data.metadata || {})
        ];
        const result = await pool.query(query, values);
        return result.rows[0];
    }

    /**
     * Alta o actualización atómica por `bezhas_id` (BEZ_<plataforma>_<externalId>): dos sincronizaciones simultáneas del mismo ítem no
     * chocan con la restricción única. Guarda además qué clave y qué usuario lo sincronizó (migración 029).
     */
    static async upsert(data) {
        const result = await pool.query(
            `INSERT INTO bridge_synced_items (
                bezhas_id, external_id, platform, title, description, price, stock, status, metadata, api_key_id, synced_by
             ) VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7, $8, $9::jsonb, $10, $11)
             ON CONFLICT (bezhas_id) DO UPDATE SET
                title = EXCLUDED.title, description = EXCLUDED.description, price = EXCLUDED.price,
                stock = EXCLUDED.stock, status = EXCLUDED.status, metadata = EXCLUDED.metadata,
                api_key_id = EXCLUDED.api_key_id, synced_by = EXCLUDED.synced_by,
                last_synced_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP
             RETURNING *`,
            [
                data.beZhasId, data.externalId, data.platform, data.title, data.description || null,
                JSON.stringify(data.price || {}), Number.isInteger(data.stock) && data.stock >= 0 ? data.stock : 0,
                data.status || 'active', JSON.stringify(data.metadata || {}),
                data.apiKeyId || null, data.syncedBy || null
            ]
        );
        return result.rows[0];
    }

    /** Fusiona `patch` en `metadata` (no la reemplaza) de un ítem por plataforma + id externo. Devuelve la fila o undefined. */
    static async mergeMetadata(platform, externalId, patch) {
        const result = await pool.query(
            `UPDATE bridge_synced_items
                SET metadata = metadata || $3::jsonb, updated_at = CURRENT_TIMESTAMP
              WHERE platform = $1 AND external_id = $2 RETURNING *`,
            [platform, String(externalId), JSON.stringify(patch || {})]
        );
        return result.rows[0];
    }

    static async findByBezhasId(bezhasId) {
        const result = await pool.query('SELECT * FROM bridge_synced_items WHERE bezhas_id = $1', [bezhasId]);
        return result.rows[0];
    }

    static async updateByBezhasId(bezhasId, updates) {
        const setClauses = [];
        const values = [];
        let paramIdx = 1;

        for (const [key, value] of Object.entries(updates)) {
            let dbKey = key.replace(/[A-Z]/g, letter => `_${letter.toLowerCase()}`);
            if (typeof value === 'object') {
                setClauses.push(`${dbKey} = $${paramIdx}::jsonb`);
                values.push(JSON.stringify(value));
            } else {
                setClauses.push(`${dbKey} = $${paramIdx}`);
                values.push(value);
            }
            paramIdx++;
        }

        if (setClauses.length === 0) return null;
        
        setClauses.push(`updated_at = CURRENT_TIMESTAMP`);
        setClauses.push(`last_synced_at = CURRENT_TIMESTAMP`);

        const query = `
            UPDATE bridge_synced_items 
            SET ${setClauses.join(', ')} 
            WHERE bezhas_id = $${paramIdx} RETURNING *;
        `;
        values.push(bezhasId);
        
        const result = await pool.query(query, values);
        return result.rows[0];
    }
}

module.exports = BridgeSyncedItemPG;
