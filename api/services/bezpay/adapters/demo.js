'use strict';

/**
 * Proveedor DEMO de BEZ-Pay (Fase 6): un «Stripe Connect» de juguete para desarrollar
 * con la cuenta demo sin claves de Stripe ni red.
 *
 * - Cumple el mismo contrato que stripeConnect (ver adapters/index.js).
 * - Guarda su estado en bezpay_demo_psp_objects (migración 087): sobrevive a reinicios
 *   y lo comparten la API y el script de la cuenta demo.
 * - El «checkout» es una página de la propia API (routes/bezpay-demo.js) con dos
 *   botones, pagar o rechazar. No pide ni guarda datos de tarjeta.
 * - Sólo existe con BEZPAY_DEMO_ENABLED=true, nunca en Cloud Run (K_SERVICE) ni con
 *   BEZPAY_ALLOW_LIVE: ver isDemoEnabled().
 * - Todo es livemode=false y la comisión del PSP es simulada (1,5 % + 0,25).
 */

const crypto = require('crypto');
// Perezoso: adapters/index.js carga este módulo para isDemoEnabled() sin abrir el pool.
const db = { query: (...a) => require('../../../db/pool').query(...a) };
const { ProviderError } = require('../errors');

const PSP_FEE_BPS = 150;
const PSP_FEE_FIXED_MINOR = 25;

function isDemoEnabled(env = process.env) {
    return env.BEZPAY_DEMO_ENABLED === 'true' && !env.K_SERVICE && env.BEZPAY_ALLOW_LIVE !== 'true';
}

const apiPublicUrl = () => String(process.env.BEZPAY_DEMO_API_URL || process.env.API_PUBLIC_URL || 'http://localhost:3001').replace(/\/+$/, '');
const panelUrl = () => String(process.env.BEZPAY_PUBLIC_URL || 'http://localhost:3017').replace(/\/+$/, '');
const newRef = (prefix) => `${prefix}_${crypto.randomBytes(12).toString('hex')}`;

/** Comisión simulada del PSP sobre un cobro. */
const pspFee = (amountMinor) => Math.round((amountMinor * PSP_FEE_BPS) / 10_000) + PSP_FEE_FIXED_MINOR;

async function load(ref, kind, query = db.query) {
    const { rows } = await query('SELECT * FROM bezpay_demo_psp_objects WHERE ref = $1 AND kind = $2', [ref, kind]);
    return rows[0] || null;
}

async function insert({ ref, kind, accountRef = null, idempotencyKey = null, data, createdAt }, query = db.query) {
    const { rows } = await query(
        `INSERT INTO bezpay_demo_psp_objects (ref, kind, account_ref, idempotency_key, data, created_at)
         VALUES ($1, $2, $3, $4, $5, COALESCE($6, NOW()))
         ON CONFLICT (idempotency_key) DO NOTHING
         RETURNING *`,
        [ref, kind, accountRef, idempotencyKey, JSON.stringify(data), createdAt || null]
    );
    if (rows[0]) return rows[0];
    // Misma clave de idempotencia: el mismo objeto, como haría Stripe.
    const again = await query('SELECT * FROM bezpay_demo_psp_objects WHERE idempotency_key = $1', [idempotencyKey]);
    return again.rows[0];
}

async function patch(ref, fields, query = db.query) {
    const { rows } = await query(
        `UPDATE bezpay_demo_psp_objects SET data = data || $2::jsonb, updated_at = NOW() WHERE ref = $1 RETURNING *`,
        [ref, JSON.stringify(fields)]
    );
    return rows[0] || null;
}

const missing = () => new ProviderError('No existe en el proveedor demo', { definitive: true, code: 'resource_missing' });

function txnOut(row) {
    const d = row.data;
    return {
        providerRef: row.ref,
        sourceRef: d.sourceRef || null,
        category: d.category,
        providerPaymentRef: d.providerPaymentRef || null,
        amountMinor: d.amountMinor,
        feeMinor: d.feeMinor || 0,
        applicationFeeMinor: d.applicationFeeMinor || 0,
        netMinor: d.netMinor,
        currency: d.currency,
        occurredAt: new Date(row.created_at),
        payoutRef: d.payoutRef || null,
    };
}

