/**
 * Verificador de ejecución de retiradas de tesorería y cifrado de datos bancarios (sin base de datos ni red: el proveedor es un doble).
 * Es la barrera que decide si una retirada se da por pagada, así que se ejecuta en el CI.
 */
const { ethers } = require('ethers');
const { verifyExecution } = require('../services/treasuryVerifier');
const { TRANSFER_TOPIC } = require('../services/bezDepositVerifier');
const vault = require('../services/treasuryVault');

const TESORERIA = '0x1111111111111111111111111111111111111111';
const DESTINO = '0x2222222222222222222222222222222222222222';
const OTRO = '0x3333333333333333333333333333333333333333';
const TOKEN = '0xEcBa873B534C54DE2B62acDE232ADCa4369f11A8';
const TX = `0x${'ab'.repeat(32)}`;
const ENV = { TREASURY_CONFIRMATIONS: '12' };

const retirada = (extra = {}) => ({ amount: 1.5, currency: 'ETH', destination: { type: 'wallet', address: DESTINO }, ...extra });
const proveedor = ({ tx, receipt, head = 500 } = {}) => ({ getTransaction: async () => tx, getTransactionReceipt: async () => receipt, getBlockNumber: async () => head });
const txEth = (extra = {}) => ({ from: TESORERIA, to: DESTINO, value: ethers.parseEther('1.5'), ...extra });
const recibo = (extra = {}) => ({ status: 1, blockNumber: 100, logs: [], ...extra });
const verifica = (w, p, extra = {}) => verifyExecution({ withdrawal: w, txHash: TX, treasuryWallet: TESORERIA, provider: p, env: ENV, ...extra });

describe('verifyExecution', () => {
    it('ETH: acepta la transacción que sale de la tesorería al destino aprobado, por el importe y confirmada', async () => {
        expect(await verifica(retirada(), proveedor({ tx: txEth(), receipt: recibo() }))).toEqual({ ok: true });
        expect((await verifica(retirada(), proveedor({ tx: txEth({ value: ethers.parseEther('2') }), receipt: recibo() }))).ok).toBe(true); // más de lo aprobado no es el problema
    });

    it.each([
        ['remitente distinto', { tx: txEth({ from: OTRO }), receipt: recibo() }, 'WRONG_SENDER'],
        ['destino distinto', { tx: txEth({ to: OTRO }), receipt: recibo() }, 'WRONG_DESTINATION'],
        ['importe menor', { tx: txEth({ value: ethers.parseEther('1.4') }), receipt: recibo() }, 'AMOUNT_TOO_LOW'],
        ['transacción fallida', { tx: txEth(), receipt: recibo({ status: 0 }) }, 'TX_FAILED'],
        ['sin confirmaciones', { tx: txEth(), receipt: recibo(), head: 105 }, 'NOT_CONFIRMED'],
        ['inexistente', { tx: null, receipt: null }, 'TX_NOT_FOUND'],
    ])('ETH rechaza: %s', async (_, p, code) => {
        expect(await verifica(retirada(), proveedor(p))).toMatchObject({ ok: false, code });
    });

    it('BEZ: exige un Transfer del token de la tesorería al destino por el importe', async () => {
        const log = (from, to, valor, token = TOKEN) => ({
            address: token, topics: [TRANSFER_TOPIC, ethers.zeroPadValue(from, 32), ethers.zeroPadValue(to, 32)], data: ethers.toBeHex(ethers.parseUnits(String(valor), 18), 32),
        });
        const w = retirada({ currency: 'BEZ', amount: 100 });
        expect((await verifica(w, proveedor({ tx: {}, receipt: recibo({ logs: [log(TESORERIA, DESTINO, 60), log(TESORERIA, DESTINO, 40)] }) }))).ok).toBe(true);
        expect(await verifica(w, proveedor({ tx: {}, receipt: recibo({ logs: [log(TESORERIA, DESTINO, 99)] }) }))).toMatchObject({ code: 'AMOUNT_TOO_LOW' });
        expect(await verifica(w, proveedor({ tx: {}, receipt: recibo({ logs: [log(OTRO, DESTINO, 100)] }) }))).toMatchObject({ code: 'NO_MATCHING_TRANSFER' });
        expect(await verifica(w, proveedor({ tx: {}, receipt: recibo({ logs: [log(TESORERIA, DESTINO, 100, '0x4444444444444444444444444444444444444444')] }) }))).toMatchObject({ code: 'NO_MATCHING_TRANSFER' });
    });

    it('USD (banco): acepta la referencia bancaria; falla cerrado sin wallet de tesorería, con hash inválido o con el RPC caído', async () => {
        const banco = { amount: 500, currency: 'USD', destination: { type: 'bank' } };
        expect(await verifyExecution({ withdrawal: banco, txHash: 'REF-2026-0042' })).toEqual({ ok: true, manual: true });
        expect(await verifyExecution({ withdrawal: banco, txHash: 'x' })).toMatchObject({ ok: false, code: 'BANK_REFERENCE_REQUIRED' });
        expect(await verifica(retirada(), proveedor({ tx: txEth(), receipt: recibo() }), { treasuryWallet: null })).toMatchObject({ code: 'TREASURY_WALLET_NOT_SET' });
        expect(await verifica(retirada(), proveedor({ tx: txEth(), receipt: recibo() }), { txHash: '0x123' })).toMatchObject({ code: 'BAD_TX_HASH' });
        const roto = { getTransaction: async () => { throw new Error('timeout'); }, getTransactionReceipt: async () => null, getBlockNumber: async () => 1 };
        expect(await verifica(retirada(), roto)).toMatchObject({ code: 'RPC_ERROR' });
    });
});

describe('treasuryVault', () => {
    const ENVK = { TREASURY_VAULT_KEY: 'ab'.repeat(32) };

    it('cifra y descifra un objeto; el texto cifrado no contiene los datos y dos cifrados del mismo objeto difieren', () => {
        const datos = { accountName: 'BeZhas SL', accountNumber: 'ES7712345678901234567890' };
        const a = vault.cifrar(datos, ENVK);
        expect(a).not.toContain('ES77');
        expect(vault.descifrar(a, ENVK)).toEqual(datos);
        expect(vault.cifrar(datos, ENVK)).not.toBe(a);
    });

    it('un texto manipulado o una clave distinta no descifran (GCM autentica)', () => {
        const a = vault.cifrar({ x: 1 }, ENVK);
        const partes = a.split('.');
        partes[3] = Buffer.from('manipulado').toString('base64url');
        expect(() => vault.descifrar(partes.join('.'), ENVK)).toThrow();
        expect(() => vault.descifrar(a, { TREASURY_VAULT_KEY: 'cd'.repeat(32) })).toThrow();
    });

    it('sin clave o con una clave de tamaño incorrecto falla cerrado (VAULT_NOT_CONFIGURED)', () => {
        expect(vault.disponible({})).toBe(false);
        expect(vault.disponible({ TREASURY_VAULT_KEY: 'corta' })).toBe(false);
        expect(() => vault.cifrar({ x: 1 }, {})).toThrow(expect.objectContaining({ code: 'VAULT_NOT_CONFIGURED' }));
    });
});
