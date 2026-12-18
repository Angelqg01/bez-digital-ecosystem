'use strict';

/**
 * Adaptador de BEZ-Pay para Stripe Connect (decisión D1, 2026-12-04).
 *
 * Modelo: cargos directos (direct charges) sobre la cuenta conectada del comercio.
 * El comercio es el merchant of record, Stripe le liquida a él y BeZhas sólo cobra,
 * si se configura, una application_fee. El dinero del comercio no entra nunca en el
 * saldo de la cuenta de BeZhas.
 *
 * El checkout es Stripe Checkout alojado: los datos de tarjeta no pasan por BeZhas.
 * No se fijan payment_method_types: Stripe muestra los métodos que la cuenta
 * conectada tenga activos (tarjeta, Apple/Google Pay, SEPA, Bizum…).
 *
 * Variables:
 *   STRIPE_SECRET_KEY                clave de la PLATAFORMA (la cuenta BeZhas)
 *   STRIPE_CONNECT_WEBHOOK_SECRET    whsec_ del endpoint de eventos de cuentas conectadas
 *   BEZPAY_ALLOW_LIVE=true           sin ella se rechaza cualquier clave o evento live:
 *                                    no hay pagos reales hasta el dictamen (D7)
 *   BEZPAY_CONNECT_ACCOUNT_TYPE      'standard' (por defecto) | 'express'  — decisión D2
 */

const { ProviderError } = require('../errors');

const PROVIDER = 'stripe_connect';
const SESSION_MIN_S = 30 * 60;
const SESSION_MAX_S = 24 * 60 * 60 - 60;

function liveAllowed() {
    return process.env.BEZPAY_ALLOW_LIVE === 'true';
}

/** Clasifica un error del SDK de Stripe: ¿rechazo seguro o resultado desconocido? */
function classifyStripeError(err) {
    const type = err && err.type;
    const status = err && err.statusCode;
    // Sin respuesta, o error del lado de Stripe: no sabemos si se creó el objeto.
    const unknown = type === 'StripeConnectionError' || type === 'StripeAPIError'
        || type === 'StripeRateLimitError' || (!type && !status) || (status && status >= 500);
    return new ProviderError(err && err.message ? err.message : 'Stripe error', {
        definitive: !unknown,
        code: (err && (err.code || err.decline_code)) || (type ? String(type).replace(/^Stripe/, '').toLowerCase() : 'provider_error'),
        status,
    });
}

/** Estado normalizado de una Checkout Session (con su PaymentIntent expandido si lo hay). */
function sessionStatus(session) {
    const pi = session && typeof session.payment_intent === 'object' ? session.payment_intent : null;
    if (session.status === 'expired') return 'expired';
    if (session.status === 'complete') {
        if (session.payment_status === 'paid' || session.payment_status === 'no_payment_required') {
            if (pi && pi.status === 'requires_capture') return 'authorized';
            return 'succeeded';
        }
        // Métodos asíncronos (SEPA, transferencia): completada pero aún sin cobrar.
        if (pi && (pi.status === 'requires_payment_method' || pi.status === 'canceled')) return 'failed';
        return 'processing';
    }
    // open
    if (pi && pi.status === 'processing') return 'processing';
    return 'requires_action';
}

/** Categoría de conciliación a partir del reporting_category de Stripe. */
function txnCategory(t) {
    switch (t.reporting_category) {
        case 'charge': return 'charge';
        case 'refund': case 'refund_failure': return 'refund';
        case 'dispute': return 'dispute';
        case 'dispute_reversal': return 'dispute_reversal';
        case 'payout': case 'payout_reversal': return 'payout';
        case 'fee': case 'platform_earning': return 'fee';
        default: return 'other';
    }
}

const refId = (v) => (v && typeof v === 'object' ? v.id : v) || null;

/** Movimiento de saldo de Stripe → movimiento normalizado de BEZ-Pay. */
function normalizeBalanceTransaction(t) {
    const src = t.source && typeof t.source === 'object' ? t.source : null;
    let paymentRef = null;
    if (src) {
        paymentRef = refId(src.payment_intent);
        // Disputa: la referencia está en el cargo disputado.
        if (!paymentRef && src.charge && typeof src.charge === 'object') paymentRef = refId(src.charge.payment_intent);
    }
    let fee = 0;
    let appFee = 0;
    for (const d of t.fee_details || []) {
        if (d.type === 'application_fee') appFee += Number(d.amount) || 0;
        else fee += Number(d.amount) || 0;
    }
    if (!t.fee_details && Number.isSafeInteger(t.fee)) fee = t.fee;
    return {
        providerRef: t.id,
        sourceRef: refId(t.source),
        category: txnCategory(t),
        providerPaymentRef: paymentRef,
        amountMinor: Number(t.amount),
        feeMinor: fee,
        applicationFeeMinor: appFee,
        netMinor: Number(t.net),
        currency: String(t.currency || '').toUpperCase(),
        occurredAt: new Date(Number(t.created) * 1000),
        payoutRef: refId(t.payout) || null,
    };
}

