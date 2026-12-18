#!/usr/bin/env node
'use strict';

/**
 * scripts/vigia-cadena.js — vigilancia de solo lectura de BEZ, el Safe y (si está configurado) el paymaster.
 * No firma ni envía transacciones.
 *
 *   node scripts/vigia-cadena.js        POLYGON_RPC_URL opcional
 *
 * Paymaster (todas o ninguna): GAS_TANK_PAYMASTER, VIGIA_PAYMASTER_OWNER, VIGIA_PAYMASTER_SIGNER,
 * VIGIA_PAYMASTER_MAX_TOPE_POL, VIGIA_PAYMASTER_MAX_DEPOSITO_POL, VIGIA_PAYMASTER_MIN_DEPOSITO_POL.
 * Conciliador del Gas Tank: con el paymaster configurado y DATABASE_URL, lee gas_tank_chain_cursor (solo SELECT).
 * Emisión: con EMISSION_CONTROLLER_ADDRESS (y EMISSION_GUARDIAN_ADDRESS), avisa de emisiones, migraciones o
 * cambios de guardián anunciados en BEZEmissionController, y de topes o guardián distintos de los aprobados.
 *
 * Salida: JSON. Código 0 sin avisos · 1 avisos · 2 crítico · 3 no se pudo ejecutar.
 */

const { ethers } = require('ethers');
const { ESPERADO, evaluar, codigoSalida } = require('../services/chainWatch/evaluar');

const VARS_PM = ['VIGIA_PAYMASTER_OWNER', 'VIGIA_PAYMASTER_SIGNER', 'VIGIA_PAYMASTER_MAX_TOPE_POL', 'VIGIA_PAYMASTER_MAX_DEPOSITO_POL', 'VIGIA_PAYMASTER_MIN_DEPOSITO_POL'];

function configPaymaster(env) {
    if (!env.GAS_TANK_PAYMASTER) return null;
    const faltan = VARS_PM.filter((v) => !env[v]);
    if (faltan.length) throw new Error(`Vigilancia del paymaster incompleta, faltan: ${faltan.join(', ')}`);
    return {
        address: ethers.getAddress(env.GAS_TANK_PAYMASTER), owner: env.VIGIA_PAYMASTER_OWNER, signer: ethers.getAddress(env.VIGIA_PAYMASTER_SIGNER),
        maxTopePorOp: ethers.parseEther(env.VIGIA_PAYMASTER_MAX_TOPE_POL).toString(),
        maxDeposito: ethers.parseEther(env.VIGIA_PAYMASTER_MAX_DEPOSITO_POL).toString(),
        minDeposito: ethers.parseEther(env.VIGIA_PAYMASTER_MIN_DEPOSITO_POL).toString(),
    };
}

const leer = (p) => p.then((v) => v, () => null);

/** Atraso de cada cursor del conciliador, en segundos según el reloj de la base. null si no se pudo leer. */
async function leerConciliador(url) {
    const { Client } = require('pg');
    const c = new Client({ connectionString: url, connectionTimeoutMillis: 10_000, statement_timeout: 10_000 });
    try {
        await c.connect();
        const r = await c.query('SELECT name, EXTRACT(EPOCH FROM (now() - updated_at))::float AS "segundosAtraso" FROM gas_tank_chain_cursor');
        return { filas: r.rows };
    } catch { return null; } finally { await c.end().catch(() => {}); }
}

async function main(env = process.env) {
    const provider = new ethers.JsonRpcProvider(env.POLYGON_RPC_URL || 'https://polygon-bor-rpc.publicnode.com', 137, { staticNetwork: true });
    const bloque = await provider.getBlockNumber();
    const o = { blockTag: bloque };
    const token = new ethers.Contract(ESPERADO.token, ['function owner() view returns (address)', 'function totalSupply() view returns (uint256)', 'function paused() view returns (bool)'], provider);
    const safe = new ethers.Contract(ESPERADO.safe, ['function getThreshold() view returns (uint256)', 'function getOwners() view returns (address[])'], provider);
    const [owner, oferta, pausado, umbral, propietarios, hotWalletPol] = await Promise.all([
        leer(token.owner(o)), leer(token.totalSupply(o)), leer(token.paused(o)),
        leer(safe.getThreshold(o)), leer(safe.getOwners(o)), leer(provider.getBalance(ESPERADO.hotWallet, bloque)),
    ]);
    const foto = {
        bloque, owner, pausado,
        oferta: oferta === null ? null : oferta.toString(),
        umbral: umbral === null ? null : Number(umbral),
        propietarios: propietarios === null ? null : [...propietarios],
        hotWalletPol: hotWalletPol === null ? null : hotWalletPol.toString(),
    };
    const pm = configPaymaster(env);
    if (pm) {
        const c = new ethers.Contract(pm.address, ['function owner() view returns (address)', 'function isSigner(address) view returns (bool)', 'function paused() view returns (bool)', 'function maxCostPerOp() view returns (uint256)', 'function getDeposit() view returns (uint256)'], provider);
        const v = await Promise.all([leer(c.owner(o)), leer(c.isSigner(pm.signer, o)), leer(c.paused(o)), leer(c.maxCostPerOp(o)), leer(c.getDeposit(o))]);
        foto.paymaster = v.some((x) => x === null) ? null : { owner: v[0], firmanteValido: v[1], pausado: v[2], topePorOp: v[3].toString(), deposito: v[4].toString() };
    }
    if (pm && env.DATABASE_URL) foto.conciliador = await leerConciliador(env.DATABASE_URL);
    const avisos = evaluar(foto, ESPERADO, pm);
    if (env.EMISSION_CONTROLLER_ADDRESS) {
        const emision = require('../services/emission/state');
        const estado = await emision.leerEstado({ provider, cfg: require('../config/emission').leer(env) });
        foto.emision = estado;
        // El token y su pausa ya los vigila la parte de arriba.
        avisos.push(...emision.evaluar(estado, require('../config/emission').leer(env)).filter((a) => a.codigo !== 'TOKEN_EN_PAUSA'));
    }
    console.log(JSON.stringify({ foto, avisos }, null, 2));
    return codigoSalida(avisos);
}

if (require.main === module) {
    main().then((c) => process.exit(c), (e) => { console.error(`No se pudo vigilar: ${e.shortMessage || e.message}`); process.exit(3); });
}

module.exports = { configPaymaster, leerConciliador };
