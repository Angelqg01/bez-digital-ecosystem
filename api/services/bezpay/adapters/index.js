'use strict';

/**
 * Registro de adaptadores de proveedor de BEZ-Pay.
 *
 * Contrato que cumple cada adaptador (JSDoc; el repo es JS):
 *
 *   name                                   'stripe_connect' | 'fake' | …
 *   getCapabilities()                      { idempotentCreate, cancel, refunds, partialRefunds, onboarding, methods[] }
 *   createPayment(input)                   → { providerRef, providerPaymentRef, status, redirectUrl, expiresAt }
 *       input: { idempotencyKey, accountRef, amountMinor, currency, applicationFeeMinor,
 *                description, orderRef, returnUrl, expiresAt, metadata }
 *   getPayment({ accountRef, providerRef }) → { providerRef, providerPaymentRef, status, method, failureCode }
 *   cancelPayment({ accountRef, providerRef }) → { status }
 *   refundPayment({ accountRef, providerPaymentRef, amountMinor, idempotencyKey, reason })
 *                                          → { providerRef, status }   status: pending|succeeded|failed|cancelled
 *   getRefund({ accountRef, providerRef }) → { providerRef, status, failureCode }
 *   verifyWebhook({ rawBody, headers })    → evento normalizado (ver stripeConnect.normalizeEvent)
 *                                            o lanza si la firma no vale
 *   createAccount({ organizationId, country, email }) → { accountRef, livemode }
 *   createOnboardingLink({ accountRef, refreshUrl, returnUrl }) → { url, expiresAt }
 *   getAccount({ accountRef })             → { chargesEnabled, payoutsEnabled, detailsSubmitted,
 *                                              livemode, country, defaultCurrency }
 *
 * Los estados devueltos son siempre los de stateMachine.STATES. Los errores, un
 * ProviderError con `definitive` (rechazo seguro) o sin él (resultado desconocido).
 */

const cache = new Map();
const overrides = new Map();

const FACTORIES = {
    stripe_connect: () => require('./stripeConnect').createStripeConnectAdapter(),
};

function getAdapter(provider) {
    if (overrides.has(provider)) return overrides.get(provider);
    if (cache.has(provider)) return cache.get(provider);
    const factory = FACTORIES[provider];
    if (!factory) throw new Error(`Proveedor de BEZ-Pay desconocido: ${provider}`);
    const adapter = factory();
    cache.set(provider, adapter);
    return adapter;
}

/** Sólo tests: sustituye un proveedor por un doble (p. ej. adapters/fake). */
function setAdapterForTests(provider, adapter) {
    if (adapter) overrides.set(provider, adapter);
    else overrides.delete(provider);
}

const DEFAULT_PROVIDER = 'stripe_connect';

module.exports = { getAdapter, setAdapterForTests, DEFAULT_PROVIDER };
