const express = require('express');
const router = express.Router();
const BridgeOrder = require('../../models/pg/BridgeOrder');
const AuditLog = require('../../models/pg/AuditLog');
const User = require('../../models/pg/User');
const logger = require('../../utils/logger');

/**
 * GET /api/developer/revenue/stats
 * Obtiene las estadísticas de ingresos para el desarrollador autenticado
 */
router.get('/stats', async (req, res) => {
    try {
        // La autenticación la hace el router de /api/developer (JWT firmado) antes de llegar aquí; si falta, se corta aquí también.
        if (!req.user?._id) return res.status(401).json({ success: false, message: 'Authentication required' });
        const userId = req.user._id; // Obtenido del token JWT
        const user = await User.findById(userId);

        if (!user) {
            return res.status(404).json({ success: false, message: 'User not found' });
        }

        // 1-2. Ingresos del PROPIO usuario: pedidos pagados creados con sus claves del Bridge. Antes el filtro por vendedor estaba comentado
        // («ejemplo») y cualquier usuario con sesión veía los ingresos, el número de ventas y las últimas transacciones de TODA la plataforma.
        const ingresos = await BridgeOrder.revenueForUser(userId, { days: 7, recent: 5 });
        const { totalRevenue, totalSalesCount, platformBreakdown: platformStats } = ingresos;

        // 3. Obtener historial de reputación (recompensas on-chain)
        // Buscamos en el AuditLog acciones de 'mintReputation' para este usuario
        const reputationLogs = await AuditLog.listByUserAndAction(userId, 'mintReputation', 10);

        // 4-5. Desglose por plataforma y datos del gráfico (últimos 7 días): ya calculados arriba, sólo de este usuario
        const chartData = ingresos.daily.map(d => ({ _id: d.date, amount: d.amount }));

        res.json({
            success: true,
            stats: {
                totalRevenue,
                totalSalesCount,
                currency: 'EUR',
                reputationPoints: user.reputation || 0,
                platformBreakdown: platformStats
            },
            recentTransactions: ingresos.recent.map(s => ({
                id: s.beZhasOrderId,
                platform: s.platform,
                amount: s.totalAmount,
                status: s.status,
                date: s.createdAt
            })),
            reputationHistory: reputationLogs.map(l => ({
                date: l.created_at,
                amount: 10, // Default reward per sale
                txHash: l.metadata?.txHash || 'Pending...'
            })),
            chartData: chartData.map(d => ({ date: d._id, amount: d.amount }))
        });

    } catch (error) {
        logger.error({ error }, 'Error fetching revenue stats');
        res.status(500).json({ success: false, error: 'Internal error' });
    }
});

module.exports = router;
