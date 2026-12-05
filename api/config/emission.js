'use strict';

/**
 * config/emission.js — BEZEmissionController: topes, guardián y direcciones (fuente de verdad de la API).
 *
 * Los topes son copia de smart-contracts/script/DeployBEZEmissionController.s.sol;
 * __tests__/config/emission.test.js falla si no coinciden.
 *
 * Guardián (elegido el 2026-12-05): una clave dedicada en Google Cloud KMS, HSM secp256k1,
 *   keyRings/bezhas-emission/cryptoKeys/emission-guardian
 * Distinta de las propietarias del Safe (Hot Wallet en el tx-signer, Treasury EOA y la tercera)
 * y de la del paymaster. Solo puede pausar el token y vetar emisiones o migraciones anunciadas.
 * Si se compromete, el daño es una pausa o un veto indebidos, que el Safe deshace (y puede
 * cambiar de guardián en 72 h). Firma desde la API cuando el SuperAdmin lo pide en el panel.
 *
 *   EMISSION_CONTROLLER_ADDRESS   dirección del controlador desplegado (vacío = sin desplegar)
 *   EMISSION_GUARDIAN_ADDRESS     dirección esperada del guardián (la de la clave KMS)
 *   EMISSION_GUARDIAN_KMS_KEY     projects/…/cryptoKeyVersions/N (sin ella no se firma)
 */

const { getAddress } = require('ethers');

const WEI = 10n ** 18n;

const TOPES = Object.freeze({
    windowCapWei: (30_000_000n * WEI).toString(),
    lifetimeCapWei: (300_000_000n * WEI).toString(),
    mintDelayS: 72 * 3600,
    migrationDelayS: 60 * 86400,
});

const VENTANA_S = 30 * 86400;
const GRACIA_S = 14 * 86400;

const TOKEN = '0xEcBa873B534C54DE2B62acDE232ADCa4369f11A8';
const SAFE = '0x3EfC42095E8503d41Ad8001328FC23388E00e8a3';
const HOT_WALLET = '0x52Df82920CBAE522880dD7657e43d1A754eD044E';
/** El guardián no puede ser ninguna de estas (propietarias del Safe y firmante del paymaster). */
const PROHIBIDAS_COMO_GUARDIAN = Object.freeze([
    SAFE, HOT_WALLET,
    '0x89c23890c742d710265dD61be789C71dC8999b12',
    '0xC0ec3b1fCb7Dc0c764371919837C13b58cDc330A',
    '0x80b8E2bff10623C65e3a000a3EC649b6767A5c7C',
].map((a) => a.toLowerCase()));

/** Saldo mínimo de POL del guardián para poder pausar o vetar (cada acción cuesta < 0,05 POL). */
const GUARDIAN_MIN_POL_WEI = (WEI / 10n).toString();

function dir(v) {
    if (!v) return null;
    try { return getAddress(v); } catch { return null; }
}

function leer(env = process.env) {
    const guardian = dir(env.EMISSION_GUARDIAN_ADDRESS);
    return {
        chainId: 137,
        token: TOKEN,
        admin: SAFE,
        controller: dir(env.EMISSION_CONTROLLER_ADDRESS),
        guardian,
        guardianProhibido: guardian ? PROHIBIDAS_COMO_GUARDIAN.includes(guardian.toLowerCase()) : false,
        kmsKey: env.EMISSION_GUARDIAN_KMS_KEY || null,
        topes: TOPES,
    };
}

module.exports = { TOPES, VENTANA_S, GRACIA_S, TOKEN, SAFE, HOT_WALLET, PROHIBIDAS_COMO_GUARDIAN, GUARDIAN_MIN_POL_WEI, leer };
