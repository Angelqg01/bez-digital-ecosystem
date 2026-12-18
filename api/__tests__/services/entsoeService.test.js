'use strict';

/** Precios ENTSO-E: parseo, día de mercado y que nada se invente. */

const entsoe = require('../../services/entsoeService');

const series = ({ from, to, resolution = 'PT60M', points, sequence, currency = 'EUR' }) => `
<TimeSeries>
  <currency_Unit.name>${currency}</currency_Unit.name>
  ${sequence ? `<classificationSequence_AttributeInstanceComponent.position>${sequence}</classificationSequence_AttributeInstanceComponent.position>` : ''}
  <Period><timeInterval><start>${from}</start><end>${to}</end></timeInterval><resolution>${resolution}</resolution>
    ${points.map(([p, v]) => `<Point><position>${p}</position><price.amount>${v}</price.amount></Point>`).join('')}
  </Period>
</TimeSeries>`;
const doc = (...s) => `<?xml version="1.0"?><Publication_MarketDocument>${s.join('')}</Publication_MarketDocument>`;

const day = entsoe.marketDay('2026-01-15');
const window3h = { from: '2026-01-14T23:00Z', to: '2026-01-15T02:00Z' };

const env = { ...process.env };
beforeEach(() => { process.env.ENTSOE_API_TOKEN = 'secret-token'; });
afterAll(() => { process.env = env; });

describe('marketDay', () => {
    const hours = (d) => { const { start, end } = entsoe.marketDay(d); return (end - start) / 3_600_000; };
    it('empieza a medianoche de Europa central y respeta el cambio de hora', () => {
        expect(new Date(day.start).toISOString()).toBe('2026-01-14T23:00:00.000Z');
        expect(new Date(entsoe.marketDay('2026-07-15').start).toISOString()).toBe('2026-07-14T22:00:00.000Z');
        expect([hours('2026-01-15'), hours('2026-03-29'), hours('2026-10-25')]).toEqual([24, 23, 25]);
    });
});

describe('parsePrices', () => {
    it('rellena las posiciones omitidas con el precio anterior', () => {
        const r = entsoe.parsePrices(doc(series({ ...window3h, points: [[1, 50], [3, -4.5]] })), day);
        expect(r.periods.map((p) => p.price_mwh)).toEqual([50, 50, -4.5]);
        expect(r).toMatchObject({ currency: 'EUR', resolution_minutes: 60 });
    });

    it('prefiere cuartos de hora e ignora las subastas de secuencia 2', () => {
        const xml = doc(
            series({ ...window3h, points: [[1, 10]] }),
            series({ ...window3h, resolution: 'PT15M', points: [[1, 20]], sequence: '1' }),
            series({ ...window3h, resolution: 'PT15M', points: [[1, 99]], sequence: '2' }),
        );
        const r = entsoe.parsePrices(xml, day);
        expect(r.resolution_minutes).toBe(15);
        expect(r.periods).toHaveLength(12);
        expect(r.periods.every((p) => p.price_mwh === 20)).toBe(true);
    });

    it('descarta lo que cae fuera del día pedido', () => {
        expect(entsoe.parsePrices(doc(series({ from: '2026-01-10T23:00Z', to: '2026-01-11T00:00Z', points: [[1, 5]] })), day)).toBeNull();
    });
});

describe('getDayAhead', () => {
    it('devuelve el resumen y cachea', async () => {
        const get = jest.fn(async () => ({ data: doc(series({ ...window3h, points: [[1, 30], [2, 60], [3, 90]] })) }));
        entsoe._setHttpGet(get);
        const r = await entsoe.getDayAhead('DE', '2026-01-15');
        await entsoe.getDayAhead('DE', '2026-01-15');
        expect(r).toMatchObject({ zone: 'DE', min_mwh: 30, max_mwh: 90, avg_mwh: 60 });
        expect(get).toHaveBeenCalledTimes(1);
        expect(get.mock.calls[0][1].params).toMatchObject({ documentType: 'A44', periodStart: '202601142300', periodEnd: '202601152300' });
    });

    it.each([
        ['zona desconocida', 'XX', 'ZONE_NOT_SUPPORTED'],
        ['propiedad heredada', 'constructor', 'ZONE_NOT_SUPPORTED'],
    ])('rechaza %s', async (_n, zone, code) => {
        await expect(entsoe.getDayAhead(zone, '2026-01-15')).rejects.toMatchObject({ code });
    });

    it('sin token no hay precios', async () => {
        delete process.env.ENTSOE_API_TOKEN;
        await expect(entsoe.getDayAhead('DE', '2026-01-15')).rejects.toMatchObject({ status: 503 });
    });

    it('sin publicación no inventa', async () => {
        entsoe._setHttpGet(async () => ({ data: '<Acknowledgement_MarketDocument/>' }));
        await expect(entsoe.getDayAhead('FR', '2026-01-15')).rejects.toMatchObject({ code: 'NO_PRICES' });
    });

    it('un fallo de red no filtra el token', async () => {
        entsoe._setHttpGet(async () => { throw Object.assign(new Error('GET ...securityToken=secret-token'), { response: { status: 401 } }); });
        const e = await entsoe.getDayAhead('FR', '2026-01-16').catch((x) => x);
        expect(e).toMatchObject({ code: 'ENTSOE_UNAVAILABLE', status: 502 });
        expect(e.message).not.toContain('secret-token');
    });
});

describe('precio vigente y arbitraje por zona', () => {
    const at = Date.parse('2026-01-15T00:30:00Z');
    const data = (currency = 'EUR') => ({
        currency, resolution_minutes: 60,
        periods: [0, 1, 2].map((h) => ({ start: new Date(Date.parse('2026-01-15T00:00:00Z') + h * 3_600_000).toISOString(), price_mwh: 10 * (h + 1) })),
    });

    it('toma el periodo en curso y el siguiente; fuera del día, null', () => {
        expect(entsoe.currentPrices(data(), at)).toEqual({ price_eur_mwh: 10, in_1h: 20, in_6h: null });
    });

    it('en otra moneda no compara contra umbrales en euros', () => {
        expect(entsoe.currentPrices(data('PLN'), at).price_eur_mwh).toBeNull();
    });

    it('el agente usa la zona pedida sin mover equipos ni ensuciar la simulación', async () => {
        const agent = require('../../services/energyArbitrageAgent');
        const d = entsoe.marketDay(new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Brussels' }).format(new Date()));
        const iso = (ms) => `${new Date(ms).toISOString().slice(0, 16)}Z`;
        entsoe._setHttpGet(async () => ({ data: doc(series({ from: iso(d.start), to: iso(d.end), points: [[1, 12]] })) }));
        agent._resetLog();
        const r = await agent.runOnce({ zone: 'DE' });
        expect(r).toMatchObject({ zone: 'DE', priceEurMwh: 12, mode: 'evaluate-only' });
        expect(agent.getDecisionLog()).toHaveLength(0);
    });
});
