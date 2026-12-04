'use strict';

/**
 * Proveedor simulado de BEZ-Pay para tests (nunca se registra en producción).
 *
 * Se comporta como Stripe en lo que importa al núcleo: createPayment es idempotente
 * por idempotencyKey, puede fallar con resultado desconocido DESPUÉS de crear el
 * objeto (el caso que provoca dobles cargos si se reintenta mal) y firma sus
 * webhooks con HMAC.
 */

const crypto = require('crypto');
const { ProviderError } = require('../errors');

function createFakeAdapter({ secret = 'fake-secret' } = {}) {
    const payments = new Map();      // providerRef → { status, accountRef, amountMinor, … }
    const byKey = new Map();         // idempotencyKey → providerRef
    const refunds = new Map();
    const calls = { createPayment: 0, getPayment: 0, cancelPayment: 0, refundPayment: 0, getRefund: 0 };
    let seq = 0;
    // 'ok' | 'decline' | 'timeout_before' | 'timeout_after'
    // refund: 'ok' | 'decline' | 'timeout_before' | 'timeout_after'; refundStatus: estado inicial de la devolución
    const behaviour = { create: 'ok', get: 'ok', refund: 'ok', refundStatus: 'pending' };

    const adapter = {
        name: 'fake',
        calls,
        behaviour,
        payments,
        refunds,

        getCapabilities() {
            return { idempotentCreate: true, cancel: true, refunds: true, partialRefunds: true, onboarding: true, methods: ['card'] };
        },

        async createPayment(input) {
            calls.createPayment += 1;
            if (behaviour.create === 'decline') throw new ProviderError('rechazado', { definitive: true, code: 'card_declined' });
            if (behaviour.create === 'timeout_before') throw new ProviderError('timeout', { definitive: false });
            let ref = byKey.get(input.idempotencyKey);
            if (!ref) {
                seq += 1;
                ref = `fake_cs_${seq}`;
                byKey.set(input.idempotencyKey, ref);
                payments.set(ref, {
                    status: 'requires_action',
                    paymentRef: `fake_pi_${seq}`,
                    accountRef: input.accountRef,
                    amountMinor: input.amountMinor,
                    currency: input.currency,
                    applicationFeeMinor: input.applicationFeeMinor,
                });
            }
            if (behaviour.create === 'timeout_after') throw new ProviderError('timeout tras crear', { definitive: false });
            const p = payments.get(ref);
            return { providerRef: ref, providerPaymentRef: p.paymentRef, status: p.status, redirectUrl: `https://fake.test/pay/${ref}`, expiresAt: null };
        },

        async getPayment({ providerRef }) {
            calls.getPayment += 1;
            if (behaviour.get === 'timeout') throw new ProviderError('timeout', { definitive: false });
            const p = payments.get(providerRef);
            if (!p) throw new ProviderError('no existe', { definitive: true, code: 'resource_missing' });
            return { providerRef, providerPaymentRef: p.paymentRef, status: p.status, method: 'card', failureCode: p.failureCode || null, livemode: false };
        },

        async cancelPayment({ providerRef }) {
            calls.cancelPayment += 1;
            const p = payments.get(providerRef);
            if (!p) throw new ProviderError('no existe', { definitive: true, code: 'resource_missing' });
            if (p.status !== 'requires_action') throw new ProviderError('no cancelable', { definitive: true, code: 'not_cancellable' });
            p.status = 'expired';
            return { status: 'expired' };
        },

        async refundPayment({ providerPaymentRef, amountMinor, idempotencyKey }) {
            calls.refundPayment += 1;
            if (behaviour.refund === 'timeout_before') throw new ProviderError('timeout', { definitive: false });
            if (behaviour.refund === 'decline') throw new ProviderError('rechazada', { definitive: true, code: 'charge_already_refunded' });
            if (!refunds.has(idempotencyKey)) {
                refunds.set(idempotencyKey, { id: `fake_re_${refunds.size + 1}`, providerPaymentRef, amountMinor, status: behaviour.refundStatus || 'pending' });
            }
            if (behaviour.refund === 'timeout_after') throw new ProviderError('timeout tras crear', { definitive: false });
            const r = refunds.get(idempotencyKey);
            return { providerRef: r.id, status: r.status };
        },

        async getRefund({ providerRef }) {
            calls.getRefund += 1;
            const r = [...refunds.values()].find((x) => x.id === providerRef);
            if (!r) throw new ProviderError('no existe', { definitive: true, code: 'resource_missing' });
            return { providerRef: r.id, status: r.status, failureCode: null };
        },

        /** Simula que el PSP completa (o falla) una devolución. */
        setRefundStatus(providerRef, status) {
            const r = [...refunds.values()].find((x) => x.id === providerRef);
            r.status = status;
        },

        /** Simula que el PSP cambia el estado (lo que luego vería getPayment). */
        setStatus(providerRef, status, extra = {}) {
            Object.assign(payments.get(providerRef), { status }, extra);
        },

        /** Construye un webhook firmado como lo enviaría el PSP. */
        signedEvent(event) {
            const rawBody = Buffer.from(JSON.stringify(event));
            const sig = crypto.createHmac('sha256', secret).update(rawBody).digest('hex');
            return { rawBody, headers: { 'x-fake-signature': sig } };
        },

        async verifyWebhook({ rawBody, headers }) {
            const expected = crypto.createHmac('sha256', secret).update(rawBody).digest('hex');
            const got = String(headers['x-fake-signature'] || '');
            if (got.length !== expected.length || !crypto.timingSafeEqual(Buffer.from(got), Buffer.from(expected))) {
                throw new ProviderError('Firma inválida', { definitive: true, code: 'invalid_signature' });
            }
            const e = JSON.parse(rawBody.toString('utf8'));
            return {
                provider: 'fake',
                eventId: e.id,
                type: e.type,
                kind: e.kind,
                accountRef: e.account || null,
                objectRef: e.objectRef || null,
                paymentRef: e.paymentRef || null,
                livemode: false,
                dispute: e.dispute,
                redacted: { id: e.id, type: e.type },
            };
        },

        async createAccount({ organizationId }) {
            return { accountRef: `fake_acct_${organizationId.slice(0, 8)}`, livemode: false };
        },
        async createOnboardingLink({ accountRef }) {
            return { url: `https://fake.test/onboard/${accountRef}`, expiresAt: null };
        },
        account: { chargesEnabled: true, payoutsEnabled: true, detailsSubmitted: true, livemode: false, country: 'ES', defaultCurrency: 'EUR' },
        async getAccount() {
            return { ...adapter.account };
        },
    };
    return adapter;
}

module.exports = { createFakeAdapter };