function normalizePayout(p) {
    return {
        providerRef: p.id,
        amountMinor: Number(p.amount),
        currency: String(p.currency || '').toUpperCase(),
        status: p.status,
        arrivalDate: p.arrival_date ? new Date(p.arrival_date * 1000) : null,
        createdAt: new Date(Number(p.created) * 1000),
        automatic: p.automatic !== false,
        failureCode: p.failure_code || null,
    };
}

const range = (gte, lt) => {
    const r = {};
    if (gte) r.gte = Math.floor(new Date(gte).getTime() / 1000);
    if (lt) r.lt = Math.floor(new Date(lt).getTime() / 1000);
    return Object.keys(r).length ? r : undefined;
};

const paymentIntentRef = (s) => (s.payment_intent && typeof s.payment_intent === 'object' ? s.payment_intent.id : s.payment_intent) || null;

function refundStatus(r) {
    switch (r.status) {
        case 'succeeded': return 'succeeded';
        case 'failed': return 'failed';
        case 'canceled': return 'cancelled';
        default: return 'pending';
    }
}

// Lista blanca de campos que se guardan del evento: nada de emails, nombres,
// direcciones, datos de tarjeta ni IBAN.
const SAFE_FIELDS = ['id', 'object', 'status', 'payment_status', 'payment_intent', 'amount', 'amount_total',
    'amount_refunded', 'currency', 'created', 'livemode', 'reason', 'charges_enabled', 'payouts_enabled',
    'details_submitted', 'client_reference_id'];

function redactObject(obj) {
    const out = {};
    if (!obj || typeof obj !== 'object') return out;
    for (const k of SAFE_FIELDS) {
        if (obj[k] === undefined) continue;
        const v = obj[k];
        out[k] = v && typeof v === 'object' ? v.id || null : v;
    }
    if (obj.evidence_details && obj.evidence_details.due_by) out.due_by = obj.evidence_details.due_by;
    return out;
}

/** Convierte un evento de Stripe (ya verificado) en el evento normalizado de BEZ-Pay. */
function normalizeEvent(event) {
    const obj = (event.data && event.data.object) || {};
    const type = String(event.type || '');
    let kind = 'other';
    let objectRef = obj.id || null;
    let paymentRef = null;

    if (type.startsWith('checkout.session.')) {
        kind = 'payment';
        paymentRef = paymentIntentRef(obj);
    } else if (type.startsWith('payment_intent.')) {
        kind = 'payment';
        paymentRef = obj.id;
        objectRef = null;
    } else if (type === 'charge.refunded' || type.startsWith('charge.refund.') || type.startsWith('refund.')) {
        kind = 'refund';
        paymentRef = typeof obj.payment_intent === 'object' ? obj.payment_intent?.id : obj.payment_intent || null;
    } else if (type.startsWith('charge.dispute.')) {
        kind = 'dispute';
        paymentRef = typeof obj.payment_intent === 'object' ? obj.payment_intent?.id : obj.payment_intent || null;
    } else if (type === 'account.updated' || type === 'account.application.deauthorized') {
        kind = 'account';
    }

    return {
        provider: PROVIDER,
        eventId: event.id,
        type,
        kind,
        accountRef: event.account || null,
        objectRef,
        paymentRef,
        livemode: Boolean(event.livemode),
        dispute: kind === 'dispute' ? {
            status: obj.status || null,
            amountMinor: Number.isSafeInteger(obj.amount) ? obj.amount : null,
            currency: obj.currency ? String(obj.currency).toUpperCase() : null,
            dueAt: obj.evidence_details && obj.evidence_details.due_by ? new Date(obj.evidence_details.due_by * 1000) : null,
        } : undefined,
        // charge.refunded trae en el cargo el total devuelto acumulado.
        refund: kind === 'refund' && obj.object === 'charge' && Number.isSafeInteger(obj.amount_refunded)
            ? { amountRefundedMinor: obj.amount_refunded } : undefined,
        redacted: { id: event.id, type, account: event.account || null, created: event.created, livemode: Boolean(event.livemode), object: redactObject(obj) },
    };
}

