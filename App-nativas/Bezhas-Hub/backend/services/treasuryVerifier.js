const { ethers } = require('ethers');
const { TRANSFER_TOPIC } = require('./bezDepositVerifier');

/**
 * Comprueba EN CADENA que la transacción con la que se cierra una retirada de tesorería hace lo aprobado: sale de la wallet de la tesorería
 * hacia el destino aprobado, por (al menos) el importe aprobado y ya confirmada. Antes `POST /withdrawals/:id/execute` marcaba la retirada como
 * completada con el `txHash` que enviara el cliente, sin mirar la cadena.
 *
 *   ETH  → transacción nativa (from = tesorería, to = destino, value >= importe)
 *   BEZ  → eventos Transfer del token BEZ (de la tesorería al destino, suma >= importe)
 *   USD  → pago bancario: no hay cadena; se acepta la referencia bancaria como `txHash` (y queda auditada)
 *
 *   TREASURY_CONFIRMATIONS  confirmaciones mínimas (12 por defecto)
 */
const BEZ_DEFAULT = '0xEcBa873B534C54DE2B62acDE232ADCa4369f11A8';
const topicDe = (a) => ethers.zeroPadValue(ethers.getAddress(a), 32).toLowerCase();
const misma = (a, b) => !!a && !!b && String(a).toLowerCase() === String(b).toLowerCase();

async function verifyExecution({ withdrawal, txHash, treasuryWallet, provider, env = process.env }) {
    if (withdrawal.currency === 'USD') {
        return String(txHash || '').trim().length >= 4
            ? { ok: true, manual: true }
            : { ok: false, code: 'BANK_REFERENCE_REQUIRED', error: 'Indica la referencia de la transferencia bancaria' };
    }
    if (!/^0x[0-9a-fA-F]{64}$/.test(String(txHash))) return { ok: false, code: 'BAD_TX_HASH', error: 'Hash de transacción inválido' };
    if (!treasuryWallet) return { ok: false, code: 'TREASURY_WALLET_NOT_SET', error: 'La wallet de la tesorería no está configurada' };
    if (withdrawal.destination.type !== 'wallet') return { ok: false, code: 'BAD_DESTINATION', error: 'Una retirada en cadena necesita una wallet de destino' };

    const confirmaciones = Math.max(1, Number(env.TREASURY_CONFIRMATIONS) || 12);
    const prov = provider || new ethers.JsonRpcProvider(env.POLYGON_RPC_URL || env.POLYGON_MAINNET_RPC || 'https://polygon-bor-rpc.publicnode.com');
    let tx; let receipt; let head;
    try {
        [tx, receipt, head] = await Promise.all([prov.getTransaction(txHash), prov.getTransactionReceipt(txHash), prov.getBlockNumber()]);
    } catch (err) {
        return { ok: false, code: 'RPC_ERROR', error: `No se pudo consultar la cadena: ${err.message}` };
    }
    if (!tx || !receipt) return { ok: false, code: 'TX_NOT_FOUND', error: 'Transacción no encontrada' };
    if (receipt.status !== 1) return { ok: false, code: 'TX_FAILED', error: 'La transacción falló en cadena' };
    if (head - receipt.blockNumber + 1 < confirmaciones) return { ok: false, code: 'NOT_CONFIRMED', error: `Faltan confirmaciones (mínimo ${confirmaciones})` };

    const destino = withdrawal.destination.address;
    if (withdrawal.currency === 'ETH') {
        if (!misma(tx.from, treasuryWallet)) return { ok: false, code: 'WRONG_SENDER', error: 'La transacción no sale de la wallet de la tesorería' };
        if (!misma(tx.to, destino)) return { ok: false, code: 'WRONG_DESTINATION', error: 'La transacción no va al destino aprobado' };
        if (BigInt(tx.value) < ethers.parseEther(String(withdrawal.amount))) return { ok: false, code: 'AMOUNT_TOO_LOW', error: 'La transacción envía menos de lo aprobado' };
        return { ok: true };
    }
    // BEZ: eventos Transfer del token
    const token = String(env.BEZ_TOKEN_ADDRESS || BEZ_DEFAULT).toLowerCase();
    const from = topicDe(treasuryWallet); const to = topicDe(destino);
    let total = 0n;
    for (const log of receipt.logs || []) {
        if (String(log.address).toLowerCase() !== token || !log.topics || log.topics.length !== 3 || log.topics[0] !== TRANSFER_TOPIC) continue;
        if (String(log.topics[1]).toLowerCase() !== from || String(log.topics[2]).toLowerCase() !== to) continue;
        total += BigInt(log.data);
    }
    if (total <= 0n) return { ok: false, code: 'NO_MATCHING_TRANSFER', error: 'No hay una transferencia de BEZ de la tesorería al destino aprobado' };
    if (total < ethers.parseUnits(String(withdrawal.amount), 18)) return { ok: false, code: 'AMOUNT_TOO_LOW', error: 'La transferencia es menor que lo aprobado' };
    return { ok: true };
}

module.exports = { verifyExecution };
