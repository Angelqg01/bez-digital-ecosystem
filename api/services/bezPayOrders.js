'use strict';

/**
 * services/bezPayOrders.js — órdenes de cobro de BEZ-Pay.
 *
 * Una orden es un intento de pago PENDIENTE: dice cuánto, por qué carril
 * (tarjeta, transferencia SEPA o BEZ on-chain) y a qué wallet van los BEZ, y
 * devuelve el enlace de checkout donde paga el cliente. Crearla no cobra ni
 * mueve nada: el dinero entra cuando el cliente paga y la liquidación
 * (`paymentSettlement`) lo casa.
 *
 * Vive aquí, y no dentro de la ruta, porque la usan dos superficies:
 * POST /api/gateway/v1/payments/buy y la herramienta MCP
 * `bezhas_checkout_prepare`. Con dos copias, una acabaría saltándose el
 * límite KYC o la idempotencia que tiene la otra.
 */

const crypto = require('crypto');
const { query } = require('../db/pool');
const { precioUsd } = require('../config/bez-price');
const { getStripePaymentLink } = require('../config/stripe-payment-links');
const { BANK_TRANSFER_DETAILS, buildBankTransferInstructions } = require('../config/bank-transfer-details');
const { TOKENOMICS_FEE, calculateFeeBreakdown } = require('../config/tokenomics');
const complianceGate = require('./complianceGate');
const { getEurUsdRate } = require('./fxService');
const { TREASURY: SETTLEMENT_TREASURY } = require('./bezSettlementWatcher');

const PLATFORM_FEE_BPS = TOKENOMICS_FEE.platformFeeBps;
const METODOS = Object.freeze(['card', 'crypto', 'qr', 'bank']);
const IDEMPOTENCIA_RE = /^[A-Za-z0-9_-]{8,80}$/;

class BezPayError extends Error {
    constructor(message, code, status = 400, detalles) {
        super(message);
        this.name = 'BezPayError';
        this.code = code;
        this.status = status;
        this.detalles = detalles;
    }
}

function siguienteAccion({ stripeLink, bankTransfer, onchain }) {
    if (stripeLink) return 'redirect_to_checkout';
    if (bankTransfer) return 'display_bank_transfer_instructions';
    if (onchain) return 'transfer_bez_to_treasury';
    return 'await_payment_confirmation';
}

/**
 * Cotiza en EUR una orden SEPA. La cuenta de cobro (ING) es en EUR, así que
 * el cliente transfiere un importe exacto en EUR; internamente la orden sigue
 * en USD (KYC, comisiones, precio del BEZ) al cambio de referencia del BCE,
 * que queda guardado en la orden para la conciliación y la AEAT.
 * Sin cambio disponible no se inventa uno: la orden no se crea.
 */
async function cotizarEur(amountEUR) {
    const neto = Number(amountEUR);
    const respaldo = parseFloat(process.env.EUR_USD_RATE);
    let fx;
    try {
        fx = await getEurUsdRate({ fallback: Number.isFinite(respaldo) ? respaldo : undefined });
    } catch (_) {
        throw new BezPayError('No hay tipo de cambio EUR/USD disponible; inténtalo más tarde.', 'FX_UNAVAILABLE', 503);
    }
    const fee = Number(((neto * PLATFORM_FEE_BPS) / 10000).toFixed(2));
    return {
        currency: 'EUR',
        netAmount: Number(neto.toFixed(2)),
        fee,
        grossAmount: Number((neto + fee).toFixed(2)),
        eurUsd: fx.rate,
        rateSource: fx.source,
        rateAsOf: fx.asOf,
        netAmountUSD: Number((neto * fx.rate).toFixed(2)),
    };
}

/** Campos EUR de la respuesta (vacío si la orden no es en EUR). */
function camposEur(fiat) {
    if (!fiat || fiat.currency !== 'EUR') return {};
    return { currency: 'EUR', amountEUR: fiat.grossAmount, netAmountEUR: fiat.netAmount, platformFeeEUR: fiat.fee, eurUsdRate: fiat.eurUsd };
}

