'use strict';

/**
 * chainWatch/evaluar — compara una foto de la cadena con el estado esperado y devuelve avisos.
 * Función pura: no lee la cadena ni envía nada. La usa scripts/vigia-cadena.js.
 * Un dato que no se pudo leer es un aviso, nunca un «todo bien».
 */

const WEI = 10n ** 18n;
const min = (a) => String(a || '').toLowerCase();

const ESPERADO = Object.freeze({
    token: '0xEcBa873B534C54DE2B62acDE232ADCa4369f11A8',
    safe: '0x3EfC42095E8503d41Ad8001328FC23388E00e8a3',
    hotWallet: '0x52Df82920CBAE522880dD7657e43d1A754eD044E',
    umbralMinimo: 2,
    ofertaBase: (3_000_000_000n * WEI).toString(),
    hotWalletMinPol: (5n * WEI).toString(),
    // Mientras el conciliador está parado, las reservas firmadas no se liberan ni se cobran (runbook).
    conciliadorMaxAtrasoS: 600,
});

function evaluar(foto, esperado = ESPERADO, paymaster = null) {
    const avisos = [];
    const avisar = (severidad, codigo, detalle) => avisos.push({ severidad, codigo, detalle });
    const falta = (k) => foto[k] === undefined || foto[k] === null;
    for (const k of ['owner', 'oferta', 'pausado', 'umbral', 'propietarios', 'hotWalletPol']) {
        if (falta(k)) avisar('critica', 'SIN_LECTURA', `no se pudo leer «${k}»`);
    }
    if (!falta('owner') && min(foto.owner) !== min(esperado.safe)) avisar('critica', 'OWNER_TOKEN_CAMBIADO', `owner del token: ${foto.owner}`);
    if (!falta('oferta')) {
        const d = BigInt(foto.oferta) - BigInt(esperado.ofertaBase);
        if (d > 0n) avisar('critica', 'EMISION_DETECTADA', `la oferta subió ${d / WEI} BEZ sobre la base`);
        if (d < 0n) avisar('info', 'QUEMA_DETECTADA', `la oferta bajó ${-d / WEI} BEZ`);
    }
    if (foto.pausado === true) avisar('alta', 'TOKEN_EN_PAUSA', 'el token está en pausa');
    if (!falta('umbral') && Number(foto.umbral) < esperado.umbralMinimo) avisar('critica', 'SAFE_UMBRAL_BAJO', `umbral ${foto.umbral}, mínimo ${esperado.umbralMinimo}`);
    if (!falta('propietarios') && foto.propietarios.map(min).includes(min(esperado.hotWallet))) avisar('alta', 'HOT_WALLET_ES_PROPIETARIA', 'la Hot Wallet sigue siendo propietaria del Safe');
    if (!falta('hotWalletPol') && BigInt(foto.hotWalletPol) < BigInt(esperado.hotWalletMinPol)) avisar('media', 'HOT_WALLET_SIN_GAS', 'saldo de POL bajo el mínimo');

    if (paymaster) {
        const p = foto.paymaster;
        if (!p) avisar('critica', 'SIN_LECTURA', 'no se pudo leer el paymaster');
        else {
            if (min(p.owner) !== min(paymaster.owner)) avisar('critica', 'PAYMASTER_OWNER_CAMBIADO', `owner: ${p.owner}`);
            if (p.firmanteValido !== true) avisar('alta', 'PAYMASTER_FIRMANTE_NO_AUTORIZADO', 'el firmante configurado no está autorizado');
            if (p.pausado === true) avisar('alta', 'PAYMASTER_EN_PAUSA', 'el paymaster está en pausa');
            if (BigInt(p.topePorOp) > BigInt(paymaster.maxTopePorOp)) avisar('alta', 'PAYMASTER_TOPE_ALTO', 'maxCostPerOp supera el límite aprobado');
            // El depósito es la pérdida máxima si se compromete la clave firmante.
            if (BigInt(p.deposito) > BigInt(paymaster.maxDeposito)) avisar('alta', 'PAYMASTER_DEPOSITO_EXCESIVO', 'el depósito expone más de lo aprobado');
            if (BigInt(p.deposito) < BigInt(paymaster.minDeposito)) avisar('media', 'PAYMASTER_DEPOSITO_BAJO', 'el depósito está bajo el mínimo');
        }
    }
    // foto.conciliador: undefined = no se vigila; null = no se pudo leer; { filas: [{ name, segundosAtraso }] }.
    if (foto.conciliador !== undefined) {
        const c = foto.conciliador;
        if (!c) avisar('critica', 'SIN_LECTURA', 'no se pudo leer el cursor del conciliador');
        else if (!c.filas.length) avisar('alta', 'CONCILIADOR_SIN_CURSOR', 'el conciliador del Gas Tank no ha guardado ningún cursor');
        else {
            for (const f of c.filas) {
                if (f.segundosAtraso === null || f.segundosAtraso === undefined || !(Number(f.segundosAtraso) <= esperado.conciliadorMaxAtrasoS)) {
                    avisar('alta', 'CONCILIADOR_ATRASADO', `«${f.name}» lleva ${Math.round(Number(f.segundosAtraso))} s sin avanzar`);
                }
            }
        }
    }
    return avisos;
}

/** 0 sin avisos relevantes · 1 hay avisos altos o medios · 2 hay algún aviso crítico. */
function codigoSalida(avisos) {
    if (avisos.some((a) => a.severidad === 'critica')) return 2;
    return avisos.some((a) => a.severidad !== 'info') ? 1 : 0;
}

module.exports = { ESPERADO, evaluar, codigoSalida };
