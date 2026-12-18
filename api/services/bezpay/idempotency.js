'use strict';

/**
 * Idempotencia de la API de BEZ-Pay (cabecera Idempotency-Key).
 *
 *   misma clave + misma petición     → la misma respuesta, sin volver a ejecutar
 *   misma clave + petición distinta  → 409 idempotency_key_reused
 *   misma clave con la primera aún en curso → 409 idempotency_in_progress (retryable)
 *
 * La garantía está en la base (clave primaria org+endpoint+clave), no en memoria:
 * dos peticiones simultáneas con la misma clave no pueden ejecutar las dos.
 */

const crypto = require('crypto');
const { BezPayError } = require('./errors');

const KEY_RE = /^[A-Za-z0-9_\-:.]{8,120}$/;

function stableStringify(value) {
    if (value === null || typeof value !== 'object') return JSON.stringify(value);
    if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
    return `{${Object.keys(value).sort().filter((k) => value[k] !== undefined)
        .map((k) => `${JSON.stringify(k)}:${stableStringify(value[k])}`).join(',')}}`;
}

function hashRequest(body) {
    return crypto.createHash('sha256').update(stableStringify(body ?? {})).digest('hex');
}

function validateKey(key) {
    if (!key) throw new BezPayError('idempotency_key_required', 'Falta la cabecera Idempotency-Key', { status: 400 });
    if (!KEY_RE.test(key)) throw new BezPayError('invalid_idempotency_key', 'Idempotency-Key: 8-120 caracteres [A-Za-z0-9_-:.]', { status: 400 });
    return key;
}

/**
 * Reserva la clave. Devuelve { state: 'new' } si esta petición debe ejecutarse, o
 * { state: 'replay', status, body } con la respuesta guardada.
 */
async function begin({ organizationId, endpoint, key, requestHash }, query) {
    const ins = await query(
        `INSERT INTO bezpay_idempotency_keys (organization_id, endpoint, idempotency_key, request_hash)
         VALUES ($1, $2, $3, $4)
         ON CONFLICT DO NOTHING
         RETURNING idempotency_key`,
        [organizationId, endpoint, key, requestHash]
    );
    if (ins.rows.length) return { state: 'new' };

    const { rows } = await query(
        `SELECT request_hash, status, response_status, response_body
         FROM bezpay_idempotency_keys
         WHERE organization_id = $1 AND endpoint = $2 AND idempotency_key = $3`,
        [organizationId, endpoint, key]
    );
    const row = rows[0];
    if (!row) {
        // Se borró entre el INSERT y el SELECT (la primera falló): que el cliente reintente.
        throw new BezPayError('idempotency_in_progress', 'Petición con esta clave en curso; reintenta', { status: 409, retryable: true });
    }
    if (row.request_hash !== requestHash) {
        throw new BezPayError('idempotency_key_reused', 'Esta Idempotency-Key ya se usó con otra petición', { status: 409 });
    }
    if (row.status !== 'completed') {
        throw new BezPayError('idempotency_in_progress', 'Petición con esta clave en curso; reintenta', { status: 409, retryable: true });
    }
    return { state: 'replay', status: row.response_status, body: row.response_body };
}

async function complete({ organizationId, endpoint, key }, status, body, query) {
    await query(
        `UPDATE bezpay_idempotency_keys
         SET status = 'completed', response_status = $4, response_body = $5
         WHERE organization_id = $1 AND endpoint = $2 AND idempotency_key = $3`,
        [organizationId, endpoint, key, status, JSON.stringify(body)]
    );
}

/** La petición falló antes de producir efectos: liberar la clave para poder reintentar. */
async function abandon({ organizationId, endpoint, key }, query) {
    await query(
        `DELETE FROM bezpay_idempotency_keys
         WHERE organization_id = $1 AND endpoint = $2 AND idempotency_key = $3 AND status = 'in_progress'`,
        [organizationId, endpoint, key]
    );
}

module.exports = { begin, complete, abandon, hashRequest, stableStringify, validateKey };
