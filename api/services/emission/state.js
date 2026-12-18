'use strict';

/**
 * emission/state — estado de BEZEmissionController y del token, y los avisos que se derivan.
 *
 *   leerEstado({ provider, cfg })  solo lectura en cadena (eth_call), en un mismo bloque
 *   evaluar(estado, cfg)           función pura: avisos con la forma del vigía de cadena
 *
 * Lo usan el panel SuperAdmin (routes/admin-emission.js), el endpoint público que lee OPERANT
 * (routes/emission.js) y scripts/vigia-cadena.js. Un dato sin leer es un aviso, nunca «todo bien».
 */

const { ethers } = require('ethers');
const { VENTANA_S, GRACIA_S } = require('../../config/emission');

const CONTROLLER_ABI = [
    'function token() view returns (address)',
    'function admin() view returns (address)',
    'function guardian() view returns (address)',
    'function windowCap() view returns (uint256)',
    'function lifetimeCap() view returns (uint256)',
    'function mintDelay() view returns (uint256)',
    'function migrationDelay() view returns (uint256)',
    'function start() view returns (uint256)',
    'function totalMinted() view returns (uint256)',
    'function operationCount() view returns (uint256)',
    'function currentWindow() view returns (uint256)',
    'function mintedInWindow(uint256) view returns (uint256)',
    'function operations(uint256) view returns (uint8 kind, address target, uint256 amount, uint64 readyAt)',
    'function pause()',
    'function unpause()',
    'function cancel(uint256 id)',
    'function execute(uint256 id)',
    'function scheduleMint(address to, uint256 amount) returns (uint256)',
    'function scheduleGuardian(address newGuardian) returns (uint256)',
    'function scheduleMigration(address newOwner) returns (uint256)',
];
const TOKEN_ABI = [
    'function owner() view returns (address)',
    'function paused() view returns (bool)',
    'function totalSupply() view returns (uint256)',
];

const TIPOS = { 1: 'emision', 2: 'cambio_guardian', 3: 'migracion' };
/** Operaciones que se revisan hacia atrás: las anteriores ya se ejecutaron, cancelaron o caducaron. */
const MAX_OPERACIONES = 50;

const iface = new ethers.Interface(CONTROLLER_ABI);
const min = (a) => String(a || '').toLowerCase();
const leer = (p) => p.then((v) => v, () => null);

function estadoOperacion(readyAt, ahora) {
    if (ahora < readyAt) return 'esperando';
    if (ahora <= readyAt + GRACIA_S) return 'ejecutable';
    return 'caducada';
}

async function leerEstado({ provider, cfg }) {
    const bloque = await provider.getBlock('latest');
    const o = { blockTag: bloque.number };
    const token = new ethers.Contract(cfg.token, TOKEN_ABI, provider);
    const [owner, pausado, oferta] = await Promise.all([leer(token.owner(o)), leer(token.paused(o)), leer(token.totalSupply(o))]);
    const base = {
        bloque: bloque.number, marcaTiempo: Number(bloque.timestamp),
        token: { direccion: cfg.token, owner, pausado, oferta: oferta === null ? null : oferta.toString() },
    };
    if (!cfg.controller) return { ...base, desplegado: false, controlador: null };

    const c = new ethers.Contract(cfg.controller, CONTROLLER_ABI, provider);
    const v = await Promise.all([
        c.token(o), c.admin(o), c.guardian(o), c.windowCap(o), c.lifetimeCap(o), c.mintDelay(o),
        c.migrationDelay(o), c.start(o), c.totalMinted(o), c.operationCount(o), c.currentWindow(o),
    ].map(leer));
    if (v.some((x) => x === null)) return { ...base, desplegado: true, controlador: null };
    const [tk, admin, guardian, windowCap, lifetimeCap, mintDelay, migrationDelay, start, totalMinted, count, ventana] = v;
    const emitidoVentana = await leer(c.mintedInWindow(ventana, o));

    const ultimos = [];
    for (let id = Number(count); id >= 1 && ultimos.length < MAX_OPERACIONES; id -= 1) ultimos.push(id);
    const ops = await Promise.all(ultimos.map((id) => leer(c.operations(id, o)).then((op) => ({ id, op }))));
    const pendientes = ops
        .filter(({ op }) => op && Number(op.kind) !== 0)
        .map(({ id, op }) => ({
            id,
            tipo: TIPOS[Number(op.kind)] || 'desconocido',
            destino: op.target,
            cantidad: op.amount.toString(),
            ejecutableDesde: Number(op.readyAt),
            caducaEn: Number(op.readyAt) + GRACIA_S,
            estado: estadoOperacion(Number(op.readyAt), Number(bloque.timestamp)),
        }))
        .sort((a, b) => a.id - b.id);

    const inicioVentana = Number(start) + Number(ventana) * VENTANA_S;
    return {
        ...base,
        desplegado: true,
        controlador: {
            direccion: cfg.controller, token: tk, admin, guardian,
            activo: owner !== null && min(owner) === min(cfg.controller),
            windowCap: windowCap.toString(), lifetimeCap: lifetimeCap.toString(),
            mintDelay: Number(mintDelay), migrationDelay: Number(migrationDelay),
            totalEmitido: totalMinted.toString(),
            restanteAcumulado: (lifetimeCap - totalMinted).toString(),
            ventana: {
                numero: Number(ventana), inicio: inicioVentana, fin: inicioVentana + VENTANA_S,
                emitido: emitidoVentana === null ? null : emitidoVentana.toString(),
                restante: emitidoVentana === null ? null : (windowCap - emitidoVentana).toString(),
            },
            operaciones: Number(count),
            pendientes,
        },
    };
}

