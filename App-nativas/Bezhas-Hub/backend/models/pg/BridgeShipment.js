const pool = require('../../db/pool');

class BridgeShipmentPG {
    static async create(data) {
        const query = `
            INSERT INTO bridge_shipments (
                tracking_number, carrier, status, origin, destination, metadata
            ) VALUES (
                $1, $2, $3, $4::jsonb, $5::jsonb, $6::jsonb
            ) RETURNING *;
        `;
        const values = [
            data.trackingNumber,
            data.carrier,
            data.status || 'pending',
            JSON.stringify(data.origin || {}),
            JSON.stringify(data.destination || {}),
            JSON.stringify(data.metadata || {})
        ];
        const result = await pool.query(query, values);
        return result.rows[0];
    }

    /**
     * Alta o actualización de un envío por número de seguimiento, atómica. Cada evento se añade al histórico (`history`). Un envío
     * pertenece a la clave que lo creó: otra clave NO puede modificarlo (devuelve `{ conflicto: true }`), así un proveedor no puede
     * reescribir los envíos de otro.
     */
    static async upsertStatus({ trackingNumber, carrier, status, location, estimatedDelivery, events = [], apiKeyId }) {
        const historial = [{ status, at: new Date().toISOString(), location: location || null }, ...events];
        const { rows } = await pool.query(
            `INSERT INTO bridge_shipments (tracking_number, carrier, status, history, current_location, estimated_delivery, api_key_id)
             VALUES ($1, $2, $3, $4::jsonb, $5::jsonb, $6, $7)
             ON CONFLICT (tracking_number) DO UPDATE SET
                status = EXCLUDED.status,
                history = bridge_shipments.history || EXCLUDED.history,
                current_location = COALESCE(EXCLUDED.current_location, bridge_shipments.current_location),
                estimated_delivery = COALESCE(EXCLUDED.estimated_delivery, bridge_shipments.estimated_delivery),
                actual_delivery = CASE WHEN EXCLUDED.status = 'delivered' THEN CURRENT_TIMESTAMP ELSE bridge_shipments.actual_delivery END,
                api_key_id = COALESCE(bridge_shipments.api_key_id, EXCLUDED.api_key_id),
                updated_at = CURRENT_TIMESTAMP
             WHERE bridge_shipments.api_key_id IS NULL OR bridge_shipments.api_key_id = EXCLUDED.api_key_id
             RETURNING *`,
            [
                trackingNumber, carrier || null, status, JSON.stringify(historial),
                location ? JSON.stringify(location) : null,
                estimatedDelivery ? new Date(estimatedDelivery) : null, apiKeyId || null
            ]
        );
        if (rows[0]) return { envio: rows[0] };
        return { conflicto: true };
    }

    /** Fusiona `patch` en `metadata` (y opcionalmente cambia el estado) de un envío por número de seguimiento. */
    static async mergeMetadata(trackingNumber, patch, status = null) {
        const { rows } = await pool.query(
            `UPDATE bridge_shipments
                SET metadata = metadata || $2::jsonb, status = COALESCE($3, status), updated_at = CURRENT_TIMESTAMP
              WHERE tracking_number = $1 RETURNING *`,
            [trackingNumber, JSON.stringify(patch || {}), status]
        );
        return rows[0];
    }

    static async findByTrackingNumber(trackingNumber) {
        const result = await pool.query('SELECT * FROM bridge_shipments WHERE tracking_number = $1', [trackingNumber]);
        return result.rows[0];
    }

    static async addEvent(trackingNumber, event) {
        const query = `
            UPDATE bridge_shipments 
            SET 
                history = history || $1::jsonb,
                status = $2,
                updated_at = CURRENT_TIMESTAMP
            WHERE tracking_number = $3 RETURNING *;
        `;
        const result = await pool.query(query, [
            JSON.stringify([event]),
            event.status,
            trackingNumber
        ]);
        return result.rows[0];
    }
}

module.exports = BridgeShipmentPG;
