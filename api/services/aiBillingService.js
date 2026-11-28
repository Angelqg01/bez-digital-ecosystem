/**
 * aiBillingService.js — lectura del sistema de facturación de IA anterior al Gateway.
 *
 * SÓLO LECTURA. Las funciones que escribían dinero se han retirado (SEC-09b,
 * 2026-11-28): recordUsage (facturaba los tokens que declaraba el cliente),
 * purchaseSubscription (daba un nivel sin cobro) y payInvoice (marcaba una
 * factura como pagada con sólo LEER el saldo del Paymaster, sin transferencia
 * ni recibo). Sus rutas ya respondían 410 desde 71aef29c.
 *
 * No vuelvas a añadir aquí nada que escriba en ai_invoices, ai_payments,
 * ai_usage ni ai_subscriptions: el cobro va por Stripe Checkout + webhook
 * verificado y el consumo lo mide el servidor que llama al modelo.
 */
const { query } = require('../db/pool');
const { precioUsd } = require('../config/bez-price');
const { cacheGet, cacheSet } = require('../cache/redis');
const pricing = require('./aiPricingService');

// ─── Subscription helpers ────────────────────────────────────────────

async function getActiveSubscriptionTier(userId) {
    const cacheKey = `ai:sub:${userId}`;
    const cached = await cacheGet(cacheKey);
    if (cached) return cached;

    const { rows } = await query(
        `SELECT tier FROM ai_subscriptions
         WHERE user_id = $1 AND end_date > NOW()
         ORDER BY end_date DESC LIMIT 1`,
        [userId],
    );
    const tier = rows.length ? rows[0].tier : 'free';
    await cacheSet(cacheKey, tier, 3600);
    return tier;
}

// ─── Monthly spend ───────────────────────────────────────────────────

async function getMonthlySpend(userId) {
    const { rows } = await query(
        `SELECT COALESCE(SUM(total_cost),0) AS spent FROM ai_usage
         WHERE user_id = $1
           AND date_trunc('month', created_at) = date_trunc('month', NOW())`,
        [userId],
    );
    return parseFloat(rows[0].spent);
}

// ─── Invoices ────────────────────────────────────────────────────────

async function getUserInvoices(userId, status = 'pending') {
    const { rows } = await query(
        `SELECT i.*, u.provider, u.model
         FROM ai_invoices i JOIN ai_usage u ON i.usage_id = u.id
         WHERE i.user_id = $1 AND i.status = $2
         ORDER BY i.created_at DESC LIMIT 100`,
        [userId, status],
    );
    return rows;
}

// ─── Stats ───────────────────────────────────────────────────────────

async function getUserStats(userId) {
    const { rows } = await query(
        `SELECT
            count(*)::int                   AS total_requests,
            coalesce(sum(input_tokens),0)::bigint  AS total_input,
            coalesce(sum(output_tokens),0)::bigint AS total_output,
            coalesce(sum(api_cost),0)       AS total_api_cost,
            coalesce(sum(commission),0)     AS total_commission,
            coalesce(sum(discount),0)       AS total_discount,
            coalesce(sum(total_cost),0)     AS total_spent
         FROM ai_usage WHERE user_id = $1`,
        [userId],
    );
    return rows[0];
}

// ─── USD → BEZ conversion ───────────────────────────────────────────

async function usdToBez(usd) {
    // Precio de configuración, nunca token_price_cache: una fila desfasada cambiaba lo que se cobra.
    const price = precioUsd();
    return Math.ceil((usd / price) * 1e18).toString(); // wei-like representation
}

module.exports = {
    getActiveSubscriptionTier,
    getMonthlySpend,
    getUserInvoices,
    getUserStats,
    usdToBez,
};
