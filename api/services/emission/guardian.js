'use strict';

/**
 * emission/guardian — lo que el SuperAdmin puede hacer con BEZEmissionController desde el panel.
 *
 *   pausar({ motivo, actor })              el guardián pausa el token (firma KMS, Polygon)
 *   cancelar({ id, motivo, actor })        el guardián veta una emisión o migración anunciada
 *   calldataSafe({ accion, …, actor })     prepara la transacción que firmará el Safe (no la envía)
 *   historial()                            últimas acciones registradas
 *
 * Pausar y vetar solo protegen: no mueven BEZ ni levantan topes. Por eso basta un SuperAdmin con un
 * motivo escrito, igual que subir el kill switch. Reanudar, emitir, cambiar de guardián o sacar la
 * propiedad son del Safe: aquí solo se prepara el calldata y se registra quién lo pidió.
 * Cada acción queda en emission_guardian_actions (solo inserción) antes de enviarse.
 */

const { ethers } = require('ethers');
const emissionCfg = require('../../config/emission');
const { leerEstado, iface, CONTROLLER_ABI, TOKEN_ABI } = require('./state');
const { crearFirmante } = require('./guardianSigner');

class GuardianError extends Error {
    constructor(code, status, message) { super(message); this.code = code; this.status = status; }
}

const ESPERA_CONFIRMACION_MS = 60_000;

function deps(d = {}) {
    return {
        cfg: d.cfg || emissionCfg.leer(),
        provider: d.provider || require('../contractService').getProvider(),
        db: d.db || require('../../db/pool'),
        kms: d.kms || null,
        ...d,
    };
}

function exigirMotivo(motivo) {
    if (typeof motivo !== 'string' || motivo.trim().length < 10 || motivo.length > 500) {
        throw new GuardianError('MOTIVO_OBLIGATORIO', 400, 'Escribe el motivo (entre 10 y 500 caracteres)');
    }
    return motivo.trim();
}

function exigirControlador(cfg) {
    if (!cfg.controller) throw new GuardianError('CONTROLADOR_SIN_DESPLEGAR', 503, 'BEZEmissionController no está desplegado (EMISSION_CONTROLLER_ADDRESS)');
}

async function registrar(db, fila) {
    const { rows } = await db.query(
        `INSERT INTO emission_guardian_actions (accion, operacion_id, detalle, motivo, actor, controlador, estado)
         VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`,
        [fila.accion, fila.operacionId ?? null, JSON.stringify(fila.detalle || {}), fila.motivo, fila.actor, fila.controlador, fila.estado]);
    return rows[0].id;
}

const actualizar = (db, id, estado, { txHash = null, error = null } = {}) => db.query(
    `UPDATE emission_guardian_actions SET estado = $2, tx_hash = COALESCE($3, tx_hash), error = $4, updated_at = NOW() WHERE id = $1`,
    [id, estado, txHash, error ? String(error).slice(0, 500) : null]);

/** Comprobaciones comunes antes de que el guardián firme: es el guardián en cadena y tiene gas. */
async function firmanteListo(d) {
    exigirControlador(d.cfg);
    let firmante;
    try { firmante = crearFirmante({ cfg: d.cfg, provider: d.provider, kms: d.kms }); } catch (e) {
        throw new GuardianError(e.code || 'GUARDIAN_NO_CONFIGURADO', 503, e.message);
    }
    const direccion = await firmante.getAddress();
    const c = new ethers.Contract(d.cfg.controller, CONTROLLER_ABI, d.provider);
    const [enCadena, saldo] = await Promise.all([c.guardian(), d.provider.getBalance(direccion)]);
    if (enCadena.toLowerCase() !== direccion.toLowerCase()) {
        throw new GuardianError('GUARDIAN_NO_COINCIDE', 409, `La clave KMS (${direccion}) no es el guardián del controlador (${enCadena})`);
    }
    if (d.cfg.guardian && d.cfg.guardian.toLowerCase() !== direccion.toLowerCase()) {
        throw new GuardianError('GUARDIAN_NO_COINCIDE', 409, 'La clave KMS no es la de EMISSION_GUARDIAN_ADDRESS');
    }
    if (saldo < BigInt(emissionCfg.GUARDIAN_MIN_POL_WEI)) {
        throw new GuardianError('GUARDIAN_SIN_GAS', 503, `El guardián tiene ${ethers.formatEther(saldo)} POL: hace falta al menos 0,1 para firmar`);
    }
    return { firmante, contrato: c.connect(firmante) };
}

