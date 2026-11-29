/**
 * Universal Bridge y OpenClaw sobre un Postgres REAL (migración 029). Se salta sin base de pruebas:
 *
 *   docker run -d --name pgtest -e POSTGRES_PASSWORD=test -e POSTGRES_DB=t -p 54330:5432 postgres:16-alpine
 *   HUB_TEST_PG_URL=postgres://postgres:test@localhost:54330/t pnpm exec jest --env=node tests/integration/bridge-pg.test.js
 *
 * Hace DROP SCHEMA public CASCADE: usar SÓLO una base desechable.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const express = require('express');
const request = require('supertest');

const URL = process.env.HUB_TEST_PG_URL;
const d = URL ? describe : describe.skip;
const sql = (f) => fs.readFileSync(path.join(__dirname, '..', '..', 'db', 'migrations', f), 'utf8');
const WALLET = '0x1234567890abcdef1234567890abcdef12345678';
const NO_EXISTE = '00000000-0000-4000-8000-000000000000';

d('Universal Bridge y OpenClaw sobre Postgres', () => {
    let pg; let app; let Keys; let Claw; let vault; let usuario;

    beforeAll(async () => {
        process.env.POSTGRES_URL = URL;
        process.env.TREASURY_VAULT_KEY = 'cd'.repeat(32);
        jest.resetModules();
        jest.doMock('../../middleware/admin.middleware', () => ({
            verifyAdminToken: (req, _res, next) => { req.admin = { _id: 'admin-1' }; next(); }
        }));
        pg = require('../../db/pool');
        await pg.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
        await pg.query('CREATE EXTENSION IF NOT EXISTS "uuid-ossp"');
        for (const f of ['004_bridge_and_escrow.sql', '008_logistics_bridge_fiat.sql', '009_core_users.sql', '029_bridge_keys_openclaw.sql']) await pg.query(sql(f));
        await pg.query(sql('029_bridge_keys_openclaw.sql')); // idempotente
        Keys = require('../../models/pg/BridgeApiKey');
        Claw = require('../../models/pg/OpenClawClient');
        vault = require('../../services/treasuryVault');
        const u = await pg.query("INSERT INTO users (username, email) VALUES ('integrador', 'integrador@bezhas.com') RETURNING id");
        usuario = u.rows[0].id;

        app = express();
        app.use(express.json());
        app.use('/api/v1/bridge/admin', require('../../routes/bridgeAdmin.routes'));
        app.use('/api/v1/bridge', require('../../routes/bridge.routes'));
    });
    afterAll(async () => { await pg.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;'); });

    const crear = (extra = {}) => Keys.create({
        userId: usuario, name: 'k', platform: 'vinted',
        permissions: { inventory: true, logistics: true, payments: true, orders: true }, ...extra
    });
    const item = (n = 1, extra = {}) => ({ externalId: `v_${n}`, title: `Zapatillas ${n}`, price: 45, currency: 'eur', ...extra });
    const pedido = (n = 1, extra = {}) => ({
        externalOrderId: `ORD-${n}`, buyer: { externalId: 'b1' }, seller: { externalId: 's1' },
        items: [{ externalId: 'v_1', title: 'Zapatillas', quantity: 1, price: 45, currency: 'EUR' }],
        totalAmount: 50, shippingCost: 5, ...extra
    });

    describe('claves', () => {
        it('NO guarda la clave: sólo su hash y el prefijo', async () => {
            const { record, key } = await crear();
            const { rows } = await pg.query('SELECT * FROM bridge_api_keys WHERE id = $1', [record.id]);
            expect(JSON.stringify(rows[0])).not.toContain(key);
            expect(rows[0].key_hash).toBe(crypto.createHash('sha256').update(key).digest('hex'));
            expect(rows[0].key_prefix).toBe(key.slice(0, 12));
            expect((await Keys.findByKey(key)).id).toBe(record.id);
            expect(await Keys.findByKey(`${key}x`)).toBeNull();
            expect(await Keys.findByKey('bez_corta')).toBeNull();
        });

        it('rechaza datos inválidos antes de tocar la base', async () => {
            await expect(Keys.create({ userId: usuario, name: 'x', platform: 'tiktok' })).rejects.toMatchObject({ code: 'VALIDATION' });
            await expect(Keys.create({ userId: 'no-uuid', name: 'x', platform: 'vinted' })).rejects.toMatchObject({ code: 'VALIDATION' });
            await expect(Keys.create({ userId: usuario, name: ' ', platform: 'vinted' })).rejects.toMatchObject({ code: 'VALIDATION' });
            await expect(Keys.create({ userId: usuario, name: 'x', platform: 'vinted', rateLimit: { requestsPerMinute: -5 } })).rejects.toMatchObject({ code: 'VALIDATION' });
            await expect(Keys.create({ userId: usuario, name: 'x', platform: 'vinted', ipWhitelist: 'todas' })).rejects.toMatchObject({ code: 'VALIDATION' });
        });

        it('los contadores son atómicos: 40 peticiones simultáneas suman 40', async () => {
            const { record } = await crear();
            await Promise.all(Array.from({ length: 40 }, (_, i) => Keys.recordRequest(record.id, i % 4 !== 0, i % 4 === 0 ? 'fallo' : null)));
            const k = await Keys.findById(record.id);
            expect(k.stats).toMatchObject({ totalRequests: 40, successfulRequests: 30, failedRequests: 10, lastError: 'fallo' });
            expect(k.lastUsedAt).toBeTruthy();
        });

        it('regenerar invalida la clave anterior y pone las estadísticas a cero', async () => {
            const { record, key } = await crear();
            await Keys.recordRequest(record.id, true);
            const { key: nueva, record: r2 } = await Keys.regenerate(record.id);
            expect(nueva).not.toBe(key);
            expect(await Keys.findByKey(key)).toBeNull();
            expect((await Keys.findByKey(nueva)).id).toBe(record.id);
            expect(r2.stats.totalRequests).toBe(0);
        });

        it('un id que no es UUID da null, no un error de Postgres', async () => {
            expect(await Keys.findById('no-es-uuid')).toBeNull();
            expect(await Keys.update('no-es-uuid', { name: 'x' })).toBeNull();
            expect(await Keys.remove('no-es-uuid')).toBeNull();
            expect(await Keys.regenerate('no-es-uuid')).toBeNull();
        });
    });

    describe('rutas del Bridge', () => {
        it('exige la clave en la cabecera y NO la acepta en la URL', async () => {
            const { key } = await crear();
            await request(app).post('/api/v1/bridge/inventory/sync').send({ items: [item()] }).expect(401);
            await request(app).post(`/api/v1/bridge/inventory/sync?apiKey=${key}`).send({ items: [item()] }).expect(401);
            await request(app).post('/api/v1/bridge/inventory/sync').set('X-API-Key', 'bez_clave_inventada_que_no_existe_0000').send({ items: [item()] }).expect(401);
        });

        it('una clave inactiva o caducada no pasa', async () => {
            const apagada = await crear();
            await Keys.update(apagada.record.id, { active: false });
            await request(app).post('/api/v1/bridge/inventory/sync').set('X-API-Key', apagada.key).send({ items: [item()] }).expect(403);
            const caducada = await crear({ expiresAt: new Date(Date.now() - 1000) });
            await request(app).post('/api/v1/bridge/inventory/sync').set('X-API-Key', caducada.key).send({ items: [item()] }).expect(403);
        });

        it('cada ruta exige SU permiso (antes ninguna lo comprobaba)', async () => {
            const sin = await crear({ permissions: {} });
            const H = { 'X-API-Key': sin.key };
            await request(app).post('/api/v1/bridge/inventory/sync').set(H).send({ items: [item()] }).expect(403);
            await request(app).post('/api/v1/bridge/logistics/update').set(H).send({ trackingNumber: 'T1', status: 'in_transit' }).expect(403);
            await request(app).post('/api/v1/bridge/orders/create').set(H).send(pedido()).expect(403);
            await request(app).post('/api/v1/bridge/payments/webhook').set(H).send({ eventType: 'payment.succeeded', paymentId: 'p', amount: 1, currency: 'EUR' }).expect(403);

            const soloInventario = await crear({ permissions: { inventory: true } });
            await request(app).post('/api/v1/bridge/inventory/sync').set('X-API-Key', soloInventario.key).send({ items: [item(900)] }).expect(200);
            await request(app).post('/api/v1/bridge/orders/create').set('X-API-Key', soloInventario.key).send(pedido(900)).expect(403);
        });

        it('la sincronización GUARDA los ítems y volver a sincronizar actualiza sin duplicar', async () => {
            const { key, record } = await crear();
            const H = { 'X-API-Key': key };
            const r1 = await request(app).post('/api/v1/bridge/inventory/sync').set(H).send({ items: [item(1), item(2), { externalId: 'malo' }] }).expect(200);
            expect(r1.body.data).toMatchObject({ processed: 3, synced: 2, failed: 1 });
            expect(r1.body.data.syncedItems.map((i) => i.beZhasId).sort()).toEqual(['BEZ_vinted_v_1', 'BEZ_vinted_v_2']);

            await request(app).post('/api/v1/bridge/inventory/sync').set(H).send({ items: [item(1, { title: 'Título nuevo', price: 30 })] }).expect(200);
            const { rows } = await pg.query("SELECT * FROM bridge_synced_items WHERE bezhas_id = 'BEZ_vinted_v_1'");
            expect(rows).toHaveLength(1);
            expect(rows[0]).toMatchObject({ title: 'Título nuevo', platform: 'vinted', api_key_id: record.id, synced_by: usuario });
            expect(rows[0].price).toEqual({ amount: 30, currency: 'EUR' });

            const k = await Keys.findById(record.id);
            await new Promise((r) => setTimeout(r, 100)); // el contador no bloquea la respuesta
            expect((await Keys.findById(record.id)).stats.totalRequests).toBeGreaterThanOrEqual(2);
            expect(k).toBeTruthy();
        });

        it('valida el contenido: precio negativo, lote enorme', async () => {
            const { key } = await crear();
            const H = { 'X-API-Key': key };
            const r = await request(app).post('/api/v1/bridge/inventory/sync').set(H).send({ items: [item(5, { price: -1 }), item(6, { price: '45' })] }).expect(200);
            expect(r.body.data.synced).toBe(0);
            expect(r.body.data.failed).toBe(2);
            await request(app).post('/api/v1/bridge/inventory/sync').set(H).send({ items: Array.from({ length: 501 }, (_, i) => item(i)) }).expect(400);
        });

        it('la plataforma sale de la clave: X-Platform-Name no permite suplantar a otra', async () => {
            const vinted = await crear({ platform: 'vinted' });
            await request(app).post('/api/v1/bridge/inventory/sync').set({ 'X-API-Key': vinted.key, 'X-Platform-Name': 'amazon' }).send({ items: [item(77)] }).expect(200);
            const { rows } = await pg.query("SELECT platform FROM bridge_synced_items WHERE external_id = 'v_77'");
            expect(rows.map((r) => r.platform)).toEqual(['vinted']);

            const otra = await crear({ platform: 'other' });
            await request(app).post('/api/v1/bridge/inventory/sync').set({ 'X-API-Key': otra.key, 'X-Platform-Name': 'Mi-Tienda' }).send({ items: [item(78)] }).expect(200);
            await request(app).post('/api/v1/bridge/inventory/sync').set({ 'X-API-Key': otra.key, 'X-Platform-Name': 'x; DROP' }).send({ items: [item(79)] }).expect(200);
            const o = await pg.query("SELECT external_id, platform FROM bridge_synced_items WHERE external_id IN ('v_78', 'v_79') ORDER BY external_id");
            expect(o.rows).toEqual([{ external_id: 'v_78', platform: 'mi-tienda' }, { external_id: 'v_79', platform: 'other' }]);
        });

        it('la lista blanca de IP de la clave se respeta', async () => {
            const cerrada = await crear({ ipWhitelist: ['10.9.9.9'] });
            await request(app).post('/api/v1/bridge/inventory/sync').set('X-API-Key', cerrada.key).send({ items: [item(80)] }).expect(403);
        });

        it('un envío es de la clave que lo creó: otra no puede reescribirlo', async () => {
            const a = await crear({ platform: 'maersk' });
            const b = await crear({ platform: 'fedex' });
            await request(app).post('/api/v1/bridge/logistics/update').set('X-API-Key', a.key)
                .send({ trackingNumber: 'mae-1', status: 'in_transit', location: { city: 'Rotterdam' }, events: [{ status: 'departed' }] }).expect(200);
            await request(app).post('/api/v1/bridge/logistics/update').set('X-API-Key', b.key)
                .send({ trackingNumber: 'MAE-1', status: 'delivered' }).expect(403);
            const r = await request(app).post('/api/v1/bridge/logistics/update').set('X-API-Key', a.key)
                .send({ trackingNumber: 'MAE-1', status: 'delivered' }).expect(200);
            expect(r.body.data).toMatchObject({ trackingNumber: 'MAE-1', status: 'delivered' });
            expect(r.body.data.currentLocation).toEqual({ city: 'Rotterdam' }); // sin ubicación nueva se conserva la anterior
            const { rows } = await pg.query("SELECT * FROM bridge_shipments WHERE tracking_number = 'MAE-1'");
            expect(rows).toHaveLength(1);
            expect(rows[0].history.map((h) => h.status)).toEqual(['in_transit', 'departed', 'delivered']);
            expect(rows[0].actual_delivery).toBeTruthy();
            expect(rows[0].api_key_id).toBe(a.record.id);
        });

        it('valida el envío: estado, fecha y eventos', async () => {
            const { key } = await crear({ platform: 'dhl' });
            const H = { 'X-API-Key': key };
            await request(app).post('/api/v1/bridge/logistics/update').set(H).send({ trackingNumber: 'D1', status: 'volando' }).expect(400);
            await request(app).post('/api/v1/bridge/logistics/update').set(H).send({ trackingNumber: 'D1', status: 'pending', estimatedDelivery: 'mañana' }).expect(400);
            await request(app).post('/api/v1/bridge/logistics/update').set(H).send({ trackingNumber: 'D1', status: 'pending', events: 'uno' }).expect(400);
            await request(app).post('/api/v1/bridge/logistics/update').set(H).send({ trackingNumber: 'D1', status: 'pending', events: Array.from({ length: 101 }, () => ({})) }).expect(400);
        });

        it('crea el pedido en Postgres; el mismo pedido externo da 409; una plataforma fuera del enum se guarda como other', async () => {
            const v = await crear({ platform: 'vinted' });
            const r = await request(app).post('/api/v1/bridge/orders/create').set('X-API-Key', v.key).send(pedido(1)).expect(201);
            expect(r.body.data).toMatchObject({ externalOrderId: 'ORD-1', status: 'pending', paymentStatus: 'pending', totalAmount: 55, currency: 'EUR' });
            expect(r.body.data.beZhasOrderId).toMatch(/^BEZ_ORD_vinted_\d+_[0-9a-f]{8}$/);
            await request(app).post('/api/v1/bridge/orders/create').set('X-API-Key', v.key).send(pedido(1)).expect(409);

            const m = await crear({ platform: 'maersk' });
            await request(app).post('/api/v1/bridge/orders/create').set('X-API-Key', m.key).send(pedido(2)).expect(201);
            const { rows } = await pg.query("SELECT platform::text AS p, api_key_id FROM bridge_orders WHERE external_order_id = 'ORD-2'");
            expect(rows[0]).toEqual({ p: 'other', api_key_id: m.record.id });
        });

        it('dos pedidos simultáneos no chocan entre sí (el id ya no depende sólo del reloj)', async () => {
            const { key } = await crear();
            const res = await Promise.all([10, 11, 12, 13, 14].map((n) => request(app).post('/api/v1/bridge/orders/create').set('X-API-Key', key).send(pedido(n))));
            expect(res.map((r) => r.status)).toEqual([201, 201, 201, 201, 201]);
        });

        it('valida el pedido: partes, líneas, importes', async () => {
            const { key } = await crear();
            const H = { 'X-API-Key': key };
            await request(app).post('/api/v1/bridge/orders/create').set(H).send(pedido(30, { buyer: 'yo' })).expect(400);
            await request(app).post('/api/v1/bridge/orders/create').set(H).send(pedido(31, { buyer: {} })).expect(400);
            await request(app).post('/api/v1/bridge/orders/create').set(H).send(pedido(32, { items: [{ externalId: 'x', title: 't', quantity: 0, price: 1 }] })).expect(400);
            await request(app).post('/api/v1/bridge/orders/create').set(H).send(pedido(33, { items: [{ externalId: 'x', title: 't', quantity: 1, price: -4 }] })).expect(400);
            await request(app).post('/api/v1/bridge/orders/create').set(H).send(pedido(34, { totalAmount: '50' })).expect(400);
            await request(app).post('/api/v1/bridge/orders/create').set(H).send(pedido(35, { shippingCost: -1 })).expect(400);
        });

        it('el webhook de pagos responde sin marcar nada como pagado todavía', async () => {
            const { key } = await crear();
            const r = await request(app).post('/api/v1/bridge/payments/webhook').set('X-API-Key', key)
                .send({ eventType: 'payment.succeeded', paymentId: 'pi_1', orderId: 'ORD-1', amount: 55, currency: 'EUR' }).expect(200);
            expect(r.body.data.paymentId).toBe('pi_1');
            const { rows } = await pg.query("SELECT payment_status::text AS s FROM bridge_orders WHERE external_order_id = 'ORD-1'");
            expect(rows[0].s).toBe('pending');
            await request(app).post('/api/v1/bridge/payments/webhook').set('X-API-Key', key).send({ eventType: 'cobro.raro', paymentId: 'x', amount: 1, currency: 'EUR' }).expect(400);
        });
    });

    describe('administración de claves', () => {
        const admin = () => request(app);

        it('la clave completa sale sólo al crear; el listado enseña el prefijo', async () => {
            const c = await admin().post('/api/v1/bridge/admin/keys').send({ userId: usuario, name: 'Maersk', platform: 'maersk', permissions: { logistics: true } }).expect(201);
            expect(c.body.data.key).toMatch(/^bez_[0-9a-f]{64}$/);
            expect(c.body.data.permissions).toEqual({ inventory: false, logistics: true, payments: false, orders: false });

            const l = await admin().get('/api/v1/bridge/admin/keys?platform=maersk').expect(200);
            const fila = l.body.data.keys.find((k) => k._id === c.body.data._id);
            expect(fila.key).toBe(`${c.body.data.key.slice(0, 12)}...`);
            expect(JSON.stringify(l.body)).not.toContain(c.body.data.key);
            expect(fila.user).toMatchObject({ username: 'integrador', email: 'integrador@bezhas.com' });
            expect(l.body.data.pagination.total).toBeGreaterThanOrEqual(1);
        });

        it('PATCH sólo cambia campos permitidos; uno desconocido es un 400, no se ignora', async () => {
            const { record } = await crear();
            await admin().patch(`/api/v1/bridge/admin/keys/${record.id}`).send({ active: false, name: 'Renombrada', permissions: { orders: true } }).expect(200);
            const k = await Keys.findById(record.id);
            expect(k).toMatchObject({ active: false, name: 'Renombrada' });
            expect(k.permissions).toEqual({ inventory: false, logistics: false, payments: false, orders: true });
            await admin().patch(`/api/v1/bridge/admin/keys/${record.id}`).send({ key: 'bez_mia', userId: NO_EXISTE }).expect(400);
            await admin().patch(`/api/v1/bridge/admin/keys/${record.id}`).send({ expiresAt: 'nunca' }).expect(400);
        });

        it('regenerar, estadísticas y borrar; id inexistente o mal formado da 404', async () => {
            const { record, key } = await crear();
            const g = await admin().post(`/api/v1/bridge/admin/keys/${record.id}/regenerate`).expect(200);
            expect(g.body.data.key).not.toBe(key);
            await request(app).post('/api/v1/bridge/inventory/sync').set('X-API-Key', key).send({ items: [item(95)] }).expect(401); // la antigua ya no vale
            await request(app).post('/api/v1/bridge/inventory/sync').set('X-API-Key', g.body.data.key).send({ items: [item(95)] }).expect(200);

            const s = await admin().get(`/api/v1/bridge/admin/keys/${record.id}/stats`).expect(200);
            expect(s.body.data.stats.successRate).toMatch(/%$/);
            expect(s.body.data.isExpired).toBe(false);

            await admin().delete(`/api/v1/bridge/admin/keys/${record.id}`).expect(200);
            await admin().delete(`/api/v1/bridge/admin/keys/${record.id}`).expect(404);
            await admin().get(`/api/v1/bridge/admin/keys/${NO_EXISTE}/stats`).expect(404);
            await admin().post('/api/v1/bridge/admin/keys/no-es-uuid/regenerate').expect(404);
        });

        it('crear con un usuario inexistente o datos incompletos da 400, no 500', async () => {
            await admin().post('/api/v1/bridge/admin/keys').send({ userId: NO_EXISTE, name: 'x', platform: 'vinted' }).expect(400);
            await admin().post('/api/v1/bridge/admin/keys').send({ name: 'x', platform: 'vinted' }).expect(400);
            await admin().post('/api/v1/bridge/admin/keys').send({ userId: usuario, name: 'x', platform: 'tiktok' }).expect(400);
        });

        it('borrar una clave NO borra lo que sincronizó (histórico)', async () => {
            const { record, key } = await crear();
            await request(app).post('/api/v1/bridge/inventory/sync').set('X-API-Key', key).send({ items: [item(96)] }).expect(200);
            await Keys.remove(record.id);
            const { rows } = await pg.query("SELECT api_key_id FROM bridge_synced_items WHERE external_id = 'v_96'");
            expect(rows).toHaveLength(1);
            expect(rows[0].api_key_id).toBe(record.id);
        });
    });

    describe('clientes de OpenClaw', () => {
        const creds = (n) => ({ vinted: { apiKey: `bzh_cli_vinted_${n}`, webhookSecret: `whsec_cli_${n}` } });

        it('provisiona con las credenciales CIFRADAS, no en claro', async () => {
            const c = await Claw.provision({ walletAddress: WALLET.toUpperCase().replace('0X', '0x'), clientId: 'bzh_client_1', plan: 'pro', platforms: ['vinted'], credentials: creds('uno'), txHash: '0xabc' });
            expect(c.walletAddress).toBe(WALLET);
            const { rows } = await pg.query('SELECT credentials_enc FROM openclaw_clients WHERE wallet_address = $1', [WALLET]);
            expect(rows[0].credentials_enc).toMatch(/^v1\./);
            expect(rows[0].credentials_enc).not.toContain('uno');
            expect(vault.descifrar(rows[0].credentials_enc)).toEqual(creds('uno'));
            expect(c.credentials.get('vinted').apiKey).toBe('bzh_cli_vinted_uno');
        });

        it('las credenciales no se cuelan en un JSON ni en un log del cliente', async () => {
            const c = await Claw.findByWallet(WALLET);
            expect(JSON.stringify(c)).not.toContain('bzh_cli_vinted_uno');
            expect(JSON.stringify(c)).not.toContain('whsec_cli_uno');
        });

        it('volver a provisionar la misma wallet renueva la fila (una por wallet) y reactiva', async () => {
            await Claw.revoke(WALLET, 'impago');
            const c = await Claw.provision({ walletAddress: WALLET, clientId: 'bzh_client_2', plan: 'vip', platforms: ['vinted', 'amazon'], credentials: creds('dos') });
            expect(c).toMatchObject({ clientId: 'bzh_client_2', plan: 'vip', status: 'active', revokedAt: null, revokeReason: null });
            expect((await pg.query('SELECT COUNT(*)::int AS n FROM openclaw_clients WHERE wallet_address = $1', [WALLET])).rows[0].n).toBe(1);
        });

        it('revocar dos veces conserva el motivo y la fecha originales', async () => {
            const a = await Claw.revoke(WALLET, 'primera');
            const b = await Claw.revoke(WALLET, 'segunda');
            expect(b.revokeReason).toBe('primera');
            expect(new Date(b.revokedAt).getTime()).toBe(new Date(a.revokedAt).getTime());
            expect(await Claw.revoke('0x0000000000000000000000000000000000000001', 'x')).toBeNull();
            expect(await Claw.revoke('anonymous', 'x')).toBeNull();
        });

        it('sólo rota las credenciales de un cliente ACTIVO', async () => {
            expect(await Claw.rotateCredentials(WALLET, (m) => m)).toBeNull(); // sigue revocado
            await Claw.provision({ walletAddress: WALLET, clientId: 'bzh_client_3', plan: 'pro', platforms: ['vinted'], credentials: creds('tres') });
            const r = await Claw.rotateCredentials(WALLET, (m) => { m.set('vinted', { ...m.get('vinted'), apiKey: 'bzh_cli_vinted_NUEVA' }); return m; });
            expect(r.credentials.get('vinted')).toMatchObject({ apiKey: 'bzh_cli_vinted_NUEVA', webhookSecret: 'whsec_cli_tres' });
        });

        it('dos rotaciones a la vez se serializan: ninguna pisa a la otra', async () => {
            await Claw.provision({ walletAddress: WALLET, clientId: 'bzh_client_4', plan: 'pro', platforms: ['vinted'], credentials: { vinted: { n: 0 } } });
            const sumar = (m) => { m.set('vinted', { n: m.get('vinted').n + 1 }); return m; };
            await Promise.all(Array.from({ length: 8 }, () => Claw.rotateCredentials(WALLET, sumar)));
            expect((await Claw.findByWallet(WALLET)).credentials.get('vinted').n).toBe(8);
        });

        it('si la transformación falla, la fila queda como estaba', async () => {
            await expect(Claw.rotateCredentials(WALLET, () => { throw new Error('boom'); })).rejects.toThrow('boom');
            expect((await Claw.findByWallet(WALLET)).credentials.get('vinted').n).toBe(8);
        });

        it('falla cerrado sin la clave del vault: no guarda nada en claro', async () => {
            const anterior = process.env.TREASURY_VAULT_KEY;
            delete process.env.TREASURY_VAULT_KEY;
            try {
                await expect(Claw.provision({ walletAddress: '0x00000000000000000000000000000000000000aa', clientId: 'x', credentials: creds('x') })).rejects.toMatchObject({ code: 'VAULT_NOT_CONFIGURED' });
                expect((await pg.query("SELECT COUNT(*)::int AS n FROM openclaw_clients WHERE wallet_address = '0x00000000000000000000000000000000000000aa'")).rows[0].n).toBe(0);
            } finally { process.env.TREASURY_VAULT_KEY = anterior; }
        });

        it('valida wallet y plan', async () => {
            await expect(Claw.provision({ walletAddress: 'no', clientId: 'x', credentials: {} })).rejects.toMatchObject({ code: 'VALIDATION' });
            await expect(Claw.provision({ walletAddress: WALLET, clientId: 'x', plan: 'gratis', credentials: {} })).rejects.toMatchObject({ code: 'VALIDATION' });
            await expect(Claw.provision({ walletAddress: WALLET, plan: 'pro', credentials: {} })).rejects.toMatchObject({ code: 'VALIDATION' });
        });

        it('lista los activos caducados, cuenta por plan y cuenta peticiones de forma atómica', async () => {
            const otra = '0x00000000000000000000000000000000000000bb';
            await Claw.provision({ walletAddress: otra, clientId: 'bzh_client_9', plan: 'starter', platforms: [], credentials: {}, expiresAt: new Date(Date.now() - 60000) });
            expect((await Claw.listExpiredActive()).map((c) => c.walletAddress)).toEqual([otra]);
            const s = await Claw.stats();
            expect(s.totalClients).toBe(2);
            expect(s.planBreakdown).toMatchObject({ starter: 1, pro: 1, enterprise: 0, vip: 0 });
            await Promise.all(Array.from({ length: 25 }, () => Claw.recordRequest(otra)));
            expect((await Claw.findByWallet(otra)).usage.requestsToday).toBe(25);
        });
    });
});