/** Instrucciones SEPA; con orden en EUR llevan el importe exacto a transferir. */
function instruccionesBanco(reference, fiat) {
    const base = buildBankTransferInstructions(reference);
    return fiat?.currency === 'EUR' ? { ...base, amount: fiat.grossAmount } : base;
}

/**
 * Rehace la respuesta desde la fila guardada: un reintento con la misma
 * clave de idempotencia devuelve LA MISMA orden, nunca un duplicado.
 */
function respuestaRepeticion(row) {
    let meta = {};
    try { meta = JSON.parse(row.note) || {}; } catch (_) { /* note puede ser null */ }
    const stripeLink = meta.provider === 'stripe_payment_link'
        ? getStripePaymentLink(meta.stripeUseCase || 'token_purchase')
        : null;
    const bankTransfer = meta.provider === 'bank_transfer';
    return {
        success: true,
        idempotent: true,
        paymentId: row.id,
        status: row.status,
        provider: meta.provider || row.payment_method,
        checkoutUrl: stripeLink?.url,
        bankTransfer: bankTransfer ? instruccionesBanco(`BEZ-${row.id}`, meta.fiat) : undefined,
        walletAddress: row.wallet_address,
        amountUSD: parseFloat(row.amount_usd),
        platformFeeUSD: parseFloat(row.platform_fee_usd),
        ...camposEur(meta.fiat),
        platformFeeBps: PLATFORM_FEE_BPS,
        stripeUseCase: stripeLink?.id,
        stripeLabel: stripeLink?.label,
        nextAction: stripeLink
            ? 'redirect_to_checkout'
            : bankTransfer
                ? 'display_bank_transfer_instructions'
                : 'await_payment_confirmation',
    };
}

async function buscarPorIdempotencia(idempotencyKey) {
    const { rows } = await query(
        `SELECT id, status, wallet_address, amount_usd, platform_fee_usd, payment_method, note, created_at
         FROM payment_transactions WHERE idempotency_key = $1 AND type = 'buy'`,
        [idempotencyKey]
    );
    return rows[0] || null;
}

/**
 * Crea la orden. Devuelve el cuerpo de respuesta de /payments/buy.
 *
 * @throws {BezPayError} KYC_REQUIRED (403), IDEMPOTENCY_KEY_REUSED (409),
 *         INVALID_IDEMPOTENCY_KEY o INVALID_METHOD (400).
 */
