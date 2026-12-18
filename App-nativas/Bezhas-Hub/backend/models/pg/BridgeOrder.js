const pool = require('../../db/pool');

/**
 * Pedidos del puente (tabla `bridge_orders`; plataforma abierta desde la migración 030).
 *
 * Las filas se devuelven con las columnas originales (snake_case) Y con los nombres que usaban los adaptadores con Mongoose
 * (`beZhasOrderId`, `totalAmount`, `paymentStatus`…), para no reescribirlos.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PLATAFORMA = /^[a-z0-9_-]{2,30}$/;

function hydrate(row) {
    if (!row) return row;
    return {
        ...row,
        _id: row.id,
        beZhasOrderId: row.bezhas_order_id,
        externalOrderId: row.external_order_id,
        totalAmount: Number(row.total_amount),
        shippingCost: Number(row.shipping_cost || 0),
        shippingAddress: row.shipping_address,
        paymentStatus: row.payment_status,
        escrowId: row.escrow_id,
        escrowStatus: row.escrow_status,
        trackingNumber: row.tracking_number,
        apiKeyId: row.api_key_id,
        paidAt: row.paid_at,
        createdAt: row.created_at,
        updatedAt: row.updated_at
    };
}

function plataforma(valor) {
    const p = String(valor || 'other').toLowerCase();
    if (!PLATAFORMA.test(p)) throw Object.assign(new Error('platform no es válida'), { code: 'VALIDATION' });
    return p;
}

const columnas = (data) => [
    data.beZhasOrderId,
    data.externalOrderId,
    plataforma(data.platform),
    JSON.stringify(data.buyer || {}),
    JSON.stringify(data.seller || {}),
    JSON.stringify(data.items || []),
    JSON.stringify(data.shippingAddress || {}),
    data.totalAmount,
    data.shippingCost || 0,
    data.currency || 'EUR',
    data.status || 'pending',
    data.paymentStatus || 'pending',
    data.escrowId || null,
    data.escrowStatus || 'pending',
    data.trackingNumber || null,
    data.apiKey && UUID.test(String(data.apiKey)) ? data.apiKey : null, // un id que no es UUID (el de ejemplo del core) se guarda como NULL, no rompe el INSERT
    JSON.stringify(data.metadata || {}),
    data.paidAt || null
];

const INSERT = `
    INSERT INTO bridge_orders (
        bezhas_order_id, external_order_id, platform, buyer, seller,
        items, shipping_address, total_amount, shipping_cost, currency,
        status, payment_status, escrow_id, escrow_status, tracking_number,
        api_key_id, metadata, paid_at
    ) VALUES (
        $1, $2, $3, $4::jsonb, $5::jsonb, $6::jsonb, $7::jsonb, $8, $9, $10,
        $11, $12, $13, $14, $15, $16, $17::jsonb, $18
    )`;

class BridgeOrderPG {
    static hydrate(row) { return hydrate(row); }

    static async create(data) {
        const result = await pool.query(`${INSERT} RETURNING *;`, columnas(data));
        return hydrate(result.rows[0]);
    }

    /**
     * Crea el pedido si no existe ya para (plataforma, pedido externo). Los webhooks se reintentan: la segunda entrega no puede fallar
     * por la restricción única ni crear un duplicado. Devuelve `{ order, created }`.
     */
    static async createIfAbsent(data) {
        const valores = columnas(data);
        const nuevo = await pool.query(`${INSERT} ON CONFLICT (platform, external_order_id) DO NOTHING RETURNING *;`, valores);
        if (nuevo.rows[0]) return { order: hydrate(nuevo.rows[0]), created: true };
        const existente = await BridgeOrderPG.findByExternal(valores[2], data.externalOrderId);
        return { order: existente, created: false };
    }

    static async findByOrderId(bezhasOrderId) {
        const result = await pool.query('SELECT * FROM bridge_orders WHERE bezhas_order_id = $1', [bezhasOrderId]);
        return hydrate(result.rows[0]);
    }

    static async findByExternal(platform, externalOrderId) {
        const result = await pool.query(
            'SELECT * FROM bridge_orders WHERE platform = $1 AND external_order_id = $2',
            [plataforma(platform), String(externalOrderId)]
        );
        return hydrate(result.rows[0]);
    }

    /**
     * Actualiza un pedido por (plataforma, pedido externo) de forma atómica. Sólo toca lo que venga: `status`, `paymentStatus`,
     * `trackingNumber`, y `metadata` (se FUSIONA con la existente, no la reemplaza). Devuelve el pedido actualizado o undefined.
     */
    static async updateByExternal(platform, externalOrderId, { status, paymentStatus, trackingNumber, metadata } = {}) {
        const result = await pool.query(
            `UPDATE bridge_orders SET
                status = COALESCE($3::order_status, status),
                payment_status = COALESCE($4::text::payment_order_status, payment_status),
                paid_at = CASE WHEN $4::text = 'paid' AND paid_at IS NULL THEN CURRENT_TIMESTAMP ELSE paid_at END,
                tracking_number = COALESCE($5, tracking_number),
                metadata = metadata || $6::jsonb,
                updated_at = CURRENT_TIMESTAMP
              WHERE platform = $1 AND external_order_id = $2
              RETURNING *`,
            [plataforma(platform), String(externalOrderId), status || null, paymentStatus || null, trackingNumber || null, JSON.stringify(metadata || {})]
        );
        return hydrate(result.rows[0]);
    }

    /**
     * Marca un pedido como pagado sólo si todavía no lo estaba. `transitioned` es true únicamente en la primera vez: es lo que decide si hay
     * que emitir el evento de pago (una confirmación repetida no debe pagar dos veces). Si el pedido no existe, `order` es undefined.
     */
    static async markPaidByExternal(platform, externalOrderId, status = 'confirmed') {
        const p = plataforma(platform);
        const res = await pool.query(
            `UPDATE bridge_orders
                SET payment_status = 'paid', paid_at = COALESCE(paid_at, CURRENT_TIMESTAMP), status = $3::text::order_status, updated_at = CURRENT_TIMESTAMP
              WHERE platform = $1 AND external_order_id = $2 AND payment_status <> 'paid'
              RETURNING *`,
            [p, String(externalOrderId), status]
        );
        if (res.rows[0]) return { order: hydrate(res.rows[0]), transitioned: true };
        return { order: await BridgeOrderPG.findByExternal(p, externalOrderId), transitioned: false };
    }

    static async updateStatus(id, newStatus) {
        const query = `
            UPDATE bridge_orders
            SET status = $2, updated_at = CURRENT_TIMESTAMP
            WHERE id = $1 RETURNING *
        `;
        const result = await pool.query(query, [id, newStatus]);
        return hydrate(result.rows[0]);
    }

    static async markPaid(id) {
        const query = `
            UPDATE bridge_orders
            SET payment_status = 'paid', paid_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP
            WHERE id = $1 RETURNING *
        `;
        const result = await pool.query(query, [id]);
        return hydrate(result.rows[0]);
    }

    /**
     * Ingresos de un usuario: los pedidos PAGADOS creados con SUS claves del Bridge (`bridge_api_keys.user_id`).
     * Los pedidos sin clave (adaptadores, detección dinámica) no son de ningún usuario: sólo los ve la plataforma.
     */
    static async revenueForUser(userId, { days = 7, recent = 5 } = {}) {
        if (!UUID.test(String(userId))) return { totalRevenue: 0, totalSalesCount: 0, platformBreakdown: {}, recent: [], daily: [] };
        const propios = 'o.api_key_id IN (SELECT id FROM bridge_api_keys WHERE user_id = $1)';
        const [totales, porPlataforma, ultimos, diario] = await Promise.all([
            pool.query(`SELECT COALESCE(SUM(o.total_amount), 0) AS total, COUNT(*)::int AS n FROM bridge_orders o WHERE o.payment_status = 'paid' AND ${propios}`, [userId]),
            pool.query(`SELECT o.platform, SUM(o.total_amount) AS total FROM bridge_orders o WHERE o.payment_status = 'paid' AND ${propios} GROUP BY o.platform`, [userId]),
            pool.query(`SELECT o.* FROM bridge_orders o WHERE o.payment_status = 'paid' AND ${propios} ORDER BY o.created_at DESC LIMIT $2`, [userId, recent]),
            pool.query(
                `SELECT to_char(date_trunc('day', o.created_at), 'YYYY-MM-DD') AS date, SUM(o.total_amount) AS amount
                   FROM bridge_orders o
                  WHERE o.payment_status = 'paid' AND o.created_at >= CURRENT_TIMESTAMP - make_interval(days => $2::int) AND ${propios}
                  GROUP BY 1 ORDER BY 1`,
                [userId, days]
            )
        ]);
        return {
            totalRevenue: Number(totales.rows[0].total),
            totalSalesCount: totales.rows[0].n,
            platformBreakdown: Object.fromEntries(porPlataforma.rows.map((r) => [r.platform, Number(r.total)])),
            recent: ultimos.rows.map(hydrate),
            daily: diario.rows.map((r) => ({ date: r.date, amount: Number(r.amount) }))
        };
    }
}

module.exports = BridgeOrderPG;
