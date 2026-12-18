/**
 * Tesorería sobre un Postgres REAL (migración 028). Se salta sin base de pruebas:
 *
 *   docker run -d --name pgtest -e POSTGRES_PASSWORD=test -e POSTGRES_DB=t -p 54330:5432 postgres:16-alpine
 *   HUB_TEST_PG_URL=postgres://postgres:test@localhost:54330/t pnpm exec jest --env=node tests/integration/treasury-pg.test.js
 *
 * Hace DROP SCHEMA public CASCADE: usar SÓLO una base desechable.
 */
const fs = require('fs');
const path = require('path');
const express = require('express');
const request = require('supertest');
const { ethers } = require('ethers');

const URL = process.env.HUB_TEST_PG_URL;
const d = URL ? describe : describe.skip;
const sql = (f) => fs.readFileSync(path.join(__dirname, '..', '..', 'db', 'migrations', f), 'utf8');

const SUPER = { id: 'yoel@bezhas.com', role: 'SUPER_ADMIN', roles: ['SUPER_ADMIN', 'ADMIN'] };
const ADMIN = { id: 'ana@bezhas.com', role: 'ADMIN', roles: ['ADMIN'] };
const LEGACY = { id: 'legacy-admin-token', role: 'ADMIN', legacy: true };
const DESTINO = '0x2222222222222222222222222222222222222222';
const TESORERIA = '0x1111111111111111111111111111111111111111';
const hashTx = (n) => `0x${n.toString(16).padStart(64, '0')}`;