/** Avisos { severidad: critica|alta|media|info, codigo, detalle }. */
function evaluar(estado, cfg) {
    const avisos = [];
    const avisar = (severidad, codigo, detalle) => avisos.push({ severidad, codigo, detalle });
    const t = estado.token || {};
    if (t.owner === null || t.pausado === null || t.oferta === null) avisar('critica', 'SIN_LECTURA', 'no se pudo leer el token');
    if (t.pausado === true) avisar('alta', 'TOKEN_EN_PAUSA', 'el token está en pausa: no se puede transferir BEZ');

    if (!estado.desplegado) {
        avisar('info', 'CONTROLADOR_SIN_DESPLEGAR', 'BEZEmissionController no está desplegado: el Safe puede emitir sin tope');
        return avisos;
    }
    const c = estado.controlador;
    if (!c) {
        avisar('critica', 'SIN_LECTURA', 'no se pudo leer el controlador de emisión');
        return avisos;
    }
    if (!c.activo) avisar('alta', 'CONTROLADOR_INACTIVO', `el owner del token es ${t.owner}, no el controlador: la emisión sigue sin tope`);
    if (min(c.token) !== min(cfg.token)) avisar('critica', 'CONTROLADOR_OTRO_TOKEN', `el controlador gobierna ${c.token}`);
    if (min(c.admin) !== min(cfg.admin)) avisar('critica', 'ADMIN_INESPERADO', `admin del controlador: ${c.admin}`);
    if (cfg.guardian && min(c.guardian) !== min(cfg.guardian)) avisar('critica', 'GUARDIAN_INESPERADO', `guardián en cadena: ${c.guardian}`);
    if (!cfg.guardian) avisar('media', 'GUARDIAN_SIN_CONFIGURAR', 'falta EMISSION_GUARDIAN_ADDRESS: no se puede comprobar el guardián');
    const tp = cfg.topes;
    if (c.windowCap !== tp.windowCapWei || c.lifetimeCap !== tp.lifetimeCapWei || c.mintDelay !== tp.mintDelayS || c.migrationDelay !== tp.migrationDelayS) {
        avisar('critica', 'TOPES_DISTINTOS', 'los topes del contrato no son los aprobados');
    }
    for (const p of c.pendientes) {
        const cuando = new Date(p.ejecutableDesde * 1000).toISOString();
        if (p.estado === 'caducada') continue;
        if (p.tipo === 'emision') avisar('alta', 'EMISION_ANUNCIADA', `operación ${p.id}: ${ethers.formatEther(p.cantidad)} BEZ a ${p.destino}, ejecutable desde ${cuando}`);
        else if (p.tipo === 'migracion') avisar('critica', 'MIGRACION_ANUNCIADA', `operación ${p.id}: la propiedad del token pasaría a ${p.destino} desde ${cuando}; levanta los topes`);
        else if (p.tipo === 'cambio_guardian') avisar('critica', 'CAMBIO_GUARDIAN_ANUNCIADO', `operación ${p.id}: guardián nuevo ${p.destino} desde ${cuando}`);
        else avisar('critica', 'OPERACION_DESCONOCIDA', `operación ${p.id}`);
    }
    if (c.ventana.emitido !== null && BigInt(c.ventana.emitido) * 5n >= BigInt(c.windowCap) * 4n) {
        avisar('media', 'CUPO_VENTANA_ALTO', `emitido el ${(Number(BigInt(c.ventana.emitido) * 1000n / BigInt(c.windowCap)) / 10)} % del tope de esta ventana`);
    }
    return avisos;
}

module.exports = { leerEstado, evaluar, estadoOperacion, iface, CONTROLLER_ABI, TOKEN_ABI, TIPOS };
