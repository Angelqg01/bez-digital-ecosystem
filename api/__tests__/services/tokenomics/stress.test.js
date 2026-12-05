/**
 * Escenarios de estrés de BEZ (fase 4). Funciones puras.
 */
const s = require('../../../services/tokenomics/stress');

const WEI = 10n ** 18n;

describe('ventaEnAmm', () => {
    it('coincide con la fórmula de Uniswap V2 con comisión del 0,3 %', () => {
        // Pool 1.000.000 BEZ / 7.500 USDC (precio 0,0075); vender 10.000 BEZ.
        const r = s.ventaEnAmm({ reservaBez: 1_000_000n * WEI, reservaUsd: 7_500n * 10n ** 6n, venta: 10_000n * WEI });
        const esperado = (10_000 * 0.997 * 7_500) / (1_000_000 + 10_000 * 0.997);
        expect(r.usdObtenido).toBeCloseTo(esperado, 4);
        expect(r.precioAntes).toBeCloseTo(0.0075, 10);
        expect(r.caidaPct).toBeGreaterThan(1.9);
        expect(r.caidaPct).toBeLessThan(2.1);
    });

    it('pool vacío: sin liquidez y caída total, sin dividir por cero', () => {
        expect(s.ventaEnAmm({ reservaBez: 0n, reservaUsd: 0n, venta: WEI })).toMatchObject({ sinLiquidez: true, caidaPct: 100, usdObtenido: 0 });
    });
});

describe('liquidezParaVenta', () => {
    it('la profundidad calculada deja la caída exactamente en el límite', () => {
        const venta = 1_000_000n * WEI;
        const p = s.liquidezParaVenta({ venta, precioUsd: 0.0075, caidaMaxPct: 10 });
        const r = s.ventaEnAmm({
            reservaBez: BigInt(Math.round(p.bezEnPool)) * WEI,
            reservaUsd: BigInt(Math.round(p.usdEnPool * 1e6)),
            venta, feeBps: 0n,
        });
        expect(r.caidaPct).toBeCloseTo(10, 2);
    });

    it.each([0, 100, -5])('rechaza una caída de %s %%', (c) => {
        expect(() => s.liquidezParaVenta({ venta: WEI, precioUsd: 1, caidaMaxPct: c })).toThrow();
    });
});

describe('concentración y dilución', () => {
    it('reparto y HHI', () => {
        const c = s.concentracion({ safe: 29n * WEI, hot: 1n * WEI }, 30n * WEI);
        expect(c.mayor).toMatchObject({ rol: 'safe' });
        expect(c.mayor.pct).toBeCloseTo(96.6667, 3);
        expect(c.hhi).toBe(Math.round(96.6667 ** 2 + 3.3333 ** 2));
    });

    it('acuñar la oferta entera diluye al 50 %', () => {
        expect(s.dilucionPct(100n, 100n)).toBe(50);
        expect(s.dilucionPct(100n, 0n)).toBe(0);
    });

    it('meses de entrega con y sin ventas', () => {
        expect(s.mesesDeEntrega({ saldo: 100_000_000n * WEI, precioUsd: 0.0075, ventasUsdMes: 75_000 })).toBeCloseTo(10, 6);
        expect(s.mesesDeEntrega({ saldo: WEI, precioUsd: 1, ventasUsdMes: 0 })).toBe(Infinity);
    });
});

describe('escenarios', () => {
    const foto = {
        bloque: 1,
        oferta: String(3_000_000_000n * WEI),
        saldos: { safe: String(2_900_000_000n * WEI), hotWallet: String(100_000_000n * WEI) },
        pool: { reservaBez: '36514837168', reservaUsd: '1', decimalesUsd: 6 },
    };
    const sup = { precioUsd: 0.0075, ventasUsdMes: 10_000, comisionBps: 250, quemaBps: 100 };

    it('con el pool real la venta de la Hot Wallet no obtiene nada y el tope sin fijar queda PENDIENTE', () => {
        const r = s.escenarios(foto, sup);
        const e = Object.fromEntries(r.escenarios.map((x) => [x.id, x]));
        expect(e.E1.usdObtenido).toBeLessThan(0.000002);
        expect(e.E1.caidaPct).toBeGreaterThan(99.99);
        expect(e.E3.dilucionPct).toBe(50);
        expect(e.E4).toMatchObject({ dilucionPct: null, estado: expect.stringMatching(/^PENDIENTE/) });
        expect(e.E5.meses).toBeCloseTo(75, 6);
        expect(e.E6.quemaBezAnual).toBeCloseTo(160_000, 3);
        expect(r.concentracion.mayor.rol).toBe('safe');
    });

    it('con tope fijado calcula la dilución y la marca como ESTIMADO', () => {
        const r = s.escenarios(foto, { ...sup, topeVentanaWei: String(30_000_000n * WEI) });
        const e4 = r.escenarios.find((x) => x.id === 'E4');
        expect(e4.estado).toBe('ESTIMADO');
        expect(e4.dilucionPct).toBeCloseTo(0.9901, 3);
    });
});