async function crearOrden({ appId = null, walletAddress, amountUSD, amountEUR = null, paymentMethod, stripeUseCase, email, idempotencyKey = null }) {
    if (!METODOS.includes(paymentMethod)) {
        throw new BezPayError(`Método de pago no admitido. Admitidos: ${METODOS.join(', ')}.`, 'INVALID_METHOD');
    }
    if (amountEUR != null && paymentMethod !== 'bank') {
        throw new BezPayError('amountEUR solo se admite con transferencia SEPA (paymentMethod: bank).', 'CURRENCY_NOT_SUPPORTED');
    }
    if (idempotencyKey && !IDEMPOTENCIA_RE.test(idempotencyKey)) {
        throw new BezPayError('Idempotency-Key must be 8-80 chars [A-Za-z0-9_-]', 'INVALID_IDEMPOTENCY_KEY');
    }

    if (idempotencyKey) {
        const existente = await buscarPorIdempotencia(idempotencyKey);
        if (existente) {
            if (existente.wallet_address?.toLowerCase() !== walletAddress.toLowerCase()) {
                throw new BezPayError('Idempotency-Key already used for a different wallet', 'IDEMPOTENCY_KEY_REUSED', 409);
            }
            return respuestaRepeticion(existente);
        }
    }

    // Orden SEPA en EUR: a partir de aquí todo se calcula con su contravalor en USD.
    const fiat = amountEUR != null ? await cotizarEur(amountEUR) : null;
    if (fiat) amountUSD = fiat.netAmountUSD;

    // Gate KYC/MiCA: el volumen acumulado 12m de la wallet limita la compra.
    const kyc = await complianceGate.checkBuyAllowed(walletAddress, parseFloat(amountUSD));
    if (!kyc.allowed) {
        throw new BezPayError(
            `Cumulative purchase limit reached for KYC level ${kyc.level} (${kyc.limitUSD} USD / 12 months)`,
            'KYC_REQUIRED', 403,
            { kycLevel: kyc.level, requiredLevel: kyc.requiredLevel, limitUSD: kyc.limitUSD, usedUSD: kyc.usedUSD },
        );
    }

    const feeBreakdown = calculateFeeBreakdown(amountUSD);
    const platformFeeUSD = feeBreakdown.platformFeeUSD;
    const grossAmountUSD = feeBreakdown.grossAmountUSD;

    const stripeLink = paymentMethod === 'card'
        ? getStripePaymentLink(stripeUseCase || 'token_purchase')
        : null;
    const bankTransfer = paymentMethod === 'bank';
    const onchain = paymentMethod === 'crypto' || paymentMethod === 'qr';

    // Carril on-chain: se cotiza el BEZ esperado para que el cliente sepa qué
    // transferir y el vigilante de liquidación lo case después.
    let onchainInstructions = null;
    if (onchain) {
        // Mismo precio que usará la liquidación: el de configuración.
        const priceUSD = precioUsd();
        onchainInstructions = {
            provider: 'onchain',
            token: 'BEZ',
            treasury: SETTLEMENT_TREASURY,
            priceUSD,
            expectedBez: priceUSD > 0 ? Math.round((parseFloat(amountUSD) / priceUSD) * 1e6) / 1e6 : null,
            sendFrom: walletAddress,
            note: 'Transfer the BEZ from your order wallet — the watcher matches sender + amount.',
        };
    }

    const comunes = { platformFeeBps: PLATFORM_FEE_BPS, platformFeeUSD, grossAmountUSD, tokenomics: feeBreakdown.allocations };
    let note = null;
    if (stripeLink) {
        note = JSON.stringify({
            provider: 'stripe_payment_link', stripeUseCase: stripeLink.id, stripeLabel: stripeLink.label,
            email: email || null, ...comunes,
        });
    } else if (bankTransfer) {
        note = JSON.stringify({
            provider: 'bank_transfer', paymentRail: BANK_TRANSFER_DETAILS.paymentRail,
            beneficiaryAlias: BANK_TRANSFER_DETAILS.beneficiaryAlias, iban: BANK_TRANSFER_DETAILS.iban,
            bic: BANK_TRANSFER_DETAILS.bic, ...comunes, ...(fiat ? { fiat } : {}),
        });
    } else if (onchain) {
        note = JSON.stringify({ ...onchainInstructions, ...comunes });
    }

    // TTL del intent: on-chain corto (el vigilante deja de casar órdenes
    // rancias contra transferencias nuevas); tarjeta/banco más holgado.
    const ttlHours = onchain
        ? parseInt(process.env.ONCHAIN_ORDER_TTL_HOURS || '24', 10)
        : parseInt(process.env.FIAT_ORDER_TTL_HOURS || '168', 10);

    // Token portador del checkout alojado: quien tenga la URL ve el estado de
    // ESTA orden (y sólo esta) sin api-key.
    const checkoutToken = crypto.randomBytes(16).toString('hex');

    const result = await query(
        `INSERT INTO payment_transactions (wallet_address, primary_wallet_address, amount_usd,
                                           platform_fee_usd, payment_method, type, status, note, idempotency_key, app_id, expires_at, checkout_token)
         VALUES ($1, $1, $2, $3, $4, 'buy', 'pending', $5, $6, $7, NOW() + ($8 || ' hours')::interval, $9)
         ON CONFLICT (idempotency_key) WHERE idempotency_key IS NOT NULL DO NOTHING
         RETURNING id, status, created_at, expires_at, checkout_token`,
        [walletAddress, grossAmountUSD, platformFeeUSD, paymentMethod, note, idempotencyKey, appId, String(ttlHours), checkoutToken]
    );

    // Carrera perdida: otra petición con la misma clave insertó primero → repetición.
    if (result.rows.length === 0 && idempotencyKey) {
        const ganadora = await buscarPorIdempotencia(idempotencyKey);
        if (ganadora) return respuestaRepeticion(ganadora);
        throw new BezPayError('Payment processing failed', 'RACE_LOST', 500);
    }

    const fila = result.rows[0];
    return {
        success: true,
        paymentId: fila.id,
        status: 'pending',
        provider: stripeLink ? 'stripe_payment_link' : bankTransfer ? 'bank_transfer' : paymentMethod,
        checkoutUrl: stripeLink?.url,
        bankTransfer: bankTransfer ? instruccionesBanco(`BEZ-${fila.id}`, fiat) : undefined,
        onchain: onchainInstructions || undefined,
        walletAddress,
        amountUSD: grossAmountUSD,
        netAmountUSD: parseFloat(amountUSD),
        platformFeeUSD,
        ...camposEur(fiat),
        platformFeeBps: PLATFORM_FEE_BPS,
        tokenomics: feeBreakdown.allocations,
        stripeUseCase: stripeLink?.id,
        stripeLabel: stripeLink?.label,
        expiresAt: fila.expires_at,
        hostedCheckoutUrl: `${process.env.PUBLIC_PAY_BASE_URL || ''}/c/${fila.checkout_token}`,
        nextAction: siguienteAccion({ stripeLink, bankTransfer, onchain }),
    };
}