function payoutOut(row) {
    const d = row.data;
    return {
        providerRef: row.ref,
        amountMinor: d.amountMinor,
        currency: d.currency,
        status: d.status,
        arrivalDate: d.arrivalDate ? new Date(d.arrivalDate) : null,
        createdAt: new Date(row.created_at),
        automatic: true,
        failureCode: d.failureCode || null,
    };
}

function page(rows, limit, map) {
    const data = rows.slice(0, limit).map(map);
    return { data, hasMore: rows.length > limit, nextCursor: data.length ? data[data.length - 1].providerRef : null };
}

function createDemoAdapter() {
    const adapter = {
        name: 'demo',

        getCapabilities() {
            return { idempotentCreate: true, cancel: true, refunds: true, partialRefunds: true, onboarding: true, methods: ['card'] };
        },

        // --- Cuentas ------------------------------------------------------------------
        async createAccount({ organizationId }) {
            const row = await insert({
                ref: newRef('demo_acct'), kind: 'account', idempotencyKey: `acct:${organizationId}`,
                data: { organizationId, country: 'ES', defaultCurrency: 'EUR' },
            });
            return { accountRef: row.ref, livemode: false };
        },
        async createOnboardingLink() {
            // Sin formulario de KYC: la cuenta demo nace habilitada.
            return { url: `${panelUrl()}/comercio/alta?vuelta=1`, expiresAt: null };
        },
        async getAccount({ accountRef }) {
            const row = await load(accountRef, 'account');
            if (!row) throw missing();
            return { chargesEnabled: true, payoutsEnabled: true, detailsSubmitted: true, livemode: false,
                country: row.data.country || 'ES', defaultCurrency: row.data.defaultCurrency || 'EUR' };
        },

        // --- Pagos --------------------------------------------------------------------
        async createPayment(input) {
            const row = await insert({
                ref: newRef('demo_cs'), kind: 'payment', accountRef: input.accountRef, idempotencyKey: `pay:${input.idempotencyKey}`,
                data: {
                    status: 'requires_action', paymentRef: newRef('demo_pi'),
                    amountMinor: input.amountMinor, currency: input.currency, applicationFeeMinor: input.applicationFeeMinor || 0,
                    description: input.description || null, returnUrl: input.returnUrl || null,
                    expiresAt: input.expiresAt ? new Date(input.expiresAt).toISOString() : null,
                },
            });
            return {
                providerRef: row.ref, providerPaymentRef: row.data.paymentRef, status: row.data.status,
                redirectUrl: `${apiPublicUrl()}/api/bezpay/demo/checkout/${row.ref}`,
                expiresAt: row.data.expiresAt,
            };
        },
        async getPayment({ providerRef }) {
            const row = await load(providerRef, 'payment');
            if (!row) throw missing();
            const d = row.data;
            let status = d.status;
            if (status === 'requires_action' && d.expiresAt && new Date(d.expiresAt) < new Date()) status = 'expired';
            return { providerRef, providerPaymentRef: d.paymentRef, status, method: 'card', failureCode: d.failureCode || null, livemode: false };
        },
        async cancelPayment({ providerRef }) {
            const row = await load(providerRef, 'payment');
            if (!row) throw missing();
            if (row.data.status !== 'requires_action') throw new ProviderError('No cancelable', { definitive: true, code: 'not_cancellable' });
            await patch(providerRef, { status: 'expired' });
            return { status: 'expired' };
        },

        // --- Devoluciones (se completan al instante) ----------------------------------
        async refundPayment({ providerPaymentRef, amountMinor, idempotencyKey, accountRef }) {
            const { rows } = await db.query(
                "SELECT * FROM bezpay_demo_psp_objects WHERE kind = 'payment' AND data->>'paymentRef' = $1", [providerPaymentRef]
            );
            const pay = rows[0];
            if (!pay || pay.data.status !== 'succeeded') throw new ProviderError('Pago no cobrado', { definitive: true, code: 'charge_not_succeeded' });
            const refunded = Number(pay.data.refundedMinor || 0);
            const existing = await db.query('SELECT * FROM bezpay_demo_psp_objects WHERE idempotency_key = $1', [`ref:${idempotencyKey}`]);
            if (!existing.rows.length && refunded + amountMinor > pay.data.amountMinor) {
                throw new ProviderError('Importe mayor que lo cobrado', { definitive: true, code: 'amount_too_large' });
            }
            const row = await insert({
                ref: newRef('demo_re'), kind: 'refund', accountRef: accountRef || pay.account_ref, idempotencyKey: `ref:${idempotencyKey}`,
                data: { status: 'succeeded', providerPaymentRef, amountMinor, currency: pay.data.currency },
            });
            if (!existing.rows.length) {
                await patch(pay.ref, { refundedMinor: refunded + amountMinor });
                await adapter.addTxn({
                    accountRef: pay.account_ref, category: 'refund', sourceRef: row.ref, providerPaymentRef,
                    amountMinor: -amountMinor, currency: pay.data.currency,
                });
            }
            return { providerRef: row.ref, status: row.data.status };
        },
        async getRefund({ providerRef }) {
            const row = await load(providerRef, 'refund');
            if (!row) throw missing();
            return { providerRef, status: row.data.status, failureCode: null };
        },

        // --- Conciliación -------------------------------------------------------------
        async listBalanceTransactions({ accountRef, createdGte, createdLt, payoutRef, startingAfter, limit = 100 }) {
            const params = [accountRef];
            let where = "kind = 'txn' AND account_ref = $1";
            if (payoutRef) { params.push(payoutRef); where += ` AND data->>'payoutRef' = $${params.length}`; } else {
                if (createdGte) { params.push(new Date(createdGte)); where += ` AND created_at >= $${params.length}`; }
                if (createdLt) { params.push(new Date(createdLt)); where += ` AND created_at < $${params.length}`; }
            }
            if (startingAfter) {
                params.push(startingAfter);
                where += ` AND (created_at, ref) > (SELECT created_at, ref FROM bezpay_demo_psp_objects WHERE ref = $${params.length})`;
            }
            params.push(limit + 1);
            const { rows } = await db.query(
                `SELECT * FROM bezpay_demo_psp_objects WHERE ${where} ORDER BY created_at, ref LIMIT $${params.length}`, params
            );
            return page(rows, limit, txnOut);
        },
        async listPayouts({ accountRef, createdGte, createdLt, startingAfter, limit = 100 }) {
            const params = [accountRef];
            let where = "kind = 'payout' AND account_ref = $1";
            if (createdGte) { params.push(new Date(createdGte)); where += ` AND created_at >= $${params.length}`; }
            if (createdLt) { params.push(new Date(createdLt)); where += ` AND created_at < $${params.length}`; }
            if (startingAfter) {
                params.push(startingAfter);
                where += ` AND (created_at, ref) > (SELECT created_at, ref FROM bezpay_demo_psp_objects WHERE ref = $${params.length})`;
            }
            params.push(limit + 1);
            const { rows } = await db.query(
                `SELECT * FROM bezpay_demo_psp_objects WHERE ${where} ORDER BY created_at, ref LIMIT $${params.length}`, params
            );
            return page(rows, limit, payoutOut);
        },
        async getPayout({ providerRef }) {
            const row = await load(providerRef, 'payout');
            if (!row) throw missing();
            return payoutOut(row);
        },

        async verifyWebhook() {
            // El proveedor demo no envía webhooks: el estado se lee con getPayment.
            throw new ProviderError('El proveedor demo no admite webhooks', { definitive: true, code: 'invalid_signature' });
        },

        // --- Sólo demo: lo que en Stripe haría el cliente o el propio PSP --------------

        /** El comprador paga (o se rechaza la tarjeta) en la página de checkout demo. */
        async completeCheckout(providerRef, outcome) {
            const row = await load(providerRef, 'payment');
            if (!row) throw missing();
            const d = row.data;
            if (d.status !== 'requires_action') return { status: d.status, returnUrl: d.returnUrl, changed: false };
            if (d.expiresAt && new Date(d.expiresAt) < new Date()) {
                await patch(providerRef, { status: 'expired' });
                return { status: 'expired', returnUrl: d.returnUrl, changed: true };
            }
            if (outcome === 'decline') {
                await patch(providerRef, { status: 'failed', failureCode: 'card_declined' });
                return { status: 'failed', returnUrl: d.returnUrl, changed: true };
            }
            await patch(providerRef, { status: 'succeeded' });
            const fee = pspFee(d.amountMinor);
            await adapter.addTxn({
                accountRef: row.account_ref, category: 'charge', sourceRef: d.paymentRef, providerPaymentRef: d.paymentRef,
                amountMinor: d.amountMinor, feeMinor: fee, applicationFeeMinor: d.applicationFeeMinor || 0, currency: d.currency,
            });
            return { status: 'succeeded', returnUrl: d.returnUrl, changed: true };
        },

        /** Añade un movimiento de saldo (cobro, devolución, comisión suelta…). */
        async addTxn({ accountRef, category, sourceRef = null, providerPaymentRef = null, amountMinor, feeMinor = 0,
            applicationFeeMinor = 0, netMinor, currency = 'EUR', createdAt }) {
            const net = netMinor !== undefined ? netMinor : amountMinor - feeMinor - applicationFeeMinor;
            const row = await insert({
                ref: newRef('demo_txn'), kind: 'txn', accountRef,
                data: { category, sourceRef, providerPaymentRef, amountMinor, feeMinor, applicationFeeMinor, netMinor: net, currency, payoutRef: null },
                createdAt,
            });
            return txnOut(row);
        },

        /**
         * Liquida al banco todo el saldo pendiente de la cuenta: agrupa los movimientos
         * sin liquidación en un payout. `amountDeltaMinor` descuadra el total a propósito
         * (para ver una excepción payout_total_mismatch en el panel).
         */
        async createPayout(accountRef, { status = 'paid', amountDeltaMinor = 0, createdAt } = {}) {
            const { rows } = await db.query(
                `SELECT * FROM bezpay_demo_psp_objects
                 WHERE kind = 'txn' AND account_ref = $1 AND data->>'payoutRef' IS NULL AND data->>'category' <> 'payout'
                 ORDER BY created_at, ref`,
                [accountRef]
            );
            if (!rows.length) return null;
            const currency = rows[0].data.currency;
            const total = rows.reduce((s, r) => s + Number(r.data.netMinor), 0);
            const ref = newRef('demo_po');
            const when = createdAt ? new Date(createdAt) : new Date(Date.now() - 1000);
            const row = await insert({
                ref, kind: 'payout', accountRef,
                data: { amountMinor: total + amountDeltaMinor, currency, status, arrivalDate: new Date(when.getTime() + 2 * 86_400_000).toISOString(),
                    failureCode: status === 'failed' ? 'account_closed' : null },
                createdAt: when,
            });
            await db.query(
                `UPDATE bezpay_demo_psp_objects SET data = data || jsonb_build_object('payoutRef', $2::text), updated_at = NOW()
                 WHERE ref = ANY($1::varchar[])`,
                [rows.map((r) => r.ref), ref]
            );
            return payoutOut(row);
        },

        async findPaymentByRef(providerRef) {
            const row = await load(providerRef, 'payment');
            return row ? { providerRef: row.ref, accountRef: row.account_ref, ...row.data } : null;
        },
    };
    return adapter;
}

module.exports = { createDemoAdapter, isDemoEnabled, pspFee, PSP_FEE_BPS, PSP_FEE_FIXED_MINOR };
