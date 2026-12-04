'use strict';

/**
 * Máquina de estados normalizada de BEZ-Pay (intenciones e intentos).
 *
 * Las notificaciones de los PSP llegan duplicadas, tarde y fuera de orden. La regla
 * es: una transición no prevista NO se aplica. Para un webhook eso significa
 * «ignorar» (el estado más avanzado ya está guardado); para una orden de la API,
 * un error 409.
 *
 * 'unknown' es un estado de pleno derecho: timeout o respuesta inconclusa. Sale de
 * él sólo lo que diga una consulta autenticada al proveedor; nunca pasa solo a
 * 'failed' ni justifica crear otro cargo.
 */

const STATES = Object.freeze([
    'created', 'requires_action', 'processing', 'authorized',
    'succeeded', 'failed', 'cancelled', 'expired',
    'partially_refunded', 'refunded', 'disputed', 'unknown',
]);

const PRE_PAYMENT = ['requires_action', 'processing', 'authorized', 'succeeded', 'failed', 'cancelled', 'expired', 'unknown'];

const TRANSITIONS = Object.freeze({
    created: PRE_PAYMENT,
    requires_action: PRE_PAYMENT.filter((s) => s !== 'requires_action'),
    processing: ['authorized', 'succeeded', 'failed', 'cancelled', 'expired', 'unknown'],
    authorized: ['succeeded', 'failed', 'cancelled', 'expired', 'unknown'],
    unknown: ['requires_action', 'processing', 'authorized', 'succeeded', 'failed', 'cancelled', 'expired'],
    succeeded: ['partially_refunded', 'refunded', 'disputed'],
    partially_refunded: ['refunded', 'disputed'],
    // Disputa ganada → vuelve a cobrado; perdida → devuelto.
    disputed: ['succeeded', 'partially_refunded', 'refunded'],
    failed: [],
    cancelled: [],
    expired: [],
    refunded: [],
});

const TERMINAL = Object.freeze(STATES.filter((s) => TRANSITIONS[s].length === 0));
/** Estados en los que el cobro está confirmado por el PSP. */
const PAID = Object.freeze(['succeeded', 'partially_refunded', 'refunded', 'disputed']);

function isState(s) {
    return STATES.includes(s);
}

function canTransition(from, to) {
    if (!isState(from) || !isState(to)) return false;
    return TRANSITIONS[from].includes(to);
}

/**
 * Decide qué hacer al recibir un estado nuevo.
 * @returns {'noop'|'apply'|'reject'}
 */
function decide(from, to) {
    if (from === to) return 'noop';
    return canTransition(from, to) ? 'apply' : 'reject';
}

module.exports = { STATES, TRANSITIONS, TERMINAL, PAID, isState, canTransition, decide };