/**
 * Una orden, sólo si la ve quien pregunta: la app que la creó, la wallet
 * dueña (sesión JWT) o una clave admin. Para cualquier otro es indistinguible
 * de una que no existe.
 */
/**
 * Direcciones de una persona en minúsculas: las de su perfil y sus smart wallets. Sólo lee: no crea wallets.
 * Hace falta porque las compras con sesión van a la Safe de la persona (resolvePrimaryWallet), que no
 * figura en el JWT: sin esto no veía sus propios pedidos.
 */
async function walletsDeUsuario(userId) {
    if (userId === undefined || userId === null || userId === '') return [];
    const { rows } = await query(
        `SELECT wallet_address, primary_wallet_address, primary_smart_wallet_address FROM users WHERE id = $1 LIMIT 1`,
        [userId]
    ).catch(() => ({ rows: [] }));
    const smart = await query(
        `SELECT wallet_address FROM smart_wallets WHERE user_id = $1`,
        [userId]
    ).catch(() => ({ rows: [] }));
    const todas = [
        ...(rows[0] ? [rows[0].wallet_address, rows[0].primary_wallet_address, rows[0].primary_smart_wallet_address] : []),
        ...smart.rows.map((r) => r.wallet_address),
    ];
    return [...new Set(todas.filter(Boolean).map((w) => String(w).toLowerCase()))];
}

/**
 * La wallet a la que irían los BEZ de una compra con sesión, sin crearla: el mismo orden que
 * walletService.ensureFiatSafeWalletForUser (smart wallet, principal, de acceso). null si aún no tiene.
 */
async function walletDeCompra(userId) {
    if (userId === undefined || userId === null || userId === '') return null;
    const { rows } = await query(
        `SELECT u.primary_smart_wallet_address, u.primary_wallet_address, u.wallet_address,
                (SELECT sw.wallet_address FROM smart_wallets sw WHERE sw.user_id = u.id AND sw.purpose = 'primary'
                  ORDER BY sw.created_at ASC LIMIT 1) AS smart
         FROM users u WHERE u.id = $1 LIMIT 1`,
        [userId]
    ).catch(() => ({ rows: [] }));
    const u = rows[0];
    if (!u) return null;
    return u.primary_smart_wallet_address || u.smart || u.primary_wallet_address || u.wallet_address || null;
}

const ESTADOS_ORDEN = Object.freeze(['pending', 'completed', 'failed', 'expired', 'refunded']);

