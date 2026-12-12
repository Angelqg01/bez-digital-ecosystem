'use strict';

/**
 * energyPayment — comprueba en cadena un pago en BEZ de BeZhas Energy.
 *
 * Que una transacción exista y no haya revertido no prueba nada: hay que leer el
 * evento Transfer emitido POR el contrato BEZ y exigir pagador, destinatario e
 * importe. BeZhas no custodia: sólo lee.
 *
 * BEZ-Coin sólo está en Polygon (137).
 */

const { ethers } = require('ethers');

const BEZ_POLYGON = '0xEcBa873B534C54DE2B62acDE232ADCa4369f11A8';
const TRANSFER = new ethers.Interface(['event Transfer(address indexed from, address indexed to, uint256 value)']);

const fail = (status, code, message) => Object.assign(new Error(message), { status, code });

const chainId = () => Number(process.env.ENERGY_PAYMENT_CHAIN_ID) || 137;
const token = () => process.env.BEZ_TOKEN_ADDRESS || process.env.BEZCOIN_CONTRACT_ADDRESS || BEZ_POLYGON;
const minConfirmations = () => Math.max(parseInt(process.env.ENERGY_MIN_CONFIRMATIONS, 10) || 30, 1);

/** Dirección que cobra las compras de créditos, o null si no está configurada. */
function treasury() {
    const a = process.env.ENERGY_TREASURY_ADDRESS;
    return a && ethers.isAddress(a) ? ethers.getAddress(a) : null;
}

let providerFactory = () => {
    const rpc = process.env.ENERGY_PAYMENT_RPC_URL || process.env.POLYGON_RPC_URL;
    return rpc ? new ethers.JsonRpcProvider(rpc) : null;
};

/**
 * @param {{txHash:string, from:string, to:string, minWei:bigint, notBefore?:Date}} p
 *   `notBefore`: el pago no puede ser anterior (evita reutilizar una transferencia antigua).
 * @returns {Promise<{paidWei:bigint, blockNumber:number}>}
 */
async function verifyBezTransfer({ txHash, from, to, minWei, notBefore }) {
    if (!ethers.isAddress(from)) throw fail(400, 'PAYER_WALLET_MISSING', 'Your account has no wallet address to pay from');
    if (!ethers.isAddress(to)) throw fail(409, 'PAYEE_WALLET_MISSING', 'The payee has no wallet address');
    if (typeof minWei !== 'bigint' || minWei <= 0n) throw fail(400, 'AMOUNT_INVALID', 'Invalid amount');

    const p = providerFactory();
    if (!p) throw fail(503, 'CHAIN_NOT_CONFIGURED', 'Chain provider not configured — cannot verify payment');

    let receipt; let head; let block;
    try {
        const net = await p.getNetwork();
        if (Number(net.chainId) !== chainId()) throw fail(503, 'WRONG_CHAIN', 'Payment RPC is on the wrong chain');
        receipt = await p.getTransactionReceipt(txHash);
        if (receipt) {
            head = await p.getBlockNumber();
            if (notBefore) block = await p.getBlock(receipt.blockNumber);
        }
    } catch (e) {
        if (e.status) throw e;
        throw fail(502, 'CHAIN_ERROR', 'Could not verify payment on-chain');
    }

    if (!receipt) throw fail(400, 'TX_NOT_FOUND', 'Payment transaction not found on-chain');
    if (Number(receipt.status) !== 1) throw fail(400, 'TX_REVERTED', 'Payment transaction reverted on-chain');

    const confirmations = head - Number(receipt.blockNumber) + 1;
    if (confirmations < minConfirmations()) {
        throw fail(409, 'TX_NOT_CONFIRMED', `Not enough confirmations (${confirmations}/${minConfirmations()}), retry later`);
    }
    if (notBefore && (!block || Number(block.timestamp) * 1000 < new Date(notBefore).getTime())) {
        throw fail(409, 'PAYMENT_TOO_OLD', 'Payment is older than the offer');
    }

    const bez = token().toLowerCase();
    let paidWei = 0n;
    for (const log of receipt.logs || []) {
        if (String(log.address).toLowerCase() !== bez) continue;
        let ev;
        try { ev = TRANSFER.parseLog(log); } catch { continue; }
        if (ev?.name !== 'Transfer') continue;
        if (ev.args.from.toLowerCase() !== from.toLowerCase()) continue;
        if (ev.args.to.toLowerCase() !== to.toLowerCase()) continue;
        paidWei += ev.args.value;
    }
    if (paidWei < minWei) {
        throw fail(409, 'PAYMENT_NOT_FOUND', 'The transaction does not pay the required BEZ amount from your wallet to the payee');
    }
    return { paidWei, blockNumber: Number(receipt.blockNumber) };
}

module.exports = {
    verifyBezTransfer, treasury, chainId, token,
    _setProviderFactory: (f) => { providerFactory = f; },
};
