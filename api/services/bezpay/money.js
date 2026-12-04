'use strict';

/**
 * Importes de BEZ-Pay: siempre enteros en unidades menores de una moneda ISO 4217.
 * Nunca float. Las monedas admitidas son una lista cerrada: añadir una exige saber
 * sus decimales y que el PSP la acepte para el comercio.
 */
const { BezPayError } = require('./errors');

// Decimales por moneda. Sólo las que el MVP (España/EEE) necesita.
const EXPONENT = Object.freeze({ EUR: 2, USD: 2, GBP: 2, CHF: 2, SEK: 2, DKK: 2, NOK: 2, PLN: 2 });

// Tope por pago: 1.000.000,00 en la moneda. Configurable a la baja.
const MAX_AMOUNT_MINOR = Number(process.env.BEZPAY_MAX_AMOUNT_MINOR) || 100_000_000;
// Mínimo de Stripe para EUR/USD (0,50).
const MIN_AMOUNT_MINOR = 50;

function normalizeCurrency(currency) {
    const c = String(currency || '').trim().toUpperCase();
    if (!Object.prototype.hasOwnProperty.call(EXPONENT, c)) {
        throw new BezPayError('unsupported_currency', `Moneda no admitida: ${currency}`, { status: 422 });
    }
    return c;
}

/** `min` permite importes menores al mínimo de cobro (p. ej. una devolución de 0,10). */
function validateAmountMinor(amountMinor, { min = MIN_AMOUNT_MINOR } = {}) {
    const n = typeof amountMinor === 'string' && /^\d+$/.test(amountMinor) ? Number(amountMinor) : amountMinor;
    if (!Number.isSafeInteger(n) || n <= 0) {
        throw new BezPayError('invalid_amount', 'amountMinor debe ser un entero positivo en unidades menores', { status: 422 });
    }
    if (n < min) {
        throw new BezPayError('amount_too_small', `Importe mínimo: ${min} unidades menores`, { status: 422 });
    }
    if (n > MAX_AMOUNT_MINOR) {
        throw new BezPayError('amount_too_large', `Importe máximo: ${MAX_AMOUNT_MINOR} unidades menores`, { status: 422 });
    }
    return n;
}

/** Comisión de plataforma en puntos básicos, redondeada hacia abajo (a favor del comercio). */
function feeFromBps(amountMinor, bps) {
    const b = Number(bps) || 0;
    if (!Number.isInteger(b) || b < 0 || b > 10_000) throw new Error(`bps inválidos: ${bps}`);
    return Math.floor((amountMinor * b) / 10_000);
}

module.exports = { EXPONENT, MAX_AMOUNT_MINOR, MIN_AMOUNT_MINOR, normalizeCurrency, validateAmountMinor, feeFromBps };