/** Vista pública de una fila de payment_transactions (type = 'buy'). */
function ordenPublica(order, { conCheckout = false } = {}) {
    let meta = {};
    try { meta = order.note ? JSON.parse(order.note) : {}; } catch { meta = {}; }
    return {
        paymentId: order.id,
        status: order.status,
        walletAddress: order.wallet_address,
        amountUSD: parseFloat(order.amount_usd || '0'),
        amountBEZ: order.amount_bez,
        platformFeeUSD: parseFloat(order.platform_fee_usd || '0'),
        ...camposEur(meta.fiat),
        paymentMethod: order.payment_method,
        provider: meta.provider || order.payment_method,
        txHash: order.tx_hash,
        settlement: meta.settlement || null,
        onchain: meta.provider === 'onchain'
            ? { treasury: meta.treasury, expectedBez: meta.expectedBez, token: meta.token }
            : undefined,
        // La página /c/<token> sólo mientras se puede pagar, y sólo para quien es dueño del pedido.
        checkoutPath: conCheckout && order.status === 'pending' && order.checkout_token ? `/c/${order.checkout_token}` : undefined,
        expiresAt: order.expires_at,
        createdAt: order.created_at,
        updatedAt: order.updated_at,
    };
}

async function obtenerOrden({ id, appId = null, esAdmin = false, walletUsuario = null, userId = null }) {
    const { rows } = await query(
        `SELECT id, wallet_address, amount_usd, amount_bez, platform_fee_usd, payment_method,
                type, status, note, tx_hash, app_id, expires_at, created_at, updated_at, checkout_token
         FROM payment_transactions WHERE id = $1 AND type = 'buy' LIMIT 1`,
        [parseInt(id, 10)]
    );
    if (rows.length === 0) return null;
    const order = rows[0];
    const esSuyaComoApp = appId && order.app_id === appId;
    const wallet = walletUsuario?.toLowerCase();
    let esSuyaComoWallet = Boolean(wallet && order.wallet_address?.toLowerCase() === wallet);
    // La compra con sesión va a la Safe de la persona, que no está en el JWT: se mira en la base.
    if (!esAdmin && !esSuyaComoApp && !esSuyaComoWallet && userId) {
        esSuyaComoWallet = (await walletsDeUsuario(userId)).includes(order.wallet_address?.toLowerCase());
    }
    if (!esAdmin && !esSuyaComoApp && !esSuyaComoWallet) return null;
    return ordenPublica(order, { conCheckout: esSuyaComoWallet });
}

/** Pedidos de compra de BEZ de una persona (todas sus wallets), del más reciente al más antiguo. */
async function listarOrdenesDeUsuario({ userId, status = null, limit = 20, before = null }) {
    const wallets = await walletsDeUsuario(userId);
    if (wallets.length === 0) return { orders: [], nextBefore: null };
    const lim = Math.min(Math.max(parseInt(limit, 10) || 20, 1), 100);
    const params = [wallets, lim + 1];
    let where = `LOWER(wallet_address) = ANY($1) AND type = 'buy'`;
    if (status) { params.push(status); where += ` AND status = $${params.length}`; }
    if (before) { params.push(parseInt(before, 10)); where += ` AND id < $${params.length}`; }
    const { rows } = await query(
        `SELECT id, wallet_address, amount_usd, amount_bez, platform_fee_usd, payment_method,
                type, status, note, tx_hash, app_id, expires_at, created_at, updated_at, checkout_token
         FROM payment_transactions WHERE ${where}
         ORDER BY id DESC LIMIT $2`,
        params
    );
    const page = rows.slice(0, lim);
    return {
        orders: page.map((o) => ordenPublica(o, { conCheckout: true })),
        nextBefore: rows.length > lim ? page[page.length - 1].id : null,
    };
}

module.exports = {
    crearOrden, obtenerOrden, respuestaRepeticion, BezPayError, METODOS, PLATFORM_FEE_BPS,
    walletsDeUsuario, walletDeCompra, listarOrdenesDeUsuario, ordenPublica, ESTADOS_ORDEN,
};
