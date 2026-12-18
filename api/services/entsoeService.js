'use strict';

/**
 * entsoeService — precios del mercado diario europeo (ENTSO-E Transparency, documento A44).
 *
 *   • Necesita ENTSOE_API_TOKEN. Sin él no hay precios: nunca se simulan.
 *   • El día de entrega es el del mercado (hora de Europa central) en todas las zonas.
 *   • El token viaja en la URL: no registrar nunca la URL ni el error de axios entero.
 */

const axios = require('axios');

const BASE_URL = 'https://web-api.tp.entsoe.eu/api';
const TIMEOUT_MS = 10_000;
const TTL_MS = 15 * 60_000;
const MARKET_TZ = 'Europe/Brussels';

/** Zona de oferta → código EIC. Italia (varias zonas) queda fuera por ahora. */
const ZONES = Object.freeze({
    ES: '10YES-REE------0', PT: '10YPT-REN------W', FR: '10YFR-RTE------C', DE: '10Y1001A1001A82H',
    BE: '10YBE----------2', NL: '10YNL----------L', AT: '10YAT-APG------L', CH: '10YCH-SWISSGRIDZ',
    PL: '10YPL-AREA-----S', CZ: '10YCZ-CEPS-----N', SK: '10YSK-SEPS-----K', HU: '10YHU-MAVIR----U',
    RO: '10YRO-TEL------P', BG: '10YCA-BULGARIA-R', GR: '10YGR-HTSO-----Y', SI: '10YSI-ELES-----O',
    HR: '10YHR-HEP------M', FI: '10YFI-1--------U', EE: '10Y1001A1001A39I', LV: '10YLV-1001A00074',
    LT: '10YLT-1001A0008Q',
    DK1: '10YDK-1--------W', DK2: '10YDK-2--------M',
    SE1: '10Y1001A1001A44P', SE2: '10Y1001A1001A45N', SE3: '10Y1001A1001A46L', SE4: '10Y1001A1001A47J',
    NO1: '10YNO-1--------2', NO2: '10YNO-2--------T', NO3: '10YNO-3--------J', NO4: '10YNO-4--------9',
    NO5: '10Y1001A1001A48H',
});

const fail = (status, code, message) => Object.assign(new Error(message), { status, code });

/** Minutos que la zona del mercado adelanta a UTC en ese instante. */
function offsetMin(utcMs) {
    const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', {
        timeZone: MARKET_TZ, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
    }).formatToParts(new Date(utcMs)).map((x) => [x.type, x.value]));
    return (Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute) - utcMs) / 60_000;
}

/** Inicio y fin en UTC del día de mercado `YYYY-MM-DD` (23, 24 o 25 horas). */
function marketDay(date) {
    const [y, m, d] = date.split('-').map(Number);
    const midnight = (ms) => ms - offsetMin(ms - offsetMin(ms) * 60_000) * 60_000;
    return { start: midnight(Date.UTC(y, m - 1, d)), end: midnight(Date.UTC(y, m - 1, d + 1)) };
}

const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: MARKET_TZ }).format(new Date());

const tag = (xml, name) => new RegExp(`<${name}(?:\\s[^>]*)?>([^<]*)</${name}>`).exec(xml)?.[1];
const blocks = (xml, name) => xml.match(new RegExp(`<${name}>[\\s\\S]*?</${name}>`, 'g')) || [];

/**
 * Publication_MarketDocument → periodos ordenados dentro de [start, end).
 * En curva A03 las posiciones omitidas repiten el precio anterior.
 * Puro.
 */
