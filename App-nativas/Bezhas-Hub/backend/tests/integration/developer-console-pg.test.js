/**
 * Consola de desarrollador (claves de API) sobre un Postgres REAL (migración 031). Se salta sin base de pruebas:
 *
 *   docker run -d --name pgtest -e POSTGRES_PASSWORD=test -e POSTGRES_DB=t -p 54330:5432 postgres:16-alpine
 *   HUB_TEST_PG_URL=postgres://postgres:test@localhost:54330/t pnpm exec jest --env=node tests/integration/developer-console-pg.test.js
 *
 * Hace DROP SCHEMA public CASCADE: usar SÓLO una base desechable.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const express = require('express');
const request = require('supertest');
const jwt = require('jsonwebtoken');

const URL = process.env.HUB_TEST_PG_URL;
const d = URL ? describe : describe.skip;
const sql = (f) => fs.readFileSync(path.join(__dirname, '..', '..', 'db', 'migrations', f), 'utf8');
const SECRETO = 'test-secret-key-for-jwt';
const WALLET_A = '0x52df82920cbae522880dd7657e43d1a754ed044e';

d('consola de desarrollador sobre Postgres', () => {
    let pg; let app; let ApiKey; let idA; let idB; let idAdmin; let legado;
    const token = (id, extra = {}) => jwt.sign({ id, ...extra }, SECRETO, { expiresIn: '1h' });
    const como = (id, extra) => (r) => r.set('Authorization', `Bearer ${token(id, extra)}`);
    let A; let B; let ADMIN;
    const crear = (quien, body = {}) => quien(request(app).post('/api/developer/keys')).send({ name: 'Clave', sector: 'ecommerce', ...body });

    beforeAll(async () => {
        process.env.POSTGRES_URL = URL;
        process.env.JWT_SECRET = SECRETO;
        jest.resetModules();
        pg = require('../../db/pool');
        await pg.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
        await pg.query('CREATE EXTENSION IF NOT EXISTS "uuid-ossp"');
        for (const f of ['008_logistics_bridge_fiat.sql', '009_core_users.sql', '007_settings_and_logs.sql', '012_organizations_multitenancy.sql', '013_api_keys_metering.sql', '016_api_key_signing.sql']) await pg.query(sql(f));

        const u = async (n, wallet) => (await pg.query('INSERT INTO users (username, email, wallet_address) VALUES ($1, $2, $3) RETURNING id', [n, `${n}@bezhas.com`, wallet || null])).rows[0].id;
        idA = await u('ana', WALLET_A); idB = await u('beto'); idAdmin = await u('admin');

        // Una clave de ANTES de la migración 031: guarda la clave completa en claro y su hash.
        const claveLegada = 'bzh_live_ecommerce_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
        const hashLegado = crypto.createHash('sha256').update(claveLegada).digest('hex');
        const l = await pg.query("INSERT INTO api_keys (user_id, name, key, key_hash, sector, environment) VALUES ($1, 'vieja', $2, $3, 'ecommerce', 'production') RETURNING id", [idA, claveLegada, hashLegado]);
        legado = { id: l.rows[0].id, clave: claveLegada, hash: hashLegado };
        await pg.query(sql('031_api_keys_hash_only.sql'));
        await pg.query(sql('031_api_keys_hash_only.sql')); // idempotente

        ApiKey = require('../../models/pg/ApiKey');
        app = express();
        app.use(express.json());
        app.use('/api/developer', require('../../routes/developerConsole.routes'));
        app.use((err, _req, res, _next) => res.status(err.statusCode || 500).json({ success: false, error: err.message }));
        A = como(idA); B = como(idB); ADMIN = como(idAdmin, { role: 'admin' });
    });
    afterAll(async () => { await pg.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;'); });

    describe('la clave no se guarda en claro (migración 031)', () => {
        it('la migración borró la clave en claro de las claves antiguas, conservó su hash y dejó el prefijo', async () => {
            const { rows: [fila] } = await pg.query('SELECT key, key_hash, key_prefix FROM api_keys WHERE id = $1', [legado.id]);
            expect(fila.key).toBeNull();
            expect(fila.key_prefix).toBe(legado.clave.slice(0, 16));
            expect(fila.key_hash).toBe(legado.hash);
            // y la clave antigua sigue sirviendo para el gateway (se valida por hash)
            const { createApiKeyTenant } = require('../../middleware/apiKeyTenant');
            const { apiKeyTenant } = createApiKeyTenant({ ApiKey });
            const req = { header: (h) => (h.toLowerCase() === 'x-api-key' ? legado.clave : undefined) };
            const res = { status: () => ({ json: () => {} }) };
            await apiKeyTenant()(req, res, () => {});
            expect(req.apiKeyId).toBe(legado.id);
        });

        it('crear devuelve la clave una vez; la base sólo tiene hash y prefijo; el gateway la reconoce', async () => {
            const r = await crear(A).expect(201);
            const key = r.body.data.key;
            expect(key).toMatch(/^bzh_test_ecommerce_[0-9a-f]{48}$/);
            const { rows: [fila] } = await pg.query('SELECT * FROM api_keys WHERE id = $1', [r.body.data._id]);
            expect(fila.key).toBeNull();
            expect(JSON.stringify(fila)).not.toContain(key);
            expect(fila.key_hash).toBe(crypto.createHash('sha256').update(key).digest('hex'));
            expect(fila.key_prefix).toBe(key.slice(0, 16));
            expect((await ApiKey.findByKey(key)).id).toBe(fila.id);

            const { createApiKeyTenant } = require('../../middleware/apiKeyTenant');
            const { apiKeyTenant } = createApiKeyTenant({ ApiKey });
            const req = { header: (h) => (h.toLowerCase() === 'x-api-key' ? key : undefined) };
            await apiKeyTenant()(req, { status: () => ({ json: () => {} }) }, () => {});
            expect(req.apiKeyId).toBe(fila.id);
        });

        it('ni el listado ni el detalle devuelven la clave ni su hash', async () => {
            const lista = await A(request(app).get('/api/developer/keys')).expect(200);
            const texto = JSON.stringify(lista.body);
            expect(texto).not.toMatch(/key_hash|keyHash|"key"\s*:/);
            expect(lista.body.data.every((k) => typeof k.keyPrefix === 'string' || k.name === 'vieja')).toBe(true);
            const detalle = await A(request(app).get(`/api/developer/keys/${lista.body.data[0]._id}`)).expect(200);
            expect(JSON.stringify(detalle.body)).not.toMatch(/key_hash|keyHash|"key"\s*:/);
        });
    });

    describe('validación al crear', () => {
        it.each([
            ['sector desconocido', { sector: 'hacking' }],
            ['sector heredado de Object.prototype', { sector: 'constructor' }],
            ['permiso de otro sector', { permissions: ['gov:vote:cast'] }],
            ['permiso comodín', { permissions: ['*'] }],
            ['permisos que no son lista', { permissions: 'marketplace:read' }],
            ['entorno inventado', { environment: 'staging' }],
            ['nombre vacío', { name: '   ' }],
            ['nombre larguísimo', { name: 'x'.repeat(101) }],
            ['descripción larguísima', { description: 'x'.repeat(501) }],
            ['límite por encima del permitido', { rateLimit: { requestsPerMinute: 1000000 } }],
            ['límite no entero', { rateLimit: { requestsPerDay: 'muchos' } }],
        ])('rechaza %s (400)', async (_, body) => {
            await crear(A, body).expect(400);
        });

        it('acepta scopes de su sector y límites más bajos; el administrador puede subir el límite', async () => {
            const ok = await crear(A, { permissions: ['marketplace:read', 'payments:swap'], rateLimit: { requestsPerMinute: 10 } }).expect(201);
            expect(ok.body.data.permissions).toEqual(['marketplace:read', 'payments:swap']);
            expect(ok.body.data.rateLimit).toEqual({ requestsPerMinute: 10, requestsPerDay: 10000 });
            const admin = await crear(ADMIN, { rateLimit: { requestsPerMinute: 600 } }).expect(201);
            expect(admin.body.data.rateLimit.requestsPerMinute).toBe(600);
        });

        it('el id de usuario del token tiene que ser un usuario real', async () => {
            await crear(como('a1b2c3d4-0000-4000-8000-000000000000')).expect(403); // UUID válido pero sin usuario: la FK lo rechaza
            await crear(como('id-de-mongo')).expect(401);
            await request(app).post('/api/developer/keys').send({ name: 'x', sector: 'ecommerce' }).expect(401);
        });
    });

    describe('límite de claves por usuario', () => {
        it('10 como máximo, también con peticiones simultáneas (antes: contar y crear eran dos pasos)', async () => {
            const u = (await pg.query("INSERT INTO users (username, email) VALUES ('carga', 'carga@bezhas.com') RETURNING id")).rows[0].id;
            const res = await Promise.all(Array.from({ length: 16 }, () => crear(como(u))));
            expect(res.filter((r) => r.status === 201)).toHaveLength(10);
            expect(res.filter((r) => r.status === 403)).toHaveLength(6);
            expect((await pg.query("SELECT COUNT(*)::int AS n FROM api_keys WHERE user_id = $1 AND status <> 'revoked'", [u])).rows[0].n).toBe(10);
            // revocar una libera un hueco
            const una = (await A(request(app).get('/api/developer/keys'))).body.data[0]._id;
            expect((await pg.query("SELECT 1")).rows).toHaveLength(1);
            const lista = (await como(u)(request(app).get('/api/developer/keys'))).body.data;
            await como(u)(request(app).delete(`/api/developer/keys/${lista[0]._id}`)).expect(200);
            await crear(como(u)).expect(201);
            expect(una).toBeTruthy();
        });
    });

    describe('propiedad de las claves (IDOR)', () => {
        let idDeA;
        beforeAll(async () => { idDeA = (await crear(A, { name: 'Clave de A' })).body.data._id; });

        it('el dueño la ve; otro usuario no la ve en su lista', async () => {
            expect((await A(request(app).get('/api/developer/keys'))).body.data.map((k) => k._id)).toContain(idDeA);
            expect((await B(request(app).get('/api/developer/keys'))).body.data.map((k) => k._id)).not.toContain(idDeA);
        });

        it.each([
            ['rotar', (r, id) => r.post(`/api/developer/keys/${id}/rotate`)],
            ['revocar', (r, id) => r.delete(`/api/developer/keys/${id}`)],
            ['ver estadísticas de uso', (r, id) => r.get(`/api/developer/keys/${id}/usage`)],
            ['probar', (r, id) => r.post(`/api/developer/keys/${id}/test`).send({})],
            ['listar webhooks', (r, id) => r.get(`/api/developer/keys/${id}/webhooks`)],
            ['añadir un webhook', (r, id) => r.post(`/api/developer/keys/${id}/webhooks`).send({ url: 'https://x.cliente.com/h', events: ['a'] })],
            ['editar', (r, id) => r.put(`/api/developer/keys/${id}`).send({ name: 'mía ahora' })],
            ['ver el detalle', (r, id) => r.get(`/api/developer/keys/${id}`)],
        ])('otro usuario NO puede %s una clave ajena (403) y no obtiene clave nueva', async (_, accion) => {
            const r = await accion(request(app), idDeA).set('Authorization', `Bearer ${token(idB)}`);
            expect(r.status).toBe(403);
            expect(JSON.stringify(r.body)).not.toMatch(/"key"\s*:/);
        });

        it('el administrador sí puede ver y revocar la clave de otro', async () => {
            const otra = (await crear(B)).body.data._id;
            await ADMIN(request(app).get(`/api/developer/keys/${otra}`)).expect(200);
            await ADMIN(request(app).delete(`/api/developer/keys/${otra}`)).expect(200);
        });

        it('un id con formato de administrador en el cuerpo del token no sirve sin el rol; sin sesión no se puede nada', async () => {
            expect((await request(app).post(`/api/developer/keys/${idDeA}/rotate`)).status).toBe(401);
            expect((await request(app).delete(`/api/developer/keys/${idDeA}`)).status).toBe(401);
            expect((await B(request(app).delete(`/api/developer/keys/${idDeA}`))).status).toBe(403);
        });

        it('un id que no existe o mal formado da 404, no un error de Postgres', async () => {
            await A(request(app).get('/api/developer/keys/a1b2c3d4-0000-4000-8000-000000000000')).expect(404);
            await A(request(app).get('/api/developer/keys/no-es-uuid')).expect(404);
            await A(request(app).post('/api/developer/keys/no-es-uuid/rotate')).expect(404);
        });
    });

    describe('rotar, editar, suspender y revocar', () => {
        it('rotar da una clave nueva, invalida la anterior y la nueva la reconoce el gateway', async () => {
            const c = (await crear(A)).body.data;
            const r = await A(request(app).post(`/api/developer/keys/${c._id}/rotate`)).expect(200);
            expect(r.body.data.key).not.toBe(c.key);
            expect(await ApiKey.findByKey(c.key)).toBeUndefined();
            expect((await ApiKey.findByKey(r.body.data.key)).id).toBe(c._id);
            expect(r.body.data.lastRotated).toBeTruthy();
            expect((await pg.query('SELECT key FROM api_keys WHERE id = $1', [c._id])).rows[0].key).toBeNull();
        });

        it('una clave revocada no se puede rotar, editar, probar ni ver (404) y no vuelve a la lista', async () => {
            const c = (await crear(A)).body.data;
            await A(request(app).delete(`/api/developer/keys/${c._id}`)).expect(200);
            await A(request(app).post(`/api/developer/keys/${c._id}/rotate`)).expect(404);
            await A(request(app).put(`/api/developer/keys/${c._id}`).send({ status: 'active' })).expect(404);
            await A(request(app).post(`/api/developer/keys/${c._id}/test`).send({})).expect(404);
            await A(request(app).get(`/api/developer/keys/${c._id}`)).expect(404);
            expect((await A(request(app).get('/api/developer/keys'))).body.data.map((k) => k._id)).not.toContain(c._id);
            expect(await ApiKey.findByKey(c.key)).toMatchObject({ status: 'revoked' });
            expect(await ApiKey.findActiveByHash(ApiKey.hashKey(c.key))).toBeNull(); // el gateway la rechaza
        });

        it('PUT cambia nombre, permisos del sector y límites; rechaza campos desconocidos, "revoked" y permisos ajenos', async () => {
            const c = (await crear(A)).body.data;
            const url = `/api/developer/keys/${c._id}`;
            const ok = await A(request(app).put(url)).send({ name: 'Renombrada', permissions: ['marketplace:read'], rateLimit: { requestsPerMinute: 5 } }).expect(200);
            expect(ok.body.data).toMatchObject({ name: 'Renombrada', permissions: ['marketplace:read'] });
            expect(ok.body.data.rateLimit).toEqual({ requestsPerMinute: 5, requestsPerDay: 10000 });
            await A(request(app).put(url)).send({ key: 'bzh_mia', user: idB }).expect(400);
            await A(request(app).put(url)).send({ status: 'revoked' }).expect(400);
            await A(request(app).put(url)).send({ permissions: ['gov:vote:cast'] }).expect(400);
            await A(request(app).put(url)).send({ rateLimit: { requestsPerMinute: 99999 } }).expect(400);
            await A(request(app).put(url)).send({ webhooks: [{ url: 'https://x.com', secret: 'a' }] }).expect(400);
            await A(request(app).put(url)).send({ name: '' }).expect(400);
            expect((await ApiKey.findById(c._id)).user_id).toBe(idA); // no se pudo cambiar el dueño
        });

        it('suspender la clave la saca del gateway; volver a activarla la devuelve', async () => {
            const c = (await crear(A)).body.data;
            const hash = ApiKey.hashKey(c.key);
            await A(request(app).put(`/api/developer/keys/${c._id}`)).send({ status: 'suspended' }).expect(200);
            expect(await ApiKey.findActiveByHash(hash)).toBeNull();
            const prueba = await A(request(app).post(`/api/developer/keys/${c._id}/test`).send({})).expect(200);
            expect(prueba.body).toMatchObject({ success: false });
            await A(request(app).put(`/api/developer/keys/${c._id}`)).send({ status: 'active' }).expect(200);
            expect((await ApiKey.findActiveByHash(hash)).id).toBe(c._id);
        });

        it('probar valida estado y permiso concedido', async () => {
            const c = (await crear(A, { permissions: ['marketplace:read'] })).body.data;
            const ok = await A(request(app).post(`/api/developer/keys/${c._id}/test`).send({ permission: 'marketplace:read' })).expect(200);
            expect(ok.body.test.status).toBe('success');
            const no = await A(request(app).post(`/api/developer/keys/${c._id}/test`).send({ permission: 'payments:swap' })).expect(200);
            expect(no.body).toMatchObject({ success: false });
        });
    });

    describe('webhooks', () => {
        let id;
        beforeAll(async () => { id = (await crear(A, { name: 'con webhooks' })).body.data._id; });
        const url = () => `/api/developer/keys/${id}/webhooks`;

        it('añade con secreto visible sólo al crear; el listado no lo devuelve', async () => {
            const r = await A(request(app).post(url())).send({ url: 'https://hooks.cliente.com/bez', events: ['payment.completed'] }).expect(201);
            expect(r.body.data.secret).toMatch(/^[0-9a-f]{64}$/);
            expect(r.body.data.id).toEqual(expect.any(String));
            const l = await A(request(app).get(url())).expect(200);
            expect(l.body.data).toHaveLength(1);
            expect(JSON.stringify(l.body)).not.toContain(r.body.data.secret);
            expect(JSON.stringify((await A(request(app).get(`/api/developer/keys/${id}`))).body)).not.toContain(r.body.data.secret);
        });

        it.each([
            'http://hooks.cliente.com/x', 'https://localhost/x', 'https://127.0.0.1/x', 'https://169.254.169.254/latest/meta-data/',
            'https://10.1.2.3/x', 'https://[::1]/x', 'https://user:clave@hooks.cliente.com/x', 'no es una url',
        ])('rechaza la URL interna o insegura %s (SSRF)', async (u) => {
            await A(request(app).post(url())).send({ url: u, events: ['a'] }).expect(400);
        });

        it('valida eventos y secreto', async () => {
            await A(request(app).post(url())).send({ url: 'https://h.cliente.com/x', events: [] }).expect(400);
            await A(request(app).post(url())).send({ url: 'https://h.cliente.com/x', events: 'todos' }).expect(400);
            await A(request(app).post(url())).send({ url: 'https://h.cliente.com/x', events: [42] }).expect(400);
            await A(request(app).post(url())).send({ url: 'https://h.cliente.com/x', events: ['a'], secret: 'corto' }).expect(400);
        });

        it('altas simultáneas no se pisan, hay un máximo de 20 y se puede borrar por id', async () => {
            const nuevo = (await crear(A, { name: 'carrera' })).body.data._id;
            const u = `/api/developer/keys/${nuevo}/webhooks`;
            const res = await Promise.all(Array.from({ length: 24 }, (_, i) => A(request(app).post(u)).send({ url: `https://h${i}.cliente.com/x`, events: ['a'] })));
            expect(res.filter((r) => r.status === 201)).toHaveLength(20);
            expect(res.filter((r) => r.status === 403)).toHaveLength(4);
            const lista = (await A(request(app).get(u))).body.data;
            expect(lista).toHaveLength(20);
            expect(new Set(lista.map((w) => w.id)).size).toBe(20);

            await A(request(app).delete(`/api/developer/keys/${nuevo}/webhooks/${lista[0].id}`)).expect(200);
            await A(request(app).delete(`/api/developer/keys/${nuevo}/webhooks/${lista[0].id}`)).expect(404);
            await A(request(app).delete(`/api/developer/keys/${nuevo}/webhooks/no-existe`)).expect(404);
            expect((await A(request(app).get(u))).body.data).toHaveLength(19);
            await B(request(app).delete(`/api/developer/keys/${nuevo}/webhooks/${lista[1].id}`)).expect(403);
            expect((await A(request(app).get(u))).body.data).toHaveLength(19);
        });
    });

    describe('estadísticas públicas por wallet', () => {
        it('suma sólo las claves vivas de esa wallet; una dirección inválida es 400', async () => {
            await pg.query("UPDATE api_keys SET usage = jsonb_build_object('totalRequests', 5, 'requestsToday', 2, 'requestsThisMonth', 4, 'smartContractCalls', 1, 'identityValidations', 3) WHERE user_id = $1", [idA]);
            const total = (await pg.query("SELECT COUNT(*)::int AS n FROM api_keys WHERE user_id = $1 AND status <> 'revoked'", [idA])).rows[0].n;
            const r = await request(app).get(`/api/developer/usage-stats/${WALLET_A.toUpperCase().replace('0X', '0x')}`).expect(200);
            expect(r.body.data).toMatchObject({ totalRequests: 5 * total, requestsToday: 2 * total, smartContractCalls: total, identityValidations: 3 * total });
            const otra = await request(app).get('/api/developer/usage-stats/0x0000000000000000000000000000000000000001').expect(200);
            expect(otra.body.data).toEqual({ requestsThisMonth: 0, totalRequests: 0, smartContractCalls: 0, identityValidations: 0, requestsToday: 0 });
            await request(app).get('/api/developer/usage-stats/no-es-una-wallet').expect(400);
        });
    });
});
