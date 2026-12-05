'use strict';

/**
 * config/bridge-policy.js — política de puentes (fase 4, ADR-005).
 *
 * Por defecto NO hay puente. BEZ vive solo en Polygon (137). Una ruta entre cadenas
 * solo existe si figura en PUENTES_APROBADOS con las cinco piezas que exige la
 * política, y validarPuente() lo comprueba al cargar: una entrada incompleta hace
 * fallar el arranque y los tests (cierre por defecto).
 *
 *   casoDeNegocio   qué cliente o requisito lo pide, quién lo aprueba y cuándo
 *   modeloConfianza quién puede acuñar o liberar en destino y con qué umbral
 *   limites         tope por transferencia y por 24 h (en unidades base, string)
 *   pausa           quién pausa y en cuánto tiempo como máximo
 *   salida          cómo se recupera el usuario si el puente se cierra
 *
 * Añadir una entrada es una decisión de Yoel con auditoría del contrato del puente.
 */

const { getAddress } = require('ethers');

const MODELOS = Object.freeze(['canonico', 'validadores', 'optimista', 'zk']);

const PUENTES_APROBADOS = Object.freeze([]);

const esEnteroPositivo = (s) => typeof s === 'string' && /^[1-9][0-9]*$/.test(s);
const esFecha = (s) => typeof s === 'string' && !Number.isNaN(Date.parse(s));
const esTexto = (s, min = 1) => typeof s === 'string' && s.trim().length >= min;

/** Devuelve la lista de fallos de una entrada; vacía si es válida. */
function validarPuente(p) {
    const f = [];
    if (!p || typeof p !== 'object') return ['entrada no es un objeto'];
    if (!esTexto(p.id)) f.push('id');
    if (!Number.isInteger(p.desde) || !Number.isInteger(p.hasta) || p.desde === p.hasta) f.push('desde/hasta');
    for (const k of ['contratoOrigen', 'contratoDestino', 'token']) {
        try { getAddress(p[k]); } catch { f.push(k); }
    }
    const c = p.casoDeNegocio || {};
    if (!esTexto(c.motivo, 20) || !esTexto(c.aprobadoPor) || !esFecha(c.fecha)) f.push('casoDeNegocio');
    const m = p.modeloConfianza || {};
    if (!MODELOS.includes(m.tipo)) f.push('modeloConfianza.tipo');
    if (m.tipo === 'validadores' && !(Number.isInteger(m.umbral) && Number.isInteger(m.firmantes) && m.umbral >= 2 && m.umbral <= m.firmantes)) {
        f.push('modeloConfianza.umbral');
    }
    if (!esTexto(m.auditoria)) f.push('modeloConfianza.auditoria');
    const l = p.limites || {};
    if (!esEnteroPositivo(l.maxPorTransferencia) || !esEnteroPositivo(l.maxPor24h)
        || BigInt(l.maxPorTransferencia || 0) > BigInt(l.maxPor24h || 0)) f.push('limites');
    const pa = p.pausa || {};
    try { getAddress(pa.guardian); } catch { f.push('pausa.guardian'); }
    if (!(Number.isInteger(pa.minutosMax) && pa.minutosMax > 0 && pa.minutosMax <= 60)) f.push('pausa.minutosMax');
    const s = p.salida || {};
    if (!esTexto(s.procedimiento, 20) || !(Number.isInteger(s.diasMax) && s.diasMax > 0)) f.push('salida');
    return f;
}

function comprobarLista(lista) {
    const ids = new Set();
    for (const p of lista) {
        const fallos = validarPuente(p);
        if (fallos.length) throw new Error(`Puente «${p && p.id}» no cumple la política: ${fallos.join(', ')}`);
        if (ids.has(p.id)) throw new Error(`Puente duplicado: ${p.id}`);
        ids.add(p.id);
    }
    return lista;
}

comprobarLista(PUENTES_APROBADOS);

/** La ruta aprobada entre dos cadenas para un token, o null. */
function rutaAprobada(desde, hasta, token, lista = PUENTES_APROBADOS) {
    let t;
    try { t = getAddress(token); } catch { return null; }
    return lista.find((p) => p.desde === Number(desde) && p.hasta === Number(hasta) && getAddress(p.token) === t) || null;
}

module.exports = { PUENTES_APROBADOS, MODELOS, validarPuente, comprobarLista, rutaAprobada };