async function enviar(d, id, envio) {
    let tx;
    try {
        tx = await envio();
    } catch (e) {
        await actualizar(d.db, id, 'fallida', { error: e.shortMessage || e.message });
        throw new GuardianError('TX_FALLIDA', 502, `No se pudo enviar: ${e.shortMessage || e.message}`);
    }
    await actualizar(d.db, id, 'enviada', { txHash: tx.hash });
    let estado = 'enviada';
    try {
        const r = await tx.wait(1, ESPERA_CONFIRMACION_MS);
        estado = r && r.status === 1 ? 'confirmada' : 'fallida';
        await actualizar(d.db, id, estado, { error: estado === 'fallida' ? 'revertida en cadena' : null });
    } catch {
        // Sin confirmación en 60 s: queda «enviada» con su hash; el panel la muestra para comprobarla.
    }
    return { id, txHash: tx.hash, estado };
}

async function pausar({ motivo, actor }, dd = {}) {
    const d = deps(dd);
    const m = exigirMotivo(motivo);
    exigirControlador(d.cfg);
    const token = new ethers.Contract(d.cfg.token, TOKEN_ABI, d.provider);
    if (await token.paused()) throw new GuardianError('YA_EN_PAUSA', 409, 'El token ya está en pausa');
    const { contrato } = await firmanteListo(d);
    const id = await registrar(d.db, { accion: 'pausar', motivo: m, actor, controlador: d.cfg.controller, estado: 'enviando' });
    return enviar(d, id, () => contrato.pause());
}

async function cancelar({ id: opId, motivo, actor }, dd = {}) {
    const d = deps(dd);
    const m = exigirMotivo(motivo);
    exigirControlador(d.cfg);
    if (!Number.isSafeInteger(Number(opId)) || Number(opId) < 1) throw new GuardianError('OPERACION_INVALIDA', 400, 'Identificador de operación no válido');
    const c = new ethers.Contract(d.cfg.controller, CONTROLLER_ABI, d.provider);
    const op = await c.operations(opId);
    const tipo = Number(op.kind);
    if (tipo === 0) throw new GuardianError('OPERACION_INEXISTENTE', 404, `No hay ninguna operación ${opId} pendiente`);
    if (tipo === 2) throw new GuardianError('NO_VETABLE', 409, 'Un cambio de guardián solo lo cancela el Safe');
    const { contrato } = await firmanteListo(d);
    const detalle = { tipo: tipo === 1 ? 'emision' : 'migracion', destino: op.target, cantidad: op.amount.toString() };
    const id = await registrar(d.db, { accion: 'cancelar', operacionId: Number(opId), detalle, motivo: m, actor, controlador: d.cfg.controller, estado: 'enviando' });
    return enviar(d, id, () => contrato.cancel(opId));
}

/**
 * Transacción para el Safe (admin del controlador). Se valida contra el estado en cadena para no
 * preparar algo que el contrato rechazaría. No se envía: se firma en la interfaz del Safe.
 */