function createStripeConnectAdapter({ stripe, webhookSecret } = {}) {
    let client = stripe || null;
    const getClient = () => {
        if (client) return client;
        const key = process.env.STRIPE_SECRET_KEY;
        if (!key) throw new ProviderError('Stripe no configurado: falta STRIPE_SECRET_KEY', { definitive: true, code: 'not_configured' });
        if (/^(sk|rk)_live_/.test(key) && !liveAllowed()) {
            throw new ProviderError('BEZ-Pay está limitado a modo test (BEZPAY_ALLOW_LIVE no está activo)', { definitive: true, code: 'live_mode_disabled' });
        }
        client = require('stripe')(key, { maxNetworkRetries: 0, timeout: 20_000 });
        return client;
    };
    const getWebhookSecret = () => webhookSecret || process.env.STRIPE_CONNECT_WEBHOOK_SECRET;

    async function call(fn) {
        try {
            return await fn(getClient());
        } catch (err) {
            if (err instanceof ProviderError) throw err;
            throw classifyStripeError(err);
        }
    }

    return {
        name: PROVIDER,

        getCapabilities() {
            return { idempotentCreate: true, cancel: true, refunds: true, partialRefunds: true, onboarding: true, methods: ['dynamic'] };
        },

        async createPayment(input) {
            const nowS = Math.floor(Date.now() / 1000);
            const wanted = input.expiresAt ? Math.floor(new Date(input.expiresAt).getTime() / 1000) : nowS + 60 * 60;
            const expiresAtS = Math.min(Math.max(wanted, nowS + SESSION_MIN_S), nowS + SESSION_MAX_S);
            const metadata = { bezpay_intent_id: input.metadata?.intentId, bezpay_attempt_id: input.metadata?.attemptId };
            const params = {
                mode: 'payment',
                client_reference_id: input.metadata?.attemptId,
                line_items: [{
                    quantity: 1,
                    price_data: {
                        currency: input.currency.toLowerCase(),
                        unit_amount: input.amountMinor,
                        product_data: { name: input.description || input.orderRef || 'Pago' },
                    },
                }],
                payment_intent_data: {
                    metadata,
                    ...(input.applicationFeeMinor > 0 ? { application_fee_amount: input.applicationFeeMinor } : {}),
                },
                metadata,
                success_url: input.returnUrl,
                cancel_url: input.returnUrl,
                expires_at: expiresAtS,
            };
            const session = await call((s) => s.checkout.sessions.create(params, {
                stripeAccount: input.accountRef,
                idempotencyKey: input.idempotencyKey,
            }));
            return {
                providerRef: session.id,
                providerPaymentRef: paymentIntentRef(session),
                status: sessionStatus(session),
                redirectUrl: session.url || null,
                expiresAt: session.expires_at ? new Date(session.expires_at * 1000) : null,
            };
        },

        async getPayment({ accountRef, providerRef }) {
            const session = await call((s) => s.checkout.sessions.retrieve(providerRef, { expand: ['payment_intent'] }, { stripeAccount: accountRef }));
            const pi = typeof session.payment_intent === 'object' ? session.payment_intent : null;
            return {
                providerRef: session.id,
                providerPaymentRef: paymentIntentRef(session),
                status: sessionStatus(session),
                method: pi && Array.isArray(pi.payment_method_types) && pi.payment_method_types.length === 1 ? pi.payment_method_types[0] : null,
                failureCode: pi && pi.last_payment_error ? (pi.last_payment_error.decline_code || pi.last_payment_error.code || null) : null,
                livemode: Boolean(session.livemode),
            };
        },

        async cancelPayment({ accountRef, providerRef }) {
            // Una sesión abierta se puede expirar; si ya se pagó Stripe responde error.
            const session = await call((s) => s.checkout.sessions.expire(providerRef, {}, { stripeAccount: accountRef }));
            return { status: sessionStatus(session) };
        },

        async refundPayment({ accountRef, providerPaymentRef, amountMinor, idempotencyKey, reason }) {
            const refund = await call((s) => s.refunds.create({
                payment_intent: providerPaymentRef,
                amount: amountMinor,
                ...(reason ? { metadata: { reason: String(reason).slice(0, 300) } } : {}),
            }, { stripeAccount: accountRef, idempotencyKey }));
            return { providerRef: refund.id, status: refundStatus(refund) };
        },

        async getRefund({ accountRef, providerRef }) {
            const refund = await call((s) => s.refunds.retrieve(providerRef, {}, { stripeAccount: accountRef }));
            return { providerRef: refund.id, status: refundStatus(refund), failureCode: refund.failure_reason || null };
        },

        async listBalanceTransactions({ accountRef, createdGte, createdLt, payoutRef, startingAfter, limit = 100 }) {
            const created = payoutRef ? undefined : range(createdGte, createdLt);
            const page = await call((s) => s.balanceTransactions.list({
                limit,
                expand: ['data.source', 'data.source.charge'],
                ...(created ? { created } : {}),
                ...(payoutRef ? { payout: payoutRef } : {}),
                ...(startingAfter ? { starting_after: startingAfter } : {}),
            }, { stripeAccount: accountRef }));
            const data = page.data.map(normalizeBalanceTransaction);
            return { data, hasMore: Boolean(page.has_more), nextCursor: data.length ? data[data.length - 1].providerRef : null };
        },

        async listPayouts({ accountRef, createdGte, createdLt, startingAfter, limit = 100 }) {
            const created = range(createdGte, createdLt);
            const page = await call((s) => s.payouts.list({
                limit,
                ...(created ? { created } : {}),
                ...(startingAfter ? { starting_after: startingAfter } : {}),
            }, { stripeAccount: accountRef }));
            const data = page.data.map(normalizePayout);
            return { data, hasMore: Boolean(page.has_more), nextCursor: data.length ? data[data.length - 1].providerRef : null };
        },

        async getPayout({ accountRef, providerRef }) {
            return normalizePayout(await call((s) => s.payouts.retrieve(providerRef, {}, { stripeAccount: accountRef })));
        },

        async verifyWebhook({ rawBody, headers }) {
            const secret = getWebhookSecret();
            if (!secret) throw new ProviderError('Falta STRIPE_CONNECT_WEBHOOK_SECRET', { definitive: true, code: 'not_configured' });
            const sig = headers['stripe-signature'];
            if (!sig) throw new ProviderError('Falta la cabecera Stripe-Signature', { definitive: true, code: 'invalid_signature' });
            let event;
            try {
                // constructEvent comprueba también la tolerancia de timestamp (5 min): anti-replay.
                // Verificar no llama a la red: sin cliente configurado basta una instancia local.
                const verifier = client || require('stripe')('sk_test_webhook_verify_only');
                event = verifier.webhooks.constructEvent(rawBody, sig, secret);
            } catch (err) {
                throw new ProviderError(`Firma de webhook inválida: ${err.message}`, { definitive: true, code: 'invalid_signature' });
            }
            if (event.livemode && !liveAllowed()) {
                throw new ProviderError('Evento live con BEZ-Pay en modo test', { definitive: true, code: 'live_mode_disabled' });
            }
            return normalizeEvent(event);
        },

        async createAccount({ organizationId, country = 'ES', email }) {
            const type = process.env.BEZPAY_CONNECT_ACCOUNT_TYPE === 'express' ? 'express' : 'standard';
            const account = await call((s) => s.accounts.create({
                type,
                country,
                ...(email ? { email } : {}),
                metadata: { bezhas_organization_id: organizationId },
            }, { idempotencyKey: `bezpay_acct_${organizationId}` }));
            return { accountRef: account.id, livemode: Boolean(account.livemode) };
        },

        async createOnboardingLink({ accountRef, refreshUrl, returnUrl }) {
            const link = await call((s) => s.accountLinks.create({
                account: accountRef,
                refresh_url: refreshUrl,
                return_url: returnUrl,
                type: 'account_onboarding',
            }));
            return { url: link.url, expiresAt: link.expires_at ? new Date(link.expires_at * 1000) : null };
        },

        async getAccount({ accountRef }) {
            const a = await call((s) => s.accounts.retrieve(accountRef));
            return {
                chargesEnabled: Boolean(a.charges_enabled),
                payoutsEnabled: Boolean(a.payouts_enabled),
                detailsSubmitted: Boolean(a.details_submitted),
                livemode: Boolean(a.livemode),
                country: a.country || null,
                defaultCurrency: a.default_currency ? String(a.default_currency).toUpperCase() : null,
            };
        },
    };
}

module.exports = { createStripeConnectAdapter, normalizeBalanceTransaction, normalizePayout, sessionStatus, normalizeEvent, classifyStripeError, redactObject, PROVIDER };
