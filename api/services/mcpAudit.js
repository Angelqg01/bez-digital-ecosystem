'use strict';

/**
 * services/mcpAudit.js — registro de seguridad de cada llamada a una herramienta MCP.
 *
 * Distinto de la telemetría (services/telemetryPipeline.js), que mejora el producto y
 * respeta la oposición del cliente: esto es el rastro de quién pidió qué, y se escribe
 * siempre. Por minimización no guarda los argumentos, solo su sha256 canónico: basta para
 * demostrar que una llamada concreta ocurrió (quien tenga los argumentos los rehashea)
 * sin custodiar importes, direcciones ni datos de ERP.
 *
 * Nunca bloquea la respuesta: si la base falla se registra en el log y se sigue.
 * La tabla es de solo inserción (migración 089).
 */

const crypto = require('crypto');
const { query } = require('../db/pool');
const logger = require('../utils/logger');

const RESULTADOS = { ok: 'ok', denegado: 'denegado', error: 'error', error_servidor: 'error' };

function canonico(v) {
    if (v === undefined || v === null || typeof v !== 'object') return JSON.stringify(v ?? null);
    if (Array.isArray(v)) return `[${v.map(canonico).join(',')}]`;
    return `{${Object.keys(v).filter((k) => v[k] !== undefined).sort().map((k) => `${JSON.stringify(k)}:${canonico(v[k])}`).join(',')}}`;
}

function hashArgs(args) {
    return crypto.createHash('sha256').update(canonico(args || {})).digest('hex');
}

function registrar({ app, tool, scope = null, nivelRiesgo = 0, resultado, codigoError = null, args, latenciaMs = null }) {
    const estado = RESULTADOS[resultado];
    if (!app?.id || !tool || !estado) return Promise.resolve(false);
    return query(
        `INSERT INTO mcp_tool_audit (app_id, auth, tool, scope, nivel_riesgo, resultado, codigo_error, args_sha256, latencia_ms)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
        [app.id, app.viaOAuth ? 'oauth' : 'api_key', tool, scope, nivelRiesgo || 0, estado,
            codigoError ? String(codigoError).slice(0, 80) : null, hashArgs(args),
            latenciaMs == null ? null : Math.round(latenciaMs)],
    ).then(() => true).catch((err) => {
        logger.error({ appId: app.id, tool, error: err.message }, 'No se pudo escribir la auditoría MCP');
        return false;
    });
}

module.exports = { registrar, hashArgs, canonico };