async function calldataSafe({ accion, destino, cantidadBez, id: opId, motivo, actor }, dd = {}) {
    const d = deps(dd);
    const m = exigirMotivo(motivo);
    exigirControlador(d.cfg);
    const estado = await leerEstado({ provider: d.provider, cfg: d.cfg });
    const c = estado.controlador;
    if (!c) throw new GuardianError('SIN_LECTURA', 502, 'No se pudo leer el controlador');
    const dir = (v, campo) => {
        try { return ethers.getAddress(v); } catch { throw new GuardianError('DIRECCION_INVALIDA', 400, `${campo} no es una dirección válida`); }
    };
    const idValido = () => {
        if (!c.pendientes.some((p) => p.id === Number(opId))) throw new GuardianError('OPERACION_INEXISTENTE', 404, `No hay ninguna operación ${opId} pendiente`);
        return Number(opId);
    };
    let data; let descripcion; const detalle = {};
    switch (accion) {
        case 'reanudar':
            if (estado.token.pausado !== true) throw new GuardianError('NO_EN_PAUSA', 409, 'El token no está en pausa');
            data = iface.encodeFunctionData('unpause', []);
            descripcion = 'Reanudar las transferencias de BEZ';
            break;
        case 'anunciar_emision': {
            const to = dir(destino, 'destino');
            if (typeof cantidadBez !== 'string' || !/^[1-9][0-9]*$/.test(cantidadBez)) throw new GuardianError('CANTIDAD_INVALIDA', 400, 'La cantidad va en BEZ enteros, como texto');
            const wei = BigInt(cantidadBez) * 10n ** 18n;
            if (wei > BigInt(c.windowCap)) throw new GuardianError('TOPE_VENTANA', 422, 'Supera el tope por ventana');
            if (wei > BigInt(c.restanteAcumulado)) throw new GuardianError('TOPE_ACUMULADO', 422, 'Supera lo que queda del tope acumulado');
            if (to.toLowerCase() === d.cfg.controller.toLowerCase()) throw new GuardianError('DIRECCION_INVALIDA', 400, 'El destino no puede ser el controlador');
            data = iface.encodeFunctionData('scheduleMint', [to, wei]);
            descripcion = `Anunciar la emisión de ${cantidadBez} BEZ a ${to}; ejecutable en ${c.mintDelay / 3600} h`;
            Object.assign(detalle, { destino: to, cantidad: wei.toString() });
            break;
        }
        case 'ejecutar': {
            const n = idValido();
            const p = c.pendientes.find((x) => x.id === n);
            if (p.estado !== 'ejecutable') throw new GuardianError('NO_EJECUTABLE', 409, `La operación ${n} está «${p.estado}»`);
            data = iface.encodeFunctionData('execute', [n]);
            descripcion = `Ejecutar la operación ${n} (${p.tipo})`;
            Object.assign(detalle, { operacion: p });
            break;
        }
        case 'cancelar': {
            const n = idValido();
            data = iface.encodeFunctionData('cancel', [n]);
            descripcion = `Cancelar la operación ${n}`;
            break;
        }
        case 'anunciar_guardian': {
            const g = dir(destino, 'guardián');
            if (emissionCfg.PROHIBIDAS_COMO_GUARDIAN.includes(g.toLowerCase())) throw new GuardianError('GUARDIAN_PROHIBIDO', 422, 'El guardián no puede ser el Safe, una de sus propietarias ni el firmante del paymaster');
            data = iface.encodeFunctionData('scheduleGuardian', [g]);
            descripcion = `Anunciar el cambio de guardián a ${g}; efectivo en ${c.mintDelay / 3600} h`;
            Object.assign(detalle, { destino: g });
            break;
        }
        case 'anunciar_migracion': {
            const o = dir(destino, 'owner nuevo');
            data = iface.encodeFunctionData('scheduleMigration', [o]);
            descripcion = `Anunciar que la propiedad del token pase a ${o} en ${c.migrationDelay / 86400} días. LEVANTA LOS TOPES DE EMISIÓN`;
            Object.assign(detalle, { destino: o });
            break;
        }
        default:
            throw new GuardianError('ACCION_DESCONOCIDA', 400, 'Acción no válida');
    }
    const fila = await registrar(d.db, {
        accion: 'calldata_safe', operacionId: opId ? Number(opId) : null, detalle: { accion, ...detalle },
        motivo: m, actor, controlador: d.cfg.controller, estado: 'preparada',
    });
    return {
        id: fila, safe: d.cfg.admin, chainId: d.cfg.chainId,
        transaccion: { to: d.cfg.controller, value: '0', data },
        descripcion,
        aviso: 'La API no firma como Safe. Pega esta transacción en la interfaz del Safe; la firman sus propietarias.',
    };
}

async function historial(dd = {}) {
    const d = deps(dd);
    const { rows } = await d.db.query(
        `SELECT id, accion, operacion_id, detalle, motivo, actor, estado, tx_hash, error, created_at, updated_at
           FROM emission_guardian_actions ORDER BY created_at DESC LIMIT 50`);
    return rows;
}

module.exports = { pausar, cancelar, calldataSafe, historial, GuardianError };