d('tesorería sobre Postgres', () => {
    let pg; let app; let Treasury; let actual; let verifyMock;
    const A = ethers.Wallet.createRandom(); const B = ethers.Wallet.createRandom(); const C = ethers.Wallet.createRandom(); const INTRUSO = ethers.Wallet.createRandom();

    beforeAll(async () => {
        process.env.POSTGRES_URL = URL;
        process.env.TREASURY_VAULT_KEY = 'ab'.repeat(32);
        jest.resetModules();
        verifyMock = jest.fn();
        jest.doMock('../../services/treasuryVerifier', () => ({ verifyExecution: verifyMock }));
        pg = require('../../db/pool');
        await pg.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
        await pg.query(sql('009_core_users.sql').includes('uuid-ossp') ? 'CREATE EXTENSION IF NOT EXISTS "uuid-ossp"' : 'SELECT 1');
        await pg.query(sql('028_treasury.sql'));
        await pg.query(sql('028_treasury.sql')); // idempotente
        Treasury = require('../../models/pg/Treasury');
        app = express();
        app.use(express.json());
        app.use((req, _res, next) => { req.admin = actual; next(); }); // lo que dejaría verifyAdminToken
        app.use('/api/treasury', require('../../routes/treasury.routes'));
    });
    afterAll(async () => { await pg.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;'); });

    const como = (a) => { actual = a; };
    const firmar = async (id, wallet) => {
        const w = (await request(app).get('/api/treasury/withdrawals')).body.withdrawals.find((x) => x.id === id);
        return request(app).post(`/api/treasury/withdrawals/${id}/sign`).send({ signature: await wallet.signMessage(w.signingMessage) });
    };
    const crear = (extra = {}) => request(app).post('/api/treasury/withdrawals').send({ amount: 1, currency: 'ETH', destination: { type: 'wallet', address: DESTINO }, reason: 'pago proveedor', ...extra });

    describe('configuración', () => {
        it('por defecto: sin banco, límites por defecto y sin firmantes', async () => {
            como(ADMIN);
            const c = (await request(app).get('/api/treasury/config')).body;
            expect(c).toMatchObject({ bankAccount: null, bankAccountConfigured: false, authorizedSigners: [], limits: { dailyEthLimit: 10, monthlyEthLimit: 100, requireMultiSig: true, minSignatures: 2 } });
        });

        it('sólo un SUPER_ADMIN con identidad propia puede cambiarla (ni el token heredado ni un admin normal)', async () => {
            const cuerpo = { treasuryWalletAddress: TESORERIA };
            como(LEGACY);
            expect((await request(app).put('/api/treasury/config').send(cuerpo)).body.code).toBe('INDIVIDUAL_ADMIN_REQUIRED');
            como(ADMIN);
            expect((await request(app).put('/api/treasury/config').send(cuerpo)).body.code).toBe('SUPER_ADMIN_REQUIRED');
            como(SUPER);
            const ok = await request(app).put('/api/treasury/config').send(cuerpo);
            expect(ok.status).toBe(200);
            expect(ok.body.changed).toEqual(['treasuryWalletAddress']);
        });

        it('guarda el banco CIFRADO, devuelve el número enmascarado y un reenvío del panel con el número enmascarado no lo pisa', async () => {
            como(SUPER);
            const banco = { accountName: 'BeZhas SL', accountNumber: 'ES7712345678901234567890', bankName: 'ING', country: 'ES', iban: 'ES7712345678901234567890' };
            expect((await request(app).put('/api/treasury/config').send({ bankAccount: banco })).status).toBe(200);
            const raw = (await pg.query('SELECT bank_account_encrypted FROM treasury_config')).rows[0].bank_account_encrypted;
            expect(raw).not.toContain('ES77');
            expect(raw.startsWith('v1.')).toBe(true);
            const c = (await request(app).get('/api/treasury/config')).body;
            expect(c.bankAccount.accountNumber).toBe('*'.repeat(20) + '7890');
            expect(JSON.stringify(c)).not.toContain('ES7712345678');
            expect(c).not.toHaveProperty('bankAccountEncrypted');
            // el panel reenvía lo recibido (número enmascarado): no debe corromper el real
            const r = await request(app).put('/api/treasury/config').send({ ...c, bankAccount: { ...c.bankAccount, bankName: 'ING Direct' } });
            expect(r.body.changed).toEqual(['bankAccount']);
            const real = require('../../services/treasuryVault').descifrar((await pg.query('SELECT bank_account_encrypted FROM treasury_config')).rows[0].bank_account_encrypted);
            expect(real).toMatchObject({ accountNumber: 'ES7712345678901234567890', bankName: 'ING Direct', iban: 'ES7712345678901234567890' });
        });

        it('sin TREASURY_VAULT_KEY no se guarda ningún dato bancario (503) y nada se escribe en claro', async () => {
            como(SUPER);
            const clave = process.env.TREASURY_VAULT_KEY;
            delete process.env.TREASURY_VAULT_KEY;
            const r = await request(app).put('/api/treasury/config').send({ bankAccount: { accountName: 'X', accountNumber: '999', bankName: 'Y', country: 'ES' } });
            process.env.TREASURY_VAULT_KEY = clave;
            expect(r.status).toBe(503);
            expect(r.body.code).toBe('VAULT_NOT_CONFIGURED');
        });

        it('valida wallet, límites y multifirma; ignora claves desconocidas', async () => {
            como(SUPER);
            const put = (b) => request(app).put('/api/treasury/config').send(b);
            expect((await put({ treasuryWalletAddress: '0x123' })).body.code).toBe('BAD_ADDRESS');
            expect((await put({ limits: { requireMultiSig: true, minSignatures: 1 } })).body.code).toBe('BAD_LIMITS');
            expect((await put({ limits: { dailyEthLimit: 50, monthlyEthLimit: 10 } })).body.code).toBe('BAD_LIMITS');
            expect((await put({ limits: { dailyEthLimit: -1 } })).body.code).toBe('BAD_LIMITS');
            const r = await put({ cualquierCosa: 1, auditLog: [{ action: 'borrado' }], stats: { totalEthWithdrawn: 0 } });
            expect(r.body.changed).toEqual([]);
        });

        it('firmantes: se reemplazan, los retirados se desactivan, y el audit lista los campos cambiados sin datos bancarios', async () => {
            como(SUPER);
            const r = await request(app).put('/api/treasury/config').send({ authorizedSigners: [
                { address: A.address, name: 'A', role: 'treasurer' }, { address: B.address, name: 'B', role: 'admin' }, { address: C.address, name: 'C', role: 'operator' }] });
            expect(r.body.changed).toEqual(['authorizedSigners']);
            expect((await request(app).put('/api/treasury/config').send({ authorizedSigners: [{ address: A.address, role: 'admin' }, { address: A.address, role: 'admin' }] })).body.code).toBe('BAD_SIGNER');
            expect((await request(app).put('/api/treasury/config').send({ authorizedSigners: [{ address: 'xx', role: 'admin' }] })).body.code).toBe('BAD_SIGNER');
            const log = (await request(app).get('/api/treasury/audit-log')).body.logs;
            expect(log.map((l) => l.action)).toContain('UPDATE_CONFIG');
            expect(JSON.stringify(log)).not.toMatch(/ES7712345678|accountNumber/);
        });
    });

    describe('retiradas y firmas', () => {
        let w1;

        it('crear exige identidad propia y valida importe, moneda y destino', async () => {
            como(LEGACY);
            expect((await crear()).body.code).toBe('INDIVIDUAL_ADMIN_REQUIRED');
            como(ADMIN);
            expect((await crear({ amount: -1 })).body.code).toBe('BAD_AMOUNT');
            expect((await crear({ currency: 'DOGE' })).body.code).toBe('BAD_CURRENCY');
            expect((await crear({ destination: { type: 'wallet', address: 'no' } })).body.code).toBe('BAD_ADDRESS');
            expect((await crear({ currency: 'USD' })).body.code).toBe('BAD_DESTINATION');
            expect((await crear({ destination: { type: 'bank', bankAccount: {} } })).body.code).toBe('BAD_DESTINATION'); // ETH a banco
            expect((await crear({ reason: '  ' })).body.code).toBe('REASON_REQUIRED');
            const r = await crear();
            expect(r.status).toBe(201);
            expect(r.body.withdrawal).toMatchObject({ status: 'pending', requiredSignatures: 2, requestedBy: 'ana@bezhas.com' });
            expect(r.body.withdrawal.signingMessage).toMatch(/^BeZhas Treasury Withdrawal\nid:/);
            w1 = r.body.withdrawal;
        });

        it('el destino bancario se guarda cifrado y la API no lo devuelve', async () => {
            como(ADMIN);
            const r = await crear({ currency: 'USD', amount: 500, destination: { type: 'bank', bankAccount: { accountName: 'Proveedor SL', accountNumber: 'ES9900001111222233334444', bankName: 'BBVA', country: 'ES' } } });
            expect(r.status).toBe(201);
            expect(JSON.stringify(r.body)).not.toContain('ES9900001111');
            const raw = (await pg.query("SELECT destination_bank_encrypted FROM treasury_withdrawals WHERE currency = 'USD'")).rows[0].destination_bank_encrypted;
            expect(raw).not.toContain('ES99');
        });

        it('los límites de ETH son ACUMULADOS y una retirada rechazada libera el cupo', async () => {
            como(ADMIN);
            const a = await crear({ amount: 6 });
            expect(a.status).toBe(201);
            const b = await crear({ amount: 5 });
            expect(b.body.code).toBe('DAILY_LIMIT'); // 1 + 6 + 5 > 10
            await request(app).post(`/api/treasury/withdrawals/${a.body.withdrawal.id}/reject`).send({ reason: 'no procede' });
            expect((await crear({ amount: 5 })).status).toBe(201);
        });

        it('la firma debe ser de un firmante autorizado: intruso, basura y firma reutilizada de otra retirada se rechazan', async () => {
            como(ADMIN);
            expect((await firmar(w1.id, INTRUSO)).body.code).toBe('NOT_AUTHORIZED_SIGNER');
            expect((await request(app).post(`/api/treasury/withdrawals/${w1.id}/sign`).send({ signature: 'basura' })).body.code).toBe('BAD_SIGNATURE');
            const otra = (await crear({ amount: 0.5 })).body.withdrawal;
            const firmaDeOtra = await A.signMessage(otra.signingMessage);
            const reuso = await request(app).post(`/api/treasury/withdrawals/${w1.id}/sign`).send({ signature: firmaDeOtra });
            expect(reuso.body.code).toBe('NOT_AUTHORIZED_SIGNER'); // el mensaje cambia: recupera otra dirección
        });

        it('quien la solicita no puede firmarla, y un firmante no firma dos veces', async () => {
            como({ id: C.address, role: 'ADMIN', roles: ['ADMIN'] });
            const propia = (await crear({ amount: 0.1 })).body.withdrawal;
            expect((await firmar(propia.id, C)).body.code).toBe('SELF_SIGN');
            como(ADMIN);
            expect((await firmar(w1.id, A)).body).toMatchObject({ signatures: 1, approved: false });
            expect((await firmar(w1.id, A)).body.code).toBe('ALREADY_SIGNED');
        });

        it('con las firmas exigidas pasa a aprobada; firmas simultáneas se cuentan todas', async () => {
            const w = (await crear({ amount: 0.2 })).body.withdrawal;
            // Los tres firman el MISMO mensaje, calculado antes (si no, la primera aprobación cambia lo que ve el resto).
            const mensaje = (await request(app).get('/api/treasury/withdrawals')).body.withdrawals.find((x) => x.id === w.id).signingMessage;
            const firmas = await Promise.all([A, B, C].map((k) => k.signMessage(mensaje)));
            const r = await Promise.all(firmas.map((signature) => request(app).post(`/api/treasury/withdrawals/${w.id}/sign`).send({ signature })));
            expect(r.filter((x) => x.status === 200).length).toBeGreaterThanOrEqual(2);
            expect(r.filter((x) => x.status !== 200).every((x) => x.body.code === 'NOT_PENDING' || x.body.code === 'SELF_SIGN')).toBe(true);
            const final = (await request(app).get('/api/treasury/withdrawals?status=approved')).body.withdrawals.find((x) => x.id === w.id);
            expect(final.status).toBe('approved');
            expect(final.signatures.length).toBeGreaterThanOrEqual(2);
            expect(new Set(final.signatures.map((s) => s.signer.toLowerCase())).size).toBe(final.signatures.length);
            expect((await request(app).post(`/api/treasury/withdrawals/${w.id}/sign`).send({ signature: firmas[1] })).body.code).toBe('NOT_PENDING'); // ya no admite firmas
        });
    });

    describe('ejecución', () => {
        let aprobada;

        beforeAll(async () => {
            const w = (await (async () => { como(ADMIN); return crear({ amount: 0.3 }); })()).body.withdrawal;
            await firmar(w.id, A); await firmar(w.id, B);
            aprobada = w.id;
        });

        it('no se ejecuta una retirada pendiente ni con identidad heredada', async () => {
            como(ADMIN);
            const pendiente = (await crear({ amount: 0.05 })).body.withdrawal;
            expect((await request(app).post(`/api/treasury/withdrawals/${pendiente.id}/execute`).send({ txHash: hashTx(1) })).body.code).toBe('NOT_APPROVED');
            como(LEGACY);
            expect((await request(app).post(`/api/treasury/withdrawals/${aprobada}/execute`).send({ txHash: hashTx(1) })).body.code).toBe('INDIVIDUAL_ADMIN_REQUIRED');
        });

        it('si la cadena no confirma lo aprobado NO se cierra, y se devuelve el motivo', async () => {
            como(ADMIN);
            verifyMock.mockResolvedValueOnce({ ok: false, code: 'WRONG_DESTINATION', error: 'no va al destino aprobado' });
            const r = await request(app).post(`/api/treasury/withdrawals/${aprobada}/execute`).send({ txHash: hashTx(2) });
            expect(r.status).toBe(400);
            expect(r.body.code).toBe('WRONG_DESTINATION');
            expect((await Treasury.findById(aprobada)).status).toBe('approved');
        });

        it('cerrar una vez: 5 ejecuciones simultáneas completan una; el mismo hash no cierra otra retirada', async () => {
            como(ADMIN);
            verifyMock.mockResolvedValue({ ok: true });
            const r = await Promise.all(Array.from({ length: 5 }, () => request(app).post(`/api/treasury/withdrawals/${aprobada}/execute`).send({ txHash: hashTx(3) })));
            expect(r.filter((x) => x.status === 200)).toHaveLength(1);
            expect(r.filter((x) => x.body.code === 'NOT_APPROVED')).toHaveLength(4);
            expect(await Treasury.findById(aprobada)).toMatchObject({ status: 'completed', txHash: hashTx(3) });
            const otra = (await crear({ amount: 0.01 })).body.withdrawal;
            await firmar(otra.id, A); await firmar(otra.id, B);
            const reuso = await request(app).post(`/api/treasury/withdrawals/${otra.id}/execute`).send({ txHash: hashTx(3).toUpperCase().replace('0X', '0x') });
            expect(reuso.body.code).toBe('TX_ALREADY_USED');
            expect((await Treasury.findById(otra.id)).status).toBe('approved');
        });

        it('rechazar: sólo pendientes o aprobadas; una completada no', async () => {
            como(ADMIN);
            expect((await request(app).post(`/api/treasury/withdrawals/${aprobada}/reject`).send({})).body.code).toBe('NOT_REJECTABLE');
            expect((await request(app).post('/api/treasury/withdrawals/no-es-uuid/reject').send({})).body.code).toBe('NOT_FOUND');
        });
    });

    describe('estadísticas y auditoría', () => {
        it('las estadísticas salen de la base (sin cifras inventadas) y sin wallet con RPC el saldo es null', async () => {
            como(ADMIN);
            await pg.query('UPDATE treasury_config SET treasury_wallet_address = NULL');
            const s = (await request(app).get('/api/treasury/stats')).body;
            expect(s).toMatchObject({ currentEthBalance: null, availableBalance: null, source: 'db', totalWithdrawn: 0.3 });
            expect(s.byCurrency.ETH.withdrawn).toBe(0.3);
            expect(s.byCurrency.USD.pending).toBe(1);
        });

        it('el registro de auditoría es de sólo añadir: la base rechaza UPDATE, DELETE y TRUNCATE', async () => {
            const { logs, total } = await Treasury.auditPage({ limit: 5 });
            expect(total).toBeGreaterThan(10);
            expect(logs[0].timestamp >= logs[logs.length - 1].timestamp).toBe(true);
            await expect(pg.query("UPDATE treasury_audit_log SET performed_by = 'otro'")).rejects.toThrow(/sólo añadir/);
            await expect(pg.query('DELETE FROM treasury_audit_log')).rejects.toThrow(/sólo añadir/);
            await expect(pg.query('TRUNCATE treasury_audit_log')).rejects.toThrow(/sólo añadir/);
            const acciones = new Set((await pg.query('SELECT action FROM treasury_audit_log')).rows.map((r) => r.action));
            for (const a of ['UPDATE_CONFIG', 'CREATE_WITHDRAWAL_REQUEST', 'SIGN_WITHDRAWAL', 'REJECT_WITHDRAWAL', 'EXECUTE_WITHDRAWAL']) expect(acciones.has(a)).toBe(true);
        });

        it('la base impone multifirma mínima, destino coherente y que una completada tenga hash', async () => {
            await expect(pg.query('UPDATE treasury_config SET min_signatures = 1, require_multisig = true')).rejects.toThrow(/treasury_multisig_min/);
            await expect(pg.query("INSERT INTO treasury_withdrawals (amount, currency, destination_type, requested_by, reason, required_signatures) VALUES (1,'ETH','wallet','x','y',2)")).rejects.toThrow(/treasury_withdrawal_destination/);
            await expect(pg.query("INSERT INTO treasury_withdrawals (amount, currency, destination_type, destination_address, requested_by, reason, required_signatures, status) VALUES (1,'ETH','wallet','0x2222222222222222222222222222222222222222','x','y',2,'completed')")).rejects.toThrow(/treasury_withdrawal_completed/);
        });
    });
});
