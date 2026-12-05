/**
 * Conciliación del gas patrocinado con lo cobrado por Stripe (fase 3).
 * Unitarias siempre; las de Postgres real con GAS_TANK_TEST_DATABASE_URL.
 */
const { ethers } = require('ethers');
const cfg = require('../../config/gas-tank');
const rec = require('../../services/gasTank/fiatReconciliation');

describe('agregar (pura)', () => {
    it('suma euros, créditos, wei y calcula coste y margen del gas', () => {
        const r = rec.agregar([
            { kind: 'recharge', credits: '55000', amount_eur_cents: '5000' },          // 50 € + bono
            { kind: 'charge', credits: '-1500', gas_cost_wei: String(10n ** 17n), pol_eur: '0.2', fee_credits: '0', tx_hash: '0xa' },
            { kind: 'charge', credits: '-1000', gas_cost_wei: String(5n * 10n ** 16n), pol_eur: '0.2', fee_credits: '400', tx_hash: '0xb' },
        ]);
        expect(r.recargas).toMatchObject({ n: 1, eurCobrado: 50, creditos: 55000, creditosSinRespaldo: 55000 - Math.round(50 / cfg.EUR_PER_CREDIT) });
        expect(r.cargos.n).toBe(2);
        expect(r.cargos.creditos).toBe(2500);
        expect(r.cargos.creditosComision).toBe(400);
        expect(r.cargos.gasPol).toBe('0.15');
        expect(r.cargos.costeGasEur).toBe(0.03);
        expect(r.cargos.ingresosGasEur).toBe(Math.round((2100 * cfg.EUR_PER_CREDIT) * 100) / 100);
        expect(r.cargos.margenGasEur).toBe(Math.round((r.cargos.ingresosGasEur - 0.03) * 100) / 100);
    });

    it('cuenta aparte los cargos sin coste real y sin transacción y las recargas sin importe', () => {
        const r = rec.agregar([
            { kind: 'recharge', credits: '1000', amount_eur_cents: null },
            { kind: 'charge', credits: '-10', gas_cost_wei: null, pol_eur: null, tx_hash: null },
        ]);
        expect(r.recargas.sinImporte).toBe(1);
        expect(r.cargos).toMatchObject({ sinDatosCadena: 1, sinTx: 1, gasWei: '0' });
    });

    it('weiAEur no pierde precisión con importes grandes', () => {
        expect(rec.weiAEur(String(123456789n * 10n ** 18n), 0.25)).toBeCloseTo(30864197.25, 2);
    });
});

describe('contrastarCadena (provider simulado)', () => {
    const EP = '0x4337084D9E255Ff0702461CF8895CE9E3b5Ff108';
    const PM = '0x' + 'ab'.repeat(20);
    const iface = new ethers.Interface(['event UserOperationEvent(bytes32 indexed userOpHash, address indexed sender, address indexed paymaster, uint256 nonce, bool success, uint256 actualGasCost, uint256 actualGasUsed)']);
    const log = (paymaster, coste) => {
        const { data, topics } = iface.encodeEventLog('UserOperationEvent', [ethers.ZeroHash, '0x' + '11'.repeat(20), paymaster, 0n, true, coste, 21000n]);
        return { address: EP, data, topics };
    };

    it('detecta coste distinto, evento de otro paymaster y transacción inexistente', async () => {
        jest.resetModules();
        const filas = [
            { op_hash: 'a', tx_hash: '0x1', gas_cost_wei: '100' },
            { op_hash: 'b', tx_hash: '0x2', gas_cost_wei: '200' },
            { op_hash: 'c', tx_hash: '0x3', gas_cost_wei: '300' },
            { op_hash: 'd', tx_hash: '0x4', gas_cost_wei: '400' },
        ];
        jest.doMock('../../db/pool', () => ({ query: async () => ({ rows: filas }) }));
        const r2 = require('../../services/gasTank/fiatReconciliation');
        const recibos = {
            '0x1': { logs: [log(PM, 100n)] },
            '0x2': { logs: [log(PM, 999n)] },
            '0x3': { logs: [log('0x' + 'cd'.repeat(20), 300n)] },
            '0x4': null,
        };
        const out = await r2.contrastarCadena({
            provider: { getTransactionReceipt: async (h) => recibos[h] }, entryPoint: EP, paymaster: PM,
        });
        expect(out.revisados).toBe(4);
        expect(out.cuadra).toBe(false);
        expect(out.diferencias.map((x) => [x.opHash, x.motivo])).toEqual([
            ['b', 'coste_distinto'], ['c', 'sin_evento_del_paymaster'], ['d', 'tx_no_encontrada'],
        ]);
        jest.dontMock('../../db/pool');
    });
});

const URL = process.env.GAS_TANK_TEST_DATABASE_URL;
const maybe = URL ? describe : describe.skip;

maybe('conciliación contra Postgres real', () => {
    let db, ledger, recon, orgId;

    beforeAll(() => {
        jest.resetModules();
        process.env.DATABASE_URL = URL;
        db = require('../../db/pool');
        ledger = require('../../services/gasTank/ledger');
        recon = require('../../services/gasTank/fiatReconciliation');
    });

    beforeEach(async () => {
        await db.query('TRUNCATE gas_tank_ledger, gas_tank_reservations, gas_tank_accounts, organizations CASCADE');
        orgId = (await db.query(`INSERT INTO organizations (name) VALUES ('Acme') RETURNING id`)).rows[0].id;
    });

    afterAll(async () => { await db.pool.end(); });

    test('recarga → reserva → liquidación cuadra y guarda euros y wei', async () => {
        await ledger.credit(orgId, 50000, { externalRef: 'stripe:cs_1', amountEurCents: 5000 });
        await ledger.reserve(orgId, 3000, { opHash: 'op1' });
        await ledger.settle('op1', 2000, { txHash: '0x' + '1'.repeat(64), chainId: 137, gasCostWei: String(10n ** 16n), polEur: 0.2, feeCredits: 0 });
        await ledger.reserve(orgId, 1000, { opHash: 'op2' }); // abierta: el saldo la descuenta

        const inf = await recon.informe({ orgId });
        expect(inf.recargas).toMatchObject({ n: 1, eurCobrado: 50, creditos: 50000 });
        expect(inf.cargos).toMatchObject({ n: 1, creditos: 2000, gasWei: String(10n ** 16n), costeGasEur: 0 });
        expect(inf.cuadra).toBe(true);
    });

    test('ataque/fallo: un saldo tocado fuera del libro aparece como descuadre', async () => {
        await ledger.credit(orgId, 1000, { externalRef: 'stripe:cs_2', amountEurCents: 100 });
        await db.query('UPDATE gas_tank_accounts SET balance_credits = balance_credits + 777 WHERE organization_id = $1', [orgId]);
        const inf = await recon.informe({ orgId });
        expect(inf.cuadra).toBe(false);
        const a = inf.anomalias.find((x) => x.code === 'saldo_descuadrado');
        expect(a.detalle[0]).toMatchObject({ orgId, diferencia: 777 });
    });

    test('rechaza importes en euros no enteros o negativos', async () => {
        await expect(ledger.credit(orgId, 10, { externalRef: 'x', amountEurCents: -5 })).rejects.toThrow(/amountEurCents/);
    });
});
