#!/usr/bin/env node
'use strict';

/**
 * scripts/tokenomics-stress.js — foto de BEZ en Polygon y escenarios de estrés (fase 4).
 *
 * Solo lectura: eth_call contra POLYGON_RPC_URL (o el nodo público). No firma nada.
 *
 *   node scripts/tokenomics-stress.js [--ventas-usd-mes 10000] [--tope-ventana-bez 30000000] [--bloque N]
 *
 * Imprime JSON con la foto (bloque, oferta, owner, saldos, pool) y los escenarios.
 */

const { ethers } = require('ethers');
const { precioUsd } = require('../config/bez-price');
const { TOKENOMICS_FEE } = require('../config/tokenomics');
const { escenarios } = require('../services/tokenomics/stress');

const BEZ = '0xEcBa873B534C54DE2B62acDE232ADCa4369f11A8';
const TITULARES = {
    safe: '0x3EfC42095E8503d41Ad8001328FC23388E00e8a3',
    hotWallet: '0x52Df82920CBAE522880dD7657e43d1A754eD044E',
    treasuryDao: '0x89c23890c742d710265dD61be789C71dC8999b12',
};
const QUICKSWAP_V2_FACTORY = '0x5757371414417b8C6CAad45bAeF941aBc7d3Ab32';
const USDC = '0x3c499c542cEF5E3811e1192ce70d8cC03d5c3359';

function arg(nombre, defecto) {
    const i = process.argv.indexOf(`--${nombre}`);
    return i > 0 ? process.argv[i + 1] : defecto;
}

async function main() {
    const provider = new ethers.JsonRpcProvider(process.env.POLYGON_RPC_URL || 'https://polygon-bor-rpc.publicnode.com', 137);
    const bloque = Number(arg('bloque', await provider.getBlockNumber()));
    const o = { blockTag: bloque };
    const token = new ethers.Contract(BEZ, [
        'function totalSupply() view returns (uint256)', 'function owner() view returns (address)',
        'function balanceOf(address) view returns (uint256)',
    ], provider);
    const factory = new ethers.Contract(QUICKSWAP_V2_FACTORY, ['function getPair(address,address) view returns (address)'], provider);

    const [oferta, owner, par] = await Promise.all([token.totalSupply(o), token.owner(o), factory.getPair(BEZ, USDC, o)]);
    const saldos = {};
    for (const [rol, dir] of Object.entries(TITULARES)) saldos[rol] = (await token.balanceOf(dir, o)).toString();

    let pool = { par: null, reservaBez: '0', reservaUsd: '0', decimalesUsd: 6 };
    if (par !== ethers.ZeroAddress) {
        const p = new ethers.Contract(par, ['function token0() view returns (address)', 'function getReserves() view returns (uint112,uint112,uint32)'], provider);
        const [t0, [r0, r1]] = await Promise.all([p.token0(o), p.getReserves(o)]);
        const bezEs0 = t0.toLowerCase() === BEZ.toLowerCase();
        pool = { par, reservaBez: (bezEs0 ? r0 : r1).toString(), reservaUsd: (bezEs0 ? r1 : r0).toString(), decimalesUsd: 6 };
    }

    const foto = { red: 'polygon', chainId: 137, bloque, token: BEZ, oferta: oferta.toString(), owner, saldos, pool };
    // Tope por ventana fijado en smart-contracts/script/DeployBEZEmissionController.s.sol (2026-12-05).
    const topeBez = arg('tope-ventana-bez', '30000000');
    const sup = {
        precioUsd: precioUsd(),
        ventasUsdMes: Number(arg('ventas-usd-mes', '10000')),
        comisionBps: TOKENOMICS_FEE.platformFeeBps,
        quemaBps: TOKENOMICS_FEE.allocationsBps.burn,
        topeVentanaWei: topeBez ? (BigInt(topeBez) * 10n ** 18n).toString() : undefined,
    };
    const r = escenarios(foto, sup);
    process.stdout.write(JSON.stringify({ tomadoEn: new Date().toISOString(), foto, supuestos: sup, ...r }, null, 2) + '\n');
}

main().catch((e) => { console.error(e.message); process.exit(1); });
