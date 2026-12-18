'use strict';

/**
 * services/tokenomics/stress.js — escenarios de estrés de BEZ (fase 4).
 *
 * Funciones puras: reciben una foto de la cadena (oferta, saldos por rol, reservas
 * del pool) y unos supuestos, y devuelven cifras. Nada aquí lee la cadena ni firma:
 * la foto la toma scripts/tokenomics-stress.js en solo lectura.
 *
 * Unidades: BEZ en wei (BigInt, 18 decimales); USD del pool en la unidad mínima del
 * stablecoin (BigInt, `decimalesUsd`). Los resultados de presentación van en Number.
 * Todo resultado que dependa de un supuesto lo dice en `supuestos`.
 */

const WEI = 10n ** 18n;

const aNum = (wei, dec = 18) => Number(wei) / 10 ** dec;

/**
 * Venta de `venta` BEZ en un pool de producto constante (Uniswap V2), con comisión.
 * Devuelve lo que se recibe y cuánto cae el precio marginal.
 */
function ventaEnAmm({ reservaBez, reservaUsd, venta, feeBps = 30n, decimalesUsd = 6 }) {
    const x = BigInt(reservaBez);
    const y = BigInt(reservaUsd);
    const dx = BigInt(venta);
    if (x <= 0n || y <= 0n) return { usdObtenido: 0, precioAntes: 0, precioDespues: 0, caidaPct: 100, sinLiquidez: true };
    const dxConFee = dx * (10_000n - BigInt(feeBps));
    const dy = (dxConFee * y) / (x * 10_000n + dxConFee);
    const precio = (yy, xx) => (aNum(yy, decimalesUsd) / aNum(xx));
    const antes = precio(y, x);
    const despues = precio(y - dy, x + dx);
    return {
        usdObtenido: aNum(dy, decimalesUsd),
        precioAntes: antes,
        precioDespues: despues,
        caidaPct: antes > 0 ? (1 - despues / antes) * 100 : 100,
        sinLiquidez: false,
    };
}

/**
 * Profundidad que necesita un pool V2 para que vender `venta` BEZ no baje el precio
 * más de `caidaMaxPct`. En producto constante p'/p = (x / (x+Δx))², luego
 * x ≥ Δx·√(1−d) / (1−√(1−d)). La parte en USD es x·precio (pool equilibrado).
 */
function liquidezParaVenta({ venta, precioUsd, caidaMaxPct }) {
    const d = caidaMaxPct / 100;
    if (!(d > 0 && d < 1)) throw new Error('caidaMaxPct debe estar entre 0 y 100 (sin incluir)');
    const r = Math.sqrt(1 - d);
    const bez = aNum(BigInt(venta)) * r / (1 - r);
    return { bezEnPool: bez, usdEnPool: bez * precioUsd, totalUsd: 2 * bez * precioUsd };
}

/** Reparto de la oferta: porcentaje por titular, mayor titular e índice HHI (0–10.000). */
function concentracion(saldos, oferta) {
    const total = BigInt(oferta);
    const filas = Object.entries(saldos).map(([rol, s]) => ({
        rol, pct: total > 0n ? Number((BigInt(s) * 1_000_000n) / total) / 10_000 : 0,
    }));
    const resto = 100 - filas.reduce((a, f) => a + f.pct, 0);
    if (resto > 0.0001) filas.push({ rol: 'resto', pct: resto });
    filas.sort((a, b) => b.pct - a.pct);
    const hhi = filas.reduce((a, f) => a + f.pct * f.pct, 0);
    return { filas, mayor: filas[0], hhi: Math.round(hhi) };
}

/** Dilución de quien no recibe nada en una emisión de `nueva` sobre `oferta`. */
function dilucionPct(oferta, nueva) {
    const o = BigInt(oferta);
    const n = BigInt(nueva);
    return Number((n * 1_000_000n) / (o + n)) / 10_000;
}

/** Meses que cubre un saldo de BEZ entregando `ventasUsdMes` al `precioUsd` fijo. */
function mesesDeEntrega({ saldo, precioUsd, ventasUsdMes }) {
    if (!(ventasUsdMes > 0)) return Infinity;
    return (aNum(BigInt(saldo)) * precioUsd) / ventasUsdMes;
}

/**
 * Batería de escenarios sobre una foto de la cadena.
 *   foto: { bloque, oferta, saldos: { safe, hotWallet, ... }, pool: { reservaBez, reservaUsd, decimalesUsd } }
 *   sup:  { precioUsd, ventasUsdMes, comisionBps, quemaBps, topeVentanaWei? }
 */
function escenarios(foto, sup) {
    const oferta = BigInt(foto.oferta);
    const out = [];
    const conc = concentracion(foto.saldos, oferta);

    out.push({
        id: 'E1', titulo: 'La Hot Wallet vende todo su saldo en el pool actual',
        ...ventaEnAmm({ ...foto.pool, venta: foto.saldos.hotWallet }),
        lectura: 'Mide si el pool puede absorber la venta del mayor saldo operativo.',
    });

    const un1M = 1_000_000n * WEI;
    const prof = liquidezParaVenta({ venta: un1M, precioUsd: sup.precioUsd, caidaMaxPct: 10 });
    out.push({
        id: 'E2', titulo: 'Liquidez para que vender 1.000.000 BEZ no mueva el precio más de un 10 %',
        ...prof,
        actualUsdEnPool: aNum(BigInt(foto.pool.reservaUsd), foto.pool.decimalesUsd),
        supuestos: { precioUsd: sup.precioUsd },
    });

    out.push({
        id: 'E3', titulo: 'Una sola firma del Safe acuña una cantidad igual a la oferta',
        dilucionPct: dilucionPct(oferta, oferta),
        lectura: 'BEZCoin.mint no tiene tope; con el Safe en 1 de 3 basta una clave.',
    });

    out.push({
        id: 'E4', titulo: 'Emisión máxima en 30 días con BEZEmissionController',
        dilucionPct: sup.topeVentanaWei ? dilucionPct(oferta, BigInt(sup.topeVentanaWei)) : null,
        estado: sup.topeVentanaWei ? 'ESTIMADO' : 'PENDIENTE: tope sin fijar',
    });

    out.push({
        id: 'E5', titulo: 'Meses que la Hot Wallet cubre la entrega de BEZ comprado con FIAT',
        meses: mesesDeEntrega({ saldo: foto.saldos.hotWallet, precioUsd: sup.precioUsd, ventasUsdMes: sup.ventasUsdMes }),
        supuestos: { precioUsd: sup.precioUsd, ventasUsdMes: sup.ventasUsdMes },
    });

    const volumenAnual = sup.ventasUsdMes * 12;
    const quemaBez = (volumenAnual * sup.quemaBps) / 10_000 / sup.precioUsd;
    out.push({
        id: 'E6', titulo: 'Quema anual si la comisión se ejecutase de verdad',
        quemaBezAnual: quemaBez,
        pctOferta: (quemaBez / aNum(oferta)) * 100,
        supuestos: { volumenUsdAnual: volumenAnual, quemaBps: sup.quemaBps, precioUsd: sup.precioUsd },
        lectura: 'Hoy no se quema nada: el reparto de la comisión es solo un cálculo (F2).',
    });

    return { bloque: foto.bloque, concentracion: conc, escenarios: out };
}

module.exports = { ventaEnAmm, liquidezParaVenta, concentracion, dilucionPct, mesesDeEntrega, escenarios };
