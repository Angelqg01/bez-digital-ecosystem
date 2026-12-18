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
        for (const f of ['004_bridge_and_escrow.sql', '008_logistics_bridge_fiat.sql', '009_core_users.sql', '007_settings_and_logs.sql', '029_bridge_keys_openclaw.sql', '030_bridge_orders_platform.sql']) await pg.query(sql(f));
        await pg.query(sql('029_bridge_keys_openclaw.sql')); // idempotentes
        await pg.query(sql('030_bridge_orders_platform.sql'));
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

        it('crea el pedido en Postgres; el mismo pedido externo da 409; cualquier plataforma se guarda tal cual (ya no hay enum cerrado)', async () => {
            const v = await crear({ platform: 'vinted' });
            const r = await request(app).post('/api/v1/bridge/orders/create').set('X-API-Key', v.key).send(pedido(1)).expect(201);
            expect(r.body.data).toMatchObject({ externalOrderId: 'ORD-1', status: 'pending', paymentStatus: 'pending', totalAmount: 55, currency: 'EUR' });
            expect(r.body.data.beZhasOrderId).toMatch(/^BEZ_ORD_vinted_\d+_[0-9a-f]{8}$/);
            await request(app).post('/api/v1/bridge/orders/create').set('X-API-Key', v.key).send(pedido(1)).expect(409);

            const m = await crear({ platform: 'maersk' });
            await request(app).post('/api/v1/bridge/orders/create').set('X-API-Key', m.key).send(pedido(2)).expect(201);
            const { rows } = await pg.query("SELECT platform AS p, api_key_id FROM bridge_orders WHERE external_order_id = 'ORD-2'");
            expect(rows[0]).toEqual({ p: 'maersk', api_key_id: m.record.id });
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

    describe('adaptadores (Vinted, Airbnb, Maersk) sobre Postgres', () => {
        // Los adaptadores llamaban a findOneAndUpdate/create de Mongoose sobre los modelos pg: no existen y los webhooks fallaban.
        const Vinted = () => new (require('../../bridge/adapters/VintedAdapter'))({});
        const Airbnb = () => new (require('../../bridge/adapters/AirbnbAdapter'))({});
        const Maersk = () => new (require('../../bridge/adapters/MaerskAdapter'))({});
        const escuchar = (adapter, evento) => { const vistos = []; adapter.on(evento, (e) => vistos.push(e)); return vistos; };

        it('Vinted: la sincronización guarda los ítems en bridge_synced_items', async () => {
            const a = Vinted();
            await a.connect();
            const r = await a.syncInventory({ limit: 5 });
            expect(r.success).toBe(true);
            const { rows } = await pg.query("SELECT * FROM bridge_synced_items WHERE platform = 'vinted'");
            expect(rows.length).toBeGreaterThan(0);
            expect(rows.every((x) => x.bezhas_id.startsWith('BEZ_vinted_') && typeof x.price.amount === 'number')).toBe(true);
        });

        it('Vinted: el webhook de venta crea UN pedido y un reintento no repite el evento de pago', async () => {
            const a = Vinted();
            const pagos = escuchar(a, 'payment_received');
            const payload = { item_id: 'it-1', buyer: { id: 'b9', login: 'compradora' }, price: 30, transaction_id: 'TX-VINTED-1' };
            const r1 = await a.handleItemSold(payload);
            const r2 = await a.handleItemSold(payload); // Vinted reintenta
            expect(r1).toMatchObject({ processed: true, orderId: 'BEZ_ORD_vinted_TX-VINTED-1' });
            expect(r2).toMatchObject({ processed: true, duplicate: true, orderId: 'BEZ_ORD_vinted_TX-VINTED-1' });
            expect(pagos).toHaveLength(1); // un pago, no dos
            const { rows } = await pg.query("SELECT status::text AS s, payment_status::text AS p, paid_at FROM bridge_orders WHERE platform = 'vinted' AND external_order_id = 'TX-VINTED-1'");
            expect(rows).toHaveLength(1);
            expect(rows[0]).toMatchObject({ s: 'pending_shipment', p: 'paid' });
            expect(rows[0].paid_at).toBeTruthy();
        });

        it('Vinted: reservado fusiona los metadatos y enviado actualiza estado y seguimiento', async () => {
            const a = Vinted();
            await a.connect();
            await a.syncInventory({ limit: 3 });
            const { rows: [primero] } = await pg.query("SELECT external_id, metadata FROM bridge_synced_items WHERE platform = 'vinted' LIMIT 1");
            await a.handleItemReserved({ item_id: primero.external_id, buyer: { id: 'b1' } });
            const { rows: [despues] } = await pg.query('SELECT metadata FROM bridge_synced_items WHERE platform = $1 AND external_id = $2', ['vinted', primero.external_id]);
            expect(despues.metadata).toMatchObject({ reserved: true, reservedBy: 'b1' });
            expect(Object.keys(despues.metadata).length).toBeGreaterThan(2); // no borró lo que había

            await a.handleOrderShipped({ transaction_id: 'TX-VINTED-1', tracking_number: 'VT-777', carrier: 'correos' });
            const { rows: [pedido] } = await pg.query("SELECT status::text AS s, tracking_number, metadata FROM bridge_orders WHERE external_order_id = 'TX-VINTED-1'");
            expect(pedido).toMatchObject({ s: 'shipped', tracking_number: 'VT-777' });
            expect(pedido.metadata.shipping).toMatchObject({ carrier: 'correos' });
        });

        it('Airbnb: la confirmación paga UNA vez; repetirla no vuelve a emitir el pago; sin pedido no revienta', async () => {
            const a = Airbnb();
            const pagos = escuchar(a, 'payment_received');
            const res = { confirmation_code: 'HM-1', listing: { id: 'L1', name: 'Piso' }, guest: { id: 'g1', first_name: 'Ana' }, start_date: '2026-12-01', end_date: '2026-12-04', total_price: 300 };
            await a.handleReservationCreated(res);
            expect((await a.handleReservationCreated(res)).duplicate).toBe(true);
            expect((await pg.query("SELECT COUNT(*)::int AS n FROM bridge_orders WHERE platform = 'airbnb' AND external_order_id = 'HM-1'")).rows[0].n).toBe(1);

            await a.handleReservationConfirmed({ confirmation_code: 'HM-1' });
            expect((await a.handleReservationConfirmed({ confirmation_code: 'HM-1' })).duplicate).toBe(true);
            expect(pagos).toHaveLength(1);
            expect(pagos[0]).toMatchObject({ id: 'HM-1', amount: 300, listingId: 'L1' });
            expect(await a.handleReservationConfirmed({ confirmation_code: 'NO-EXISTE' })).toMatchObject({ processed: false });
        });

        it('Airbnb: cancelar con reembolso → refunded; sin reembolso → cancelled (estado nuevo del ENUM)', async () => {
            const a = Airbnb();
            for (const code of ['HM-2', 'HM-3']) {
                await a.handleReservationCreated({ confirmation_code: code, listing: { id: 'L1', name: 'Piso' }, guest: { id: 'g1', first_name: 'Ana' }, start_date: '2026-12-01', end_date: '2026-12-02', total_price: 100 });
            }
            await a.handleReservationCancelled({ confirmation_code: 'HM-2', refund_amount: 100 });
            await a.handleReservationCancelled({ confirmation_code: 'HM-3', refund_amount: 0 });
            const { rows } = await pg.query("SELECT external_order_id, status::text AS s, payment_status::text AS p, metadata FROM bridge_orders WHERE external_order_id IN ('HM-2', 'HM-3') ORDER BY 1");
            expect(rows.map((r) => [r.s, r.p])).toEqual([['cancelled', 'refunded'], ['cancelled', 'cancelled']]);
            expect(rows[0].metadata.refund.amount).toBe(100);
        });

        it('Maersk: los cambios de estado crean el envío y acumulan el histórico; la excepción fusiona datos; la entrega marca el envío logístico', async () => {
            const a = Maersk();
            await a.handleShipmentStatusChange({ trackingNumber: 'MAEU1', status: 'Departed', location: { city: 'Valencia' }, timestamp: '2026-12-01T10:00:00Z', estimatedArrival: '2026-12-20T00:00:00Z' });
            await a.handleShipmentStatusChange({ trackingNumber: 'MAEU1', status: 'Arrived', location: { city: 'Rotterdam' }, timestamp: '2026-12-10T10:00:00Z' });
            let { rows: [envio] } = await pg.query("SELECT * FROM bridge_shipments WHERE tracking_number = 'MAEU1'");
            expect(envio.carrier).toBe('maersk');
            expect(envio.history.length).toBeGreaterThanOrEqual(4); // 2 estados + 2 eventos
            expect(envio.current_location).toEqual({ city: 'Rotterdam' });
            expect(envio.estimated_delivery).toBeTruthy();

            await a.handleShipmentException({ trackingNumber: 'MAEU1', exception: { code: 'HOLD', message: 'Retenido en aduana' } });
            ({ rows: [envio] } = await pg.query("SELECT status, metadata FROM bridge_shipments WHERE tracking_number = 'MAEU1'"));
            expect(envio.status).toBe('exception');
            expect(envio.metadata.exception).toMatchObject({ code: 'HOLD', message: 'Retenido en aduana' });

            await pg.query("INSERT INTO logistics_shipments (shipment_type, carrier, tracking_number) VALUES ('CONTAINER', 'maersk', 'MAEU2')");
            await a.handleShipmentDelivered({ trackingNumber: 'MAEU2', timestamp: '2026-12-11T10:00:00Z' });
            const { rows: [logi] } = await pg.query("SELECT status, metadata FROM logistics_shipments WHERE tracking_number = 'MAEU2'");
            expect(logi.status).toBe('DELIVERED');
            expect(logi.metadata.deliveredAt).toBeTruthy();
        });

        it('Maersk: un webhook sin fecha ni ubicación no revienta, y no reescribe un envío que es de una clave del Bridge', async () => {
            const a = Maersk();
            await expect(a.handleShipmentStatusChange({ trackingNumber: 'MAEU3', status: 'Departed' })).resolves.toMatchObject({ processed: true });
            const k = await crear({ platform: 'maersk' });
            await request(app).post('/api/v1/bridge/logistics/update').set('X-API-Key', k.key).send({ trackingNumber: 'MAEU4', status: 'in_transit' }).expect(200);
            await expect(a.handleShipmentStatusChange({ trackingNumber: 'MAEU4', status: 'Arrived' })).resolves.toMatchObject({ processed: false });
            expect((await pg.query("SELECT status FROM bridge_shipments WHERE tracking_number = 'MAEU4'")).rows[0].status).toBe('in_transit');
        });

        it('pedidos del core: un id de clave que no es UUID se guarda como NULL, y el mismo pedido no se duplica', async () => {
            const BridgeOrder = require('../../models/pg/BridgeOrder');
            const datos = { beZhasOrderId: 'BZH-DYN-1', externalOrderId: 'otro:42', platform: 'other', totalAmount: 10, currency: 'EUR', status: 'confirmed', paymentStatus: 'paid', paidAt: new Date(), apiKey: '65f1a2b3c4d5e6f7a8b9c0d1', seller: { externalId: 'AUTONOMOUS_SELLER' } };
            const a = await BridgeOrder.createIfAbsent(datos);
            const b = await BridgeOrder.createIfAbsent({ ...datos, beZhasOrderId: 'BZH-DYN-2' });
            expect(a.created).toBe(true);
            expect(b.created).toBe(false);
            expect(b.order.beZhasOrderId).toBe('BZH-DYN-1');
            expect(a.order.api_key_id).toBeNull();
            await expect(BridgeOrder.create({ ...datos, beZhasOrderId: 'X', externalOrderId: 'y', platform: 'Mala Plataforma!' })).rejects.toMatchObject({ code: 'VALIDATION' });
        });
    });

    describe('ingresos del desarrollador: cada usuario ve SÓLO los suyos', () => {
        // Antes el filtro por vendedor estaba comentado: cualquier usuario con sesión veía los ingresos de toda la plataforma.
        let appIngresos; let sesion; let ana; let beto; let sinClaves;

        beforeAll(async () => {
            const nuevo = async (n) => (await pg.query('INSERT INTO users (username, email) VALUES ($1, $2) RETURNING id', [n, `${n}@bezhas.com`])).rows[0].id;
            [ana, beto, sinClaves] = [await nuevo('ana'), await nuevo('beto'), await nuevo('sin-claves')];
            const kAna = await Keys.create({ userId: ana, name: 'ana', platform: 'vinted', permissions: { orders: true } });
            const kBeto = await Keys.create({ userId: beto, name: 'beto', platform: 'amazon', permissions: { orders: true } });
            const crearPedido = async (key, n, total, pagar) => {
                const r = await request(app).post('/api/v1/bridge/orders/create').set('X-API-Key', key).send(pedido(500 + n, { totalAmount: total, shippingCost: 0 })).expect(201);
                if (pagar) await pg.query("UPDATE bridge_orders SET payment_status = 'paid' WHERE bezhas_order_id = $1", [r.body.data.beZhasOrderId]);
            };
            await crearPedido(kAna.key, 1, 100, true);
            await crearPedido(kAna.key, 2, 50, true);
            await crearPedido(kAna.key, 3, 999, false); // sin pagar: no cuenta
            await crearPedido(kBeto.key, 4, 700, true);
            // un pedido sin clave (adaptador / detección dinámica) no es de nadie
            await pg.query("INSERT INTO bridge_orders (bezhas_order_id, external_order_id, platform, buyer, seller, total_amount, payment_status) VALUES ('BZH-X', 'x1', 'other', '{}', '{}', 5000, 'paid')");

            appIngresos = express();
            appIngresos.use((req, _res, next) => { if (sesion) req.user = { _id: sesion }; next(); });
            appIngresos.use('/api/developer/revenue', require('../../routes/developer/revenue.routes'));
        });

        it('Ana ve sólo sus 150 € en 2 ventas pagadas', async () => {
            sesion = ana;
            const r = await request(appIngresos).get('/api/developer/revenue/stats').expect(200);
            expect(r.body.stats).toMatchObject({ totalRevenue: 150, totalSalesCount: 2 });
            expect(r.body.stats.platformBreakdown).toEqual({ vinted: 150 });
            expect(r.body.recentTransactions).toHaveLength(2);
            expect(r.body.chartData.reduce((t, d) => t + d.amount, 0)).toBe(150);
        });

        it('Beto ve sólo sus 700 €, no los de Ana ni el pedido sin dueño', async () => {
            sesion = beto;
            const r = await request(appIngresos).get('/api/developer/revenue/stats').expect(200);
            expect(r.body.stats).toMatchObject({ totalRevenue: 700, totalSalesCount: 1 });
            expect(r.body.stats.platformBreakdown).toEqual({ amazon: 700 });
        });

        it('un usuario sin claves ve cero (antes veía 5.850 €, el total de la plataforma)', async () => {
            sesion = sinClaves;
            const r = await request(appIngresos).get('/api/developer/revenue/stats').expect(200);
            expect(r.body.stats).toMatchObject({ totalRevenue: 0, totalSalesCount: 0, platformBreakdown: {} });
            expect(r.body.recentTransactions).toEqual([]);
            expect(r.body.reputationHistory).toEqual([]);
        });

        it('sin sesión responde 401 y un usuario inexistente 404, sin tocar la base', async () => {
            sesion = null;
            await request(appIngresos).get('/api/developer/revenue/stats').expect(401);
            sesion = NO_EXISTE;
            await request(appIngresos).get('/api/developer/revenue/stats').expect(404);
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
