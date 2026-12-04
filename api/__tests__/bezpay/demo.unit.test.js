/**
 * Proveedor demo de BEZ-Pay (Fase 6): cuándo existe. Sin base de datos.
 * El flujo completo (checkout, devolución, liquidación, conciliación) está en core.pg.test.js.
 */
const { isDemoEnabled, pspFee } = require('../../services/bezpay/adapters/demo');

describe('BEZ-Pay proveedor demo — habilitación', () => {
    test('sólo con BEZPAY_DEMO_ENABLED=true', () => {
        expect(isDemoEnabled({})).toBe(false);
        expect(isDemoEnabled({ BEZPAY_DEMO_ENABLED: '1' })).toBe(false);
        expect(isDemoEnabled({ BEZPAY_DEMO_ENABLED: 'true' })).toBe(true);
    });

    test('nunca en Cloud Run ni con cobros reales activados', () => {
        expect(isDemoEnabled({ BEZPAY_DEMO_ENABLED: 'true', K_SERVICE: 'bezhas-api' })).toBe(false);
        expect(isDemoEnabled({ BEZPAY_DEMO_ENABLED: 'true', BEZPAY_ALLOW_LIVE: 'true' })).toBe(false);
    });

    test('comisión simulada del PSP: 1,5 % + 0,25', () => {
        expect(pspFee(10000)).toBe(175);
        expect(pspFee(1990)).toBe(55);
    });

    test('el registro de adaptadores no lo sirve si no está habilitado', () => {
        const prev = process.env.BEZPAY_DEMO_ENABLED;
        delete process.env.BEZPAY_DEMO_ENABLED;
        try {
            const adapters = require('../../services/bezpay/adapters');
            expect(adapters.isAvailable('demo')).toBe(false);
            expect(adapters.isAvailable('stripe_connect')).toBe(true);
            expect(() => adapters.getAdapter('demo')).toThrow(/no disponible/);
        } finally {
            if (prev !== undefined) process.env.BEZPAY_DEMO_ENABLED = prev;
        }
    });
});

describe('webhooks salientes — suscripción por evento', () => {
    const { matchesEvent } = require('../../services/paymentWebhooks');
    test('nombre exacto, «*» y comodín por prefijo', () => {
        expect(matchesEvent(['bezpay.payment.succeeded'], 'bezpay.payment.succeeded')).toBe(true);
        expect(matchesEvent(['*'], 'bezpay.refund.failed')).toBe(true);
        expect(matchesEvent(['bezpay.*'], 'bezpay.settlement.paid')).toBe(true);
        expect(matchesEvent(['bezpay.payment.*'], 'bezpay.refund.failed')).toBe(false);
        expect(matchesEvent(['payment.settled'], 'bezpay.payment.succeeded')).toBe(false);
        expect(matchesEvent(['bezpay.*'], 'bezpayx.algo')).toBe(false);
        expect(matchesEvent(null, 'bezpay.test')).toBe(false);
    });

    test('el panel sólo admite eventos de BEZ-Pay', () => {
        const { normalizeEvents } = require('../../services/bezpay/webhookEndpoints');
        expect(normalizeEvents(undefined)).toEqual(['bezpay.*']);
        expect(normalizeEvents(['bezpay.payment.succeeded', 'bezpay.payment.succeeded'])).toEqual(['bezpay.payment.succeeded']);
        expect(() => normalizeEvents(['payment.settled'])).toThrow(/no válidos/);
        expect(() => normalizeEvents(['*'])).toThrow(/no válidos/);
        expect(() => normalizeEvents(['bezpay.test'])).toThrow(/no válidos/);
    });
});
