'use strict';

/**
 * Error estable de BEZ-Pay: la API lo devuelve como
 * { code, message, retryable, correlation_id } con su estado HTTP.
 */
class BezPayError extends Error {
    constructor(code, message, { status = 400, retryable = false, details } = {}) {
        super(message);
        this.name = 'BezPayError';
        this.code = code;
        this.status = status;
        this.retryable = retryable;
        this.details = details;
    }
}

/**
 * Error de un proveedor, ya clasificado por su adaptador:
 *   definitive=true  → el PSP rechazó la operación (no hubo ni habrá cargo);
 *   definitive=false → resultado desconocido (timeout, red, 5xx): NO reintentar a
 *                      ciegas ni marcar fallido, consultar primero.
 */
class ProviderError extends Error {
    constructor(message, { definitive, code = 'provider_error', status } = {}) {
        super(message);
        this.name = 'ProviderError';
        this.definitive = Boolean(definitive);
        this.code = code;
        this.status = status;
    }
}

module.exports = { BezPayError, ProviderError };
