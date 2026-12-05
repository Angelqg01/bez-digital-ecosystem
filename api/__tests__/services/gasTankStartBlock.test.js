jest.mock('../../db/pool', () => ({ query: jest.fn() }));
jest.mock('../../utils/logger', () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn() }));

const { startBlock } = require('../../config/gas-tank');
const reconciler = require('../../services/gasTank/reconciler');
const { sponsorUserOp } = require('../../services/gasTank/paymasterService');

const ADDR = '0x' + '1'.repeat(40);
const PROD = {
    NODE_ENV: 'production', GAS_TANK_ENTRYPOINT: ADDR, GAS_TANK_PAYMASTER: ADDR, GAS_TANK_CHAIN_ID: '137',
    GAS_TANK_GLOBAL_DAILY_CAP_CREDITS: '50000',
};

describe('bloque de inicio del conciliador (F5-2)', () => {
    afterEach(() => reconciler.stop());

    test('fallo: en producción es obligatorio y debe ser un bloque válido', () => {
        expect(() => startBlock({ NODE_ENV: 'production' })).toThrow(/GAS_TANK_START_BLOCK/);
        for (const v of ['0', '-1', '1.5', '0x10', 'abc', '012']) {
            expect(() => startBlock({ GAS_TANK_START_BLOCK: v })).toThrow(/entero positivo/);
        }
    });

    test('configurado se respeta; fuera de producción es opcional', () => {
        expect(startBlock({ NODE_ENV: 'production', GAS_TANK_START_BLOCK: '98512890' })).toBe(98512890);
        expect(startBlock({ NODE_ENV: 'test' })).toBeNull();
    });

    test('fallo: el conciliador no arranca en producción sin bloque de inicio', () => {
        expect(reconciler.start(60_000, PROD)).toBe(false);
    });

    test('ataque: sin bloque de inicio no se firma ningún patrocinio en producción', async () => {
        const killSwitch = { estadoEfectivo: jest.fn().mockResolvedValue({ estado: 'NORMAL' }) };
        const meter = { orgIdForApp: jest.fn().mockResolvedValue('o') };
        const ledger = { reserve: jest.fn() };
        const deps = { env: PROD, killSwitch, meter, ledger, chain: {}, signer: {} };
        await expect(sponsorUserOp({ orgId: 'o', appId: 'app', userOp: {} }, deps))
            .rejects.toMatchObject({ code: 'NOT_CONFIGURED', status: 503, message: expect.stringMatching(/GAS_TANK_START_BLOCK/) });
        expect(ledger.reserve).not.toHaveBeenCalled();
    });
});
