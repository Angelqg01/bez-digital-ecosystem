/**
 * Administración de usuarios, roles y baneo sobre un Postgres REAL (migración 033). Se salta sin base de pruebas:
 *
 *   docker run -d --name pgtest -e POSTGRES_PASSWORD=test -e POSTGRES_DB=t -p 54330:5432 postgres:16-alpine
 *   HUB_TEST_PG_URL=postgres://postgres:test@localhost:54330/t pnpm exec jest --env=node tests/integration/admin-users-pg.test.js
 *
 * Hace DROP SCHEMA public CASCADE: usar SÓLO una base desechable.
 */
const fs = require('fs');
const path = require('path');
const express = require('express');
const request = require('supertest');
const jwt = require('jsonwebtoken');
const bcrypt = require('bcryptjs');

const URL = process.env.HUB_TEST_PG_URL;
const d = URL ? describe : describe.skip;
const sql = (f) => fs.readFileSync(path.join(__dirname, '..', '..', 'db', 'migrations', f), 'utf8');
const SECRETO = 'test-secret-key-for-jwt';
const W = (n) => `0x${String(n).repeat(40)}`;
const NO_EXISTE = 'a1b2c3d4-0000-4000-8000-000000000000';

d('administración de usuarios sobre Postgres', () => {
    let pg; let app; let User; let ids;
    const token = (id) => jwt.sign({ id }, SECRETO, { expiresIn: '1h' });
    const como = (clave) => ({ Authorization: `Bearer ${token(ids[clave])}` });
    const fila = async (clave) => (await pg.query('SELECT * FROM users WHERE id = $1', [ids[clave]])).rows[0];
    const auditoria = async (accion, clave) => (await pg.query('SELECT * FROM audit_logs WHERE action = $1 AND resource_id = $2 ORDER BY created_at', [accion, ids[clave]])).rows;

    beforeAll(async () => {
        process.env.POSTGRES_URL = URL;
        process.env.JWT_SECRET = SECRETO;
        process.env.SUPER_ADMIN_WALLETS = W(9);
        process.env.ADMIN_WALLETS = '';
        jest.resetModules();
        pg = require('../../db/pool');
        await pg.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
        await pg.query('CREATE EXTENSION IF NOT EXISTS "uuid-ossp"');
        for (const f of ['008_logistics_bridge_fiat.sql', '009_core_users.sql', '007_settings_and_logs.sql', '032_user_profiles_activity.sql', '033_user_moderation.sql']) await pg.query(sql(f));
        await pg.query(sql('033_user_moderation.sql')); // idempotente
        User = require('../../models/pg/User');

        const nuevo = async (nombre, wallet, roles, extra = {}) => (await pg.query(
            'INSERT INTO users (username, email, wallet_address, roles, subscription) VALUES ($1, $2, $3, $4::jsonb, $5) RETURNING id',
            [nombre, `${nombre}@bezhas.com`, wallet, JSON.stringify(roles), extra.subscription || 'FREE'])).rows[0].id;
        ids = {
            sup: await nuevo('superadmin', W(9), ['USER', 'ADMIN']),
            adm: await nuevo('admin', W(1), ['USER', 'ADMIN']),
            adm2: await nuevo('admin2', W(2), ['USER', 'ADMIN']),
            dev: await nuevo('desarrollador', W(3), ['USER', 'DEVELOPER']),
            mod: await nuevo('moderadora', W(4), ['USER', 'MODERATOR']),
            u1: await nuevo('ana', W(5), ['USER']),
            u2: await nuevo('beto', W(6), ['USER'], { subscription: 'PREMIUM' }),
            u3: await nuevo('50%_oferta', W(7), ['USER']),
            sinwallet: null
        };
        ids.sinwallet = (await pg.query("INSERT INTO users (username, email, roles) VALUES ('sinwallet', 'sinwallet@bezhas.com', '[\"USER\"]'::jsonb) RETURNING id")).rows[0].id;

        app = express();
        app.use(express.json());
        app.use('/api/admin/users', require('../../routes/admin.users.routes'));
        const { protect, requireAuth, requireModerator, requireOwnership } = require('../../middleware/auth.middleware');
        app.get('/p/protegida', protect, (req, res) => res.json({ ok: true }));
        app.get('/p/moderacion', requireAuth, requireModerator, (req, res) => res.json({ ok: true }));
        app.get('/p/propio/:address', requireAuth, requireOwnership, (req, res) => res.json({ ok: true }));
    });
    afterAll(async () => { await pg.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;'); });

    describe('quién es administrador', () => {
        it('el rol sale de `roles` (antes `role` no existía en Postgres y requireAdmin rechazaba a todos)', async () => {
            expect((await User.findById(ids.adm)).role).toBe('ADMIN');
            expect((await User.findById(ids.dev)).role).toBe('DEVELOPER');
            expect((await User.findById(ids.mod)).role).toBe('MODERATOR');
            expect((await User.findById(ids.u1)).role).toBe('USER');
        });

        it('sin sesión 401; usuario normal, moderador y DESARROLLADOR 403; administrador 200', async () => {
            await request(app).get('/api/admin/users').expect(401);
            await request(app).get('/api/admin/users').set(como('u1')).expect(403);
            await request(app).get('/api/admin/users').set(como('mod')).expect(403);
            await request(app).get('/api/admin/users').set(como('dev')).expect(403);   // antes un DEVELOPER pasaba por administrador
            await request(app).get('/api/admin/users').set(como('adm')).expect(200);
        });

        it('requireModerator admite moderadores y administradores, no desarrolladores', async () => {
            await request(app).get('/p/moderacion').set(como('mod')).expect(200);
            await request(app).get('/p/moderacion').set(como('adm')).expect(200);
            await request(app).get('/p/moderacion').set(como('dev')).expect(403);
            await request(app).get('/p/moderacion').set(como('u1')).expect(403);
        });

        it('requireOwnership no revienta con una cuenta sin wallet (antes TypeError → 500) y deja pasar a un administrador', async () => {
            await request(app).get(`/p/propio/${W(5)}`).set(como('sinwallet')).expect(403);
            await request(app).get(`/p/propio/${W(5)}`).set(como('u1')).expect(200);
            await request(app).get(`/p/propio/${W(5)}`).set(como('u2')).expect(403);
            await request(app).get(`/p/propio/${W(5)}`).set(como('adm')).expect(200);
        });
    });

    describe('listado', () => {
        const lista = (q = '', quien = 'adm') => request(app).get(`/api/admin/users${q}`).set(como(quien));

        it('no devuelve contraseñas, claves ni secretos 2FA', async () => {
            await pg.query("UPDATE users SET password = 'hash-secreto', two_factor_secret = 'totp-secreto' WHERE id = $1", [ids.u1]);
            const r = await lista().expect(200);
            expect(JSON.stringify(r.body)).not.toMatch(/hash-secreto|totp-secreto|password|two_factor/i);
            expect(r.body.users.find((u) => u.username === 'ana')).toMatchObject({ role: 'USER', isBanned: false, isVerified: false });
        });

        it('filtra por rol más alto: USER no incluye administradores ni desarrolladores', async () => {
            const usuarios = (await lista('?role=USER').expect(200)).body.users.map((u) => u.username).sort();
            expect(usuarios).toEqual(['50%_oferta', 'ana', 'beto', 'sinwallet']);
            expect((await lista('?role=ADMIN')).body.users.map((u) => u.username).sort()).toEqual(['admin', 'admin2', 'superadmin']);
            expect((await lista('?role=DEVELOPER')).body.users.map((u) => u.username)).toEqual(['desarrollador']);
            expect((await lista('?role=MODERATOR')).body.users.map((u) => u.username)).toEqual(['moderadora']);
            await lista('?role=HACKER').expect(400);
        });

        it('filtra por suscripción, verificado y baneado', async () => {
            expect((await lista('?subscription=PREMIUM')).body.users.map((u) => u.username)).toEqual(['beto']);
            expect((await lista('?isBanned=true')).body.total).toBe(0);
            expect((await lista('?isVerified=false')).body.total).toBe(9);
            await lista('?subscription=GRATIS').expect(400);
        });

        it('la búsqueda no distingue mayúsculas, mira varios campos y trata % y _ como texto, no como comodines', async () => {
            expect((await lista('?search=ANA')).body.users.map((u) => u.username)).toEqual(['ana']);
            expect((await lista(`?search=${W(6)}`)).body.users.map((u) => u.username)).toEqual(['beto']);
            expect((await lista('?search=beto@bezhas')).body.users.map((u) => u.username)).toEqual(['beto']);
            expect((await lista('?search=%25')).body.users.map((u) => u.username)).toEqual(['50%_oferta']);   // «%» literal
            expect((await lista('?search=_')).body.users.map((u) => u.username)).toEqual(['50%_oferta']);     // «_» literal
            expect((await lista("?search=' OR 1=1 --")).body.total).toBe(0);
        });

        it('pagina y acota el tamaño de página', async () => {
            const p1 = await lista('?limit=3&page=1').expect(200);
            const p2 = await lista('?limit=3&page=2').expect(200);
            expect(p1.body).toMatchObject({ total: 9, limit: 3, page: 1 });
            expect(p1.body.users).toHaveLength(3);
            expect(p1.body.users.map((u) => u._id)).not.toEqual(expect.arrayContaining(p2.body.users.map((u) => u._id)));
            expect((await lista('?limit=100000')).body.limit).toBe(100);
            expect((await lista('?limit=-5&page=abc')).body).toMatchObject({ limit: 50, page: 1 });
        });

        it('el detalle: 404 con un id mal formado o inexistente', async () => {
            const ok = await request(app).get(`/api/admin/users/${ids.u2}`).set(como('adm')).expect(200);
            expect(ok.body.user).toMatchObject({ username: 'beto', subscription: 'PREMIUM', role: 'USER' });
            await request(app).get('/api/admin/users/no-es-uuid').set(como('adm')).expect(404);
            await request(app).get(`/api/admin/users/${NO_EXISTE}`).set(como('adm')).expect(404);
        });
    });

    describe('cambiar rol, suscripción y verificación (PUT)', () => {
        const put = (clave, body, quien = 'adm') => request(app).put(`/api/admin/users/${ids[clave]}`).set(como(quien)).send(body);

        it('un administrador cambia rol (no ADMIN), suscripción y verificación; queda en la auditoría', async () => {
            const r = await put('u1', { role: 'MODERATOR', subscription: 'VIP', isVerified: true }).expect(200);
            expect(r.body.user).toMatchObject({ role: 'MODERATOR', subscription: 'VIP', isVerified: true });
            expect(await fila('u1')).toMatchObject({ subscription: 'VIP', is_verified: true });
            expect((await fila('u1')).roles).toEqual(['USER', 'MODERATOR']);
            const [a] = await auditoria('USER_UPDATED', 'u1');
            expect(a.previous_state).toMatchObject({ role: 'USER', subscription: 'FREE', isVerified: false });
            expect(a.new_state).toMatchObject({ role: 'MODERATOR', subscription: 'VIP', isVerified: true });
            expect(a.user_id).toBe(ids.adm);
            await put('u1', { role: 'USER', subscription: 'FREE', isVerified: false }).expect(200);
        });

        it('un administrador normal NO puede crear ni destituir administradores; un Super Admin sí', async () => {
            await put('u1', { role: 'ADMIN' }).expect(403);
            expect((await fila('u1')).roles).toEqual(['USER']);
            await put('adm2', { role: 'USER' }).expect(403);
            expect((await fila('adm2')).roles).toEqual(['USER', 'ADMIN']);
            await put('u1', { role: 'ADMIN' }, 'sup').expect(200);
            expect((await fila('u1')).roles).toEqual(['USER', 'ADMIN']);
            await put('u1', { role: 'USER' }, 'sup').expect(200);
        });

        it('un Super Admin está protegido: nadie lo modifica desde aquí', async () => {
            await put('sup', { subscription: 'FREE' }).expect(403);
            await put('sup', { role: 'USER' }, 'sup').expect(403);
            expect((await fila('sup')).roles).toEqual(['USER', 'ADMIN']);
        });

        it('nadie se baja el rol ni se banea a sí mismo', async () => {
            await put('adm', { role: 'USER' }, 'adm').expect(400);
            await put('adm', { isBanned: true }, 'adm').expect(400);
            expect((await fila('adm')).is_banned).toBe(false);
        });

        it.each([
            ['rol inventado', { role: 'SUPERUSUARIO' }], ['suscripción inventada', { subscription: 'GRATIS' }],
            ['isVerified que no es booleano', { isVerified: 'sí' }], ['isBanned que no es booleano', { isBanned: 1 }],
        ])('rechaza %s (400)', async (_, body) => { await put('u2', body).expect(400); });

        it('un id mal formado o inexistente es 404; los campos ajenos al esquema no se escriben', async () => {
            await request(app).put('/api/admin/users/no-es-uuid').set(como('adm')).send({ subscription: 'VIP' }).expect(404);
            await request(app).put(`/api/admin/users/${NO_EXISTE}`).set(como('adm')).send({ subscription: 'VIP' }).expect(404);
            await put('u2', { subscription: 'PREMIUM', password: 'x', wallet_address: W(1), roles: ['ADMIN'] }).expect(200);
            expect(await fila('u2')).toMatchObject({ wallet_address: W(6), password: null });
            expect((await fila('u2')).roles).toEqual(['USER']);
        });

        it('un usuario normal no puede usar ninguna de estas rutas', async () => {
            await put('u2', { subscription: 'VIP' }, 'u1').expect(403);
            await request(app).post(`/api/admin/users/${ids.u2}/ban`).set(como('u1')).send({}).expect(403);
            await request(app).post(`/api/admin/users/${ids.u2}/password`).set(como('u1')).send({ password: 'nuevaclave123' }).expect(403);
            await request(app).post(`/api/admin/users/${ids.u2}/verify`).set(como('u1')).send({}).expect(403);
            await request(app).get('/api/admin/users/stats/overview').set(como('u1')).expect(403);
        });
    });

    describe('baneo', () => {
        const ban = (clave, body = {}, quien = 'adm') => request(app).post(`/api/admin/users/${ids[clave]}/ban`).set(como(quien)).send(body);

        it('banear guarda cuándo, quién y por qué; la cuenta baneada deja de entrar por requireAuth Y por protect', async () => {
            await request(app).get('/api/admin/users').set(como('u2')).expect(403);     // aún no baneado: 403 por no ser admin
            await request(app).get('/p/protegida').set(como('u2')).expect(200);
            const r = await ban('u2', { reason: 'spam repetido' }).expect(200);
            expect(r.body.user.isBanned).toBe(true);
            expect(await fila('u2')).toMatchObject({ is_banned: true, ban_reason: 'spam repetido', banned_by: ids.adm });
            expect((await fila('u2')).banned_at).toBeTruthy();
            // con `protect` antes sólo se comprobaba en requireAuth: un baneado seguía entrando
            const viaProtect = await request(app).get('/p/protegida').set(como('u2')).expect(403);
            expect(viaProtect.body.error).toMatch(/banned/i);
            await request(app).get('/p/moderacion').set(como('u2')).expect(403);
            expect((await auditoria('USER_BANNED', 'u2'))[0].new_state).toMatchObject({ isBanned: true, reason: 'spam repetido' });
        });

        it('desbanear lo devuelve y borra los datos del baneo', async () => {
            await ban('u2', { ban: false }).expect(200);
            expect(await fila('u2')).toMatchObject({ is_banned: false, ban_reason: null, banned_by: null, banned_at: null });
            await request(app).get('/p/protegida').set(como('u2')).expect(200);
            expect(await auditoria('USER_UNBANNED', 'u2')).toHaveLength(1);
        });

        it('no se banea a uno mismo, a un Super Admin, ni (un administrador normal) a otro administrador', async () => {
            await ban('adm', {}, 'adm').expect(400);
            await ban('sup').expect(403);
            await ban('adm2').expect(403);
            expect((await fila('adm2')).is_banned).toBe(false);
            await ban('adm2', {}, 'sup').expect(200);
            await request(app).get('/api/admin/users').set(como('adm2')).expect(403);   // un administrador baneado ya no administra
            await ban('adm2', { ban: false }, 'sup').expect(200);
        });

        it('valida el cuerpo y un id mal formado', async () => {
            await ban('u1', { ban: 'si' }).expect(400);
            await ban('u1', { reason: 'x'.repeat(501) }).expect(400);
            await ban('u1', { reason: 42 }).expect(400);
            await request(app).post('/api/admin/users/no-es-uuid/ban').set(como('adm')).send({}).expect(404);
            expect((await fila('u1')).is_banned).toBe(false);
        });

        it('banear y desbanear a la vez deja un estado coherente', async () => {
            await Promise.all(Array.from({ length: 10 }, (_, i) => ban('u3', { ban: i % 2 === 0, reason: 'r' })));
            const f = await fila('u3');
            expect(f.is_banned === (f.ban_reason !== null) && f.is_banned === (f.banned_at !== null)).toBe(true);
            await ban('u3', { ban: false }).expect(200);
        });
    });

    describe('contraseña', () => {
        const pass = (clave, body, quien = 'adm') => request(app).post(`/api/admin/users/${ids[clave]}/password`).set(como(quien)).send(body);

        it('guarda un hash bcrypt, no la contraseña, y ni la respuesta ni la auditoría la contienen', async () => {
            const r = await pass('u1', { password: 'una-clave-larga-1' }).expect(200);
            expect(JSON.stringify(r.body)).not.toContain('una-clave-larga-1');
            const guardada = (await fila('u1')).password;
            expect(guardada).not.toBe('una-clave-larga-1');
            expect(await bcrypt.compare('una-clave-larga-1', guardada)).toBe(true);
            const [a] = await auditoria('USER_PASSWORD_RESET', 'u1');
            expect(JSON.stringify(a)).not.toMatch(/una-clave-larga-1|\$2[aby]\$/);
        });

        it.each([['corta', 'abc123'], ['siete caracteres', '1234567'], ['no es texto', 12345678], ['larguísima', 'x'.repeat(129)]])('rechaza una contraseña %s (400)', async (_, password) => {
            const antes = (await fila('u1')).password;
            await pass('u1', { password }).expect(400);
            expect((await fila('u1')).password).toBe(antes);
        });

        it('no se cambia la de un Super Admin; la de otro administrador sólo la cambia un Super Admin', async () => {
            await pass('sup', { password: 'otra-clave-larga-1' }).expect(403);
            await pass('adm2', { password: 'otra-clave-larga-1' }).expect(403);
            await pass('adm2', { password: 'otra-clave-larga-1' }, 'sup').expect(200);
            await request(app).post('/api/admin/users/no-es-uuid/password').set(como('adm')).send({ password: 'otra-clave-larga-1' }).expect(404);
        });
    });

    describe('verificación y estadísticas', () => {
        it('verifica y quita la verificación; el cuerpo tiene que ser booleano', async () => {
            const v = (clave, body) => request(app).post(`/api/admin/users/${ids[clave]}/verify`).set(como('adm')).send(body);
            expect((await v('u1', {}).expect(200)).body.user.isVerified).toBe(true);
            expect((await fila('u1')).is_verified).toBe(true);
            expect((await v('u1', { verify: false }).expect(200)).body.user.isVerified).toBe(false);
            await v('u1', { verify: 'sí' }).expect(400);
            expect(await auditoria('USER_VERIFIED', 'u1')).toHaveLength(1);
        });

        it('las estadísticas cuadran con la base', async () => {
            await pg.query("UPDATE users SET is_verified = false, is_banned = false, subscription = 'FREE'"); // estado conocido (ensureSuperAdminRole verifica y sube a PREMIUM al Super Admin al iniciar sesión)
            await pg.query("UPDATE users SET subscription = 'PREMIUM' WHERE id = $1", [ids.u2]);
            await pg.query('UPDATE users SET is_verified = true WHERE id = ANY($1)', [[ids.u2, ids.u3]]);
            await pg.query("UPDATE users SET is_banned = true WHERE id = $1", [ids.u3]);
            const r = await request(app).get('/api/admin/users/stats/overview').set(como('adm')).expect(200);
            expect(r.body.stats).toMatchObject({ total: 9, verified: 2, banned: 1, active: 8 });
            expect(r.body.stats.byRole).toMatchObject({ ADMIN: 3, MODERATOR: 1, DEVELOPER: 1, USER: 4 });
            expect(r.body.stats.bySubscription).toMatchObject({ FREE: 8, PREMIUM: 1 });
            expect(Object.values(r.body.stats.byRole).reduce((a, b) => a + b, 0)).toBe(r.body.stats.total);
        });

        it('los errores 500 no devuelven el mensaje interno', async () => {
            const original = User.listForAdmin;
            User.listForAdmin = async () => { throw new Error('detalle-interno-secreto: password=abc'); };
            try {
                const r = await request(app).get('/api/admin/users').set(como('adm')).expect(500);
                expect(JSON.stringify(r.body)).not.toContain('detalle-interno-secreto');
            } finally { User.listForAdmin = original; }
        });
    });
});