function parsePrices(xml, { start, end }) {
    const found = [];
    for (const series of blocks(String(xml), 'TimeSeries')) {
        // Algunas zonas publican además subastas locales (secuencia 2…): sólo vale la primera.
        const sequence = tag(series, 'classificationSequence_AttributeInstanceComponent.position');
        if (sequence && sequence !== '1') continue;
        const currency = tag(series, 'currency_Unit.name');
        for (const period of blocks(series, 'Period')) {
            const from = Date.parse(tag(period, 'start'));
            const to = Date.parse(tag(period, 'end'));
            const step = Number(/^PT(\d+)M$/.exec(tag(period, 'resolution') || '')?.[1]) * 60_000;
            if (!Number.isFinite(from) || !Number.isFinite(to) || !step || !currency) continue;
            const points = new Map(blocks(period, 'Point').map((p) => [Number(tag(p, 'position')), Number(tag(p, 'price.amount'))]));
            let price;
            for (let i = 1, t = from; t < to; i += 1, t += step) {
                if (Number.isFinite(points.get(i))) price = points.get(i);
                if (price !== undefined && t >= start && t < end) found.push({ t, step, price, currency });
            }
        }
    }
    if (!found.length) return null;
    // Si llegan cuartos de hora y horas para el mismo día, mandan los cuartos.
    const step = Math.min(...found.map((p) => p.step));
    const byTime = new Map(found.filter((p) => p.step === step).map((p) => [p.t, p]));
    const periods = [...byTime.values()].sort((a, b) => a.t - b.t);
    return {
        currency: periods[0].currency,
        resolution_minutes: step / 60_000,
        periods: periods.map((p) => ({ start: new Date(p.t).toISOString(), price_mwh: p.price })),
    };
}

/**
 * Precio vigente y a +1 h / +6 h sobre los periodos de un día. Sólo en EUR: en otra
 * moneda devuelve null antes que comparar contra umbrales en euros. Puro.
 */
function currentPrices({ currency, periods, resolution_minutes: minutes }, now = Date.now()) {
    const at = (t) => (currency === 'EUR'
        ? periods.find((p) => t >= Date.parse(p.start) && t < Date.parse(p.start) + minutes * 60_000)?.price_mwh ?? null
        : null);
    return { price_eur_mwh: at(now), in_1h: at(now + 3_600_000), in_6h: at(now + 6 * 3_600_000) };
}

const stamp = (ms) => new Date(ms).toISOString().replace(/[-:T]/g, '').slice(0, 12);

let httpGet = (url, options) => axios.get(url, options);
const cache = new Map();

async function getDayAhead(zone, date = today()) {
    const eic = Object.hasOwn(ZONES, zone) ? ZONES[zone] : null;
    if (!eic) throw fail(404, 'ZONE_NOT_SUPPORTED', `Unsupported bidding zone: ${String(zone).slice(0, 10)}`);
    const token = process.env.ENTSOE_API_TOKEN;
    if (!token) throw fail(503, 'ENTSOE_NOT_CONFIGURED', 'European market prices are not configured');

    const key = `${zone}:${date}`;
    const hit = cache.get(key);
    if (hit && Date.now() - hit.at < TTL_MS) return hit.data;

    const day = marketDay(date);
    let xml;
    try {
        ({ data: xml } = await httpGet(BASE_URL, {
            timeout: TIMEOUT_MS, responseType: 'text', maxContentLength: 2_000_000,
            params: {
                securityToken: token, documentType: 'A44', in_Domain: eic, out_Domain: eic,
                periodStart: stamp(day.start), periodEnd: stamp(day.end),
            },
        }));
    } catch (e) {
        throw fail(502, 'ENTSOE_UNAVAILABLE', `ENTSO-E request failed (${e.response?.status || e.code || 'network'})`);
    }

    const parsed = parsePrices(xml, day);
    if (!parsed) throw fail(404, 'NO_PRICES', `No day-ahead prices published for ${zone} on ${date}`);

    const prices = parsed.periods.map((p) => p.price_mwh);
    const data = {
        zone, date, source: 'ENTSO-E Transparency Platform', market_timezone: MARKET_TZ, ...parsed,
        min_mwh: Math.min(...prices),
        max_mwh: Math.max(...prices),
        avg_mwh: Number((prices.reduce((a, b) => a + b, 0) / prices.length).toFixed(2)),
    };
    if (cache.size > 500) cache.clear();
    cache.set(key, { at: Date.now(), data });
    return data;
}

module.exports = {
    ZONES, marketDay, parsePrices, currentPrices, getDayAhead,
    _setHttpGet: (f) => { httpGet = f; cache.clear(); },
};
