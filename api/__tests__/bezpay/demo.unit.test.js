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
