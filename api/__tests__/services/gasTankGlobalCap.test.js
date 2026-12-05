const { globalDailyCap } = require('../../services/gasTank/paymasterService');

describe('tope diario global del paymaster', () => {
    test('fallo: en producción sin tope, o con un valor no válido, no se patrocina', () => {
        expect(() => globalDailyCap({ NODE_ENV: 'production' })).toThrow(/GAS_TANK_GLOBAL_DAILY_CAP_CREDITS/);
        for (const v of ['0', '-5', '1.5', 'mucho']) {
            expect(() => globalDailyCap({ GAS_TANK_GLOBAL_DAILY_CAP_CREDITS: v })).toThrow(/entero positivo/);
        }
    });

    test('fuera de producción es opcional; configurado se respeta', () => {
        expect(globalDailyCap({ NODE_ENV: 'test' })).toBeNull();
        expect(globalDailyCap({ NODE_ENV: 'production', GAS_TANK_GLOBAL_DAILY_CAP_CREDITS: '50000' })).toBe(50000);
    });
});
