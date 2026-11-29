/**
 * Perfil y actividad de usuario sobre un Postgres REAL (migración 032). Se salta sin base de pruebas:
 *
 *   docker run -d --name pgtest -e POSTGRES_PASSWORD=test -e POSTGRES_DB=t -p 54330:5432 postgres:16-alpine
 *   HUB_TEST_PG_URL=postgres://postgres:test@localhost:54330/t pnpm exec jest --env=node tests/integration/users-pg.test.js
 *
 * Hace DROP SCHEMA public CASCADE: usar SÓLO una base desechable.
 */
const fs = require('fs');
const path = require('path');
const express = require('express');
const request = require('supertest');
const jwt = require('jsonwebtoken');

const URL = process.env.HUB_TEST_PG_URL;
const d = URL ? describe : describe.skip;
const sql = (f) => fs.readFileSync(path.join(__dirname, '..', '..', 'db', 'migrations', f), 'utf8');
const SECRETO = 'test-secret-key-for-jwt';
const W_ANA = '0x1111111111111111111111111111111111111111';
const W_BETO = '0x2222222222222222222222222222222222222222';
const W_ADMIN = '0x3333333333333333333333333333333333333333';
const W_NADIE = '0x4444444444444444444444444444444444444444';

d('perfil y actividad de usuario sobre Postgres', () => {
    let pg; let app; let User; let UserActivity; let ana; let beto; let admin;
    const token = (id) => jwt.sign({ id }, SECRETO, { expiresIn: '1h' });
    const con = (id) => ({ Authorization: `Bearer ${token(id)}` });
    const cuenta = async (n) => (await pg.query('SELECT * FROM users WHERE id = $1', [n])).rows[0];

    beforeAll(async () => {
        process.env.POSTGRES_URL = URL;
        process.env.JWT_SECRET = SECRETO;
        process.env.ADMIN_WALLETS = W_ADMIN;     // la cuenta de administrador que ensureSuperAdminRole ascenderá
        jest.resetModules();
        pg = require('../../db/pool');
        await pg.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
        await pg.query('CREATE EXTENSION IF NOT EXISTS "uuid-ossp"');
        for (const f of ['008_logistics_bridge_fiat.sql', '009_core_users.sql', '032_user_profiles_activity.sql']) await pg.query(sql(f));
        await pg.query(sql('032_user_profiles_activity.sql')); // idempotente
        User = require('../../models/pg/User');
        UserActivity = require('../../models/pg/UserActivity');
        const nuevo = async (username, email, wallet) => (await pg.query('INSERT INTO users (username, email, wallet_address) VALUES ($1, $2, $3) RETURNING id', [username, email, wallet])).rows[0].id;
        ana = await nuevo('ana', 'ana@bezhas.com', W_ANA);
        beto = await nuevo('beto', 'beto@bezhas.com', W_BETO);
        admin = await nuevo('admin', 'admin@bezhas.com', W_ADMIN);

        app = express();
        app.use(express.json());
        app.use('/api/users', require('../../routes/users.routes'));
    });
    afterAll(async () => { await pg.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;'); });

    describe('GET /profile/:address (público)', () => {
        it('un perfil que no existe es 404 y NO se crea un usuario (antes cada consulta creaba uno)', async () => {
            const antes = (await pg.query('SELECT COUNT(*)::int AS n FROM users')).rows[0].n;
            await request(app).get(`/api/users/profile/${W_NADIE}`).expect(404);
            expect((await pg.query('SELECT COUNT(*)::int AS n FROM users')).rows[0].n).toBe(antes);
            await request(app).get('/api/users/profile/no-es-una-wallet').expect(400);
        });

        it('el perfil público NO lleva email, roles ni suscripción', async () => {
            const r = await request(app).get(`/api/users/profile/${W_ANA}`).expect(200);
            expect(r.body.profile).toMatchObject({ address: W_ANA, username: 'ana' });
            for (const privado of ['email', 'role', 'roles', 'subscription']) expect(r.body.profile).not.toHaveProperty(privado);
            expect(JSON.stringify(r.body)).not.toContain('ana@bezhas.com');
        });

        it('la búsqueda no distingue mayúsculas, y el dueño ve además sus datos privados; otro usuario no', async () => {
            const mayus = `0x${W_ANA.slice(2).toUpperCase()}`;
            const dueno = await request(app).get(`/api/users/profile/${mayus}`).set(con(ana)).expect(200);
            expect(dueno.body.profile).toMatchObject({ email: 'ana@bezhas.com', role: 'USER' });
            const ajeno = await request(app).get(`/api/users/profile/${W_ANA}`).set(con(beto)).expect(200);
            expect(ajeno.body.profile).not.toHaveProperty('email');
            const basura = await request(app).get(`/api/users/profile/${W_ANA}`).set({ Authorization: 'Bearer basura' }).expect(200); // un token roto no rompe lo público
            expect(basura.body.profile).not.toHaveProperty('email');
        });
    });

    describe('PUT /profile/:address', () => {
        const put = (wallet, body, quien) => { const r = request(app).put(`/api/users/profile/${wallet}`); return (quien ? r.set(con(quien)) : r).send(body); };

        it('sin sesión es 401 y no cambia nada (antes cualquiera editaba el perfil de cualquiera)', async () => {
            await put(W_ANA, { username: 'hackeada', email: 'robada@mal.com', bio: 'pwned' }).expect(401);
            expect(await cuenta(ana)).toMatchObject({ username: 'ana', email: 'ana@bezhas.com' });
        });

        it('con la sesión de OTRO usuario es 403 y no cambia nada', async () => {
            await put(W_ANA, { bio: 'la cambia beto' }, beto).expect(403);
            expect((await cuenta(ana)).bio).toBeNull();
        });

        it('el dueño actualiza su perfil y queda guardado en columnas reales', async () => {
            const r = await put(W_ANA, { firstName: 'Ana', lastName: 'López', bio: 'Hola', avatarUrl: 'https://img.bezhas.com/a.png', coverUrl: 'https://img.bezhas.com/c.png', interests: ['defi', 'rwa'] }, ana).expect(200);
            expect(r.body.profile).toMatchObject({ firstName: 'Ana', lastName: 'López', bio: 'Hola', interests: ['defi', 'rwa'], email: 'ana@bezhas.com' });
            expect(await cuenta(ana)).toMatchObject({ first_name: 'Ana', last_name: 'López', bio: 'Hola', profile_image: 'https://img.bezhas.com/a.png', cover_image: 'https://img.bezhas.com/c.png', interests: ['defi', 'rwa'] });
        });

        it('los campos que no son de perfil (rol, wallet, contraseña, saldo) se ignoran', async () => {
            await put(W_ANA, { bio: 'sigue', role: 'ADMIN', roles: ['ADMIN'], wallet_address: W_BETO, password: 'x', is_vip: true, subscription: 'VIP' }, ana).expect(200);
            expect(await cuenta(ana)).toMatchObject({ wallet_address: W_ANA, subscription: 'FREE', is_vip: false, password: null });
            expect((await cuenta(ana)).roles).toEqual(['USER']);
        });

        it.each([
            ['username corto', { username: 'ab' }], ['username largo', { username: 'x'.repeat(21) }], ['email inválido', { email: 'no-es-email' }],
            ['avatar que no es URL', { avatarUrl: 'no-es-url' }], ['avatar con javascript: (XSS)', { avatarUrl: 'javascript:alert(1)' }],
            ['portada con data: (XSS)', { coverUrl: 'data:text/html,<script>alert(1)</script>' }], ['avatar ftp', { avatarUrl: 'ftp://x.com/a.png' }], ['bio larguísima', { bio: 'x'.repeat(501) }], ['intereses que no son lista', { interests: 'defi' }],
        ])('rechaza %s (400)', async (_, body) => { await put(W_ANA, body, ana).expect(400); });

        it('un username o email ya en uso es 409 y no cambia nada', async () => {
            const a = await put(W_ANA, { username: 'beto' }, ana).expect(409);
            expect(a.body.field).toBe('username');
            await put(W_ANA, { username: 'BETO' }, ana).expect(409);   // tampoco con otras mayúsculas
            const b = await put(W_ANA, { email: 'beto@bezhas.com' }, ana).expect(409);
            expect(b.body.field).toBe('email');
            expect(await cuenta(ana)).toMatchObject({ username: 'ana', email: 'ana@bezhas.com' });
        });

        it('cambiar el email lo deja sin verificar; repetir el mismo no', async () => {
            await pg.query('UPDATE users SET is_email_verified = true WHERE id = $1', [ana]);
            await put(W_ANA, { email: 'ana@bezhas.com' }, ana).expect(200);
            expect((await cuenta(ana)).is_email_verified).toBe(true);
            await put(W_ANA, { email: 'ana2@bezhas.com' }, ana).expect(200);
            expect((await cuenta(ana)).is_email_verified).toBe(false);
            await put(W_ANA, { email: '' }, ana).expect(200);
            expect((await cuenta(ana)).email).toBeNull();
            await put(W_ANA, { email: 'ana@bezhas.com' }, ana).expect(200);
        });
    });

    describe('seguimiento de actividad (persistido, acotado y sólo del dueño)', () => {
        const post = (ruta, body, quien) => { const r = request(app).post(`/api/users/${ruta}`); return (quien ? r.set(con(quien)) : r).send(body); };

        it('sin sesión es 401; con la dirección de otra cuenta es 403', async () => {
            await post('track-visit', { address: W_ANA, page: 'about' }).expect(401);
            await post('track-visit', { address: W_ANA }, beto).expect(403);
            await post('track-interaction', { address: W_ANA, action: 'x' }, beto).expect(403);
            await post('sync-activity', { address: W_ANA }, beto).expect(403);
            await post('track-visit', {}, ana).expect(400);
            await post('track-visit', { address: 'no-es-wallet' }, ana).expect(400);
            expect((await UserActivity.statsOnly(ana)).totalVisits).toBe(0);
        });

        it('25 visitas simultáneas suman 25 (contador atómico) y quedan en el historial', async () => {
            await Promise.all(Array.from({ length: 25 }, () => post('track-visit', { address: W_ANA, page: 'about' }, ana).expect(200)));
            const s = await UserActivity.statsOnly(ana);
            expect(s.totalVisits).toBe(25);
            expect(s.lastVisit).toBeTruthy();
            const r = await request(app).get(`/api/users/stats/${W_ANA}`).set(con(ana)).expect(200);
            expect(r.body.stats).toMatchObject({ totalVisits: 25, totalActivities: 25, activityByType: { page_visit: 25 } });
        });

        it('sync: las secciones son un máximo, el tiempo y las interacciones se suman', async () => {
            await post('sync-activity', { address: W_ANA, sectionsViewed: 5, timeSpent: 100, interactions: 3 }, ana).expect(200);
            const r = await post('sync-activity', { address: W_ANA, sectionsViewed: 2, timeSpent: 50, interactions: 1 }, ana).expect(200);
            expect(r.body.profile.stats).toMatchObject({ sectionsViewed: 5, totalTimeSpent: 150, totalInteractions: 4 });
        });

        it.each([
            ['tiempo desorbitado', { timeSpent: 999999999 }], ['tiempo negativo', { timeSpent: -5 }], ['tiempo decimal', { timeSpent: 1.5 }],
            ['tiempo en texto', { timeSpent: '100' }], ['demasiadas interacciones', { interactions: 100000 }], ['secciones imposibles', { sectionsViewed: 10 ** 9 }],
        ])('sync rechaza %s (400) y no toca los contadores', async (_, body) => {
            const antes = await UserActivity.statsOnly(ana);
            await post('sync-activity', { address: W_ANA, ...body }, ana).expect(400);
            expect(await UserActivity.statsOnly(ana)).toEqual(antes);
        });

        it('interacción: exige acción, acota longitudes y el tamaño de metadata', async () => {
            await post('track-interaction', { address: W_ANA, action: 'section_view', sectionId: 'hero', metadata: { a: 1 } }, ana).expect(200);
            await post('track-interaction', { address: W_ANA }, ana).expect(400);
            await post('track-interaction', { address: W_ANA, action: 'x'.repeat(101) }, ana).expect(400);
            await post('track-interaction', { address: W_ANA, action: 'a', metadata: { grande: 'x'.repeat(5000) } }, ana).expect(400);
            await post('track-interaction', { address: W_ANA, action: 'a', metadata: [1, 2] }, ana).expect(400);
            await post('track-interaction', { address: W_ANA, action: { $ne: 1 } }, ana).expect(400);
        });

        it('el historial es sólo del dueño, se puede filtrar por tipo y no admite tipos inventados', async () => {
            await request(app).get(`/api/users/activity/${W_ANA}`).expect(401);
            await request(app).get(`/api/users/activity/${W_ANA}`).set(con(beto)).expect(403);
            await request(app).get(`/api/users/stats/${W_ANA}`).set(con(beto)).expect(403);
            const todas = await request(app).get(`/api/users/activity/${W_ANA}?limit=1000`).set(con(ana)).expect(200);
            expect(todas.body.total).toBeGreaterThan(25);
            expect(todas.body.activities[0]).toHaveProperty('timestamp');
            const inter = await request(app).get(`/api/users/activity/${W_ANA}?type=interaction`).set(con(ana)).expect(200);
            expect(inter.body.activities.every((a) => a.type === 'interaction')).toBe(true);
            expect(inter.body.activities[0]).toMatchObject({ action: 'section_view', sectionId: 'hero' });
            await request(app).get(`/api/users/activity/${W_ANA}?type=inventado`).set(con(ana)).expect(400);
        });

        it('el historial tiene tope: 510 registros dejan 500 filas pero el contador sigue en 510', async () => {
            const antes = (await UserActivity.statsOnly(beto)).totalInteractions;
            for (let i = 0; i < 510; i += 1) await UserActivity.record(beto, 'interaction', { action: `a${i}` });
            expect((await pg.query('SELECT COUNT(*)::int AS n FROM user_activity WHERE user_id = $1', [beto])).rows[0].n).toBe(UserActivity.MAX_ENTRADAS);
            expect((await UserActivity.statsOnly(beto)).totalInteractions).toBe(antes + 510);
            // se conservan las más recientes
            const ultimas = await UserActivity.list(beto, { limit: 1 });
            expect(ultimas[0].action).toBe('a509');
        });

        it('borrar el usuario borra su actividad y sus estadísticas', async () => {
            const tmp = (await pg.query("INSERT INTO users (username, email, wallet_address) VALUES ('tmp', 'tmp@bezhas.com', '0x5555555555555555555555555555555555555555') RETURNING id")).rows[0].id;
            await UserActivity.record(tmp, 'visit', { page: 'x' });
            await pg.query('DELETE FROM users WHERE id = $1', [tmp]);
            expect((await pg.query('SELECT COUNT(*)::int AS n FROM user_activity WHERE user_id = $1', [tmp])).rows[0].n).toBe(0);
            expect((await pg.query('SELECT COUNT(*)::int AS n FROM user_stats WHERE user_id = $1', [tmp])).rows[0].n).toBe(0);
        });
    });

    describe('User.save() sobre Postgres', () => {
        it('guarda lo que cambió y no revienta por los alias de Mongoose (antes TODO save() fallaba con "is2_f_a_enabled")', async () => {
            const u = await User.findById(ana);
            u.bio = 'cambiada con save()';
            u.isVerified = true;      // campo de Mongoose sin columna: se ignora
            u.isBanned = false;       // idem
            await u.save();
            expect((await cuenta(ana)).bio).toBe('cambiada con save()');
        });

        it('un save() sin cambios no escribe nada', async () => {
            const antes = (await cuenta(ana)).updated_at;
            await new Promise((r) => setTimeout(r, 15));
            const u = await User.findById(ana);
            await u.save();
            expect((await cuenta(ana)).updated_at).toEqual(antes);
        });

        it('los alias heredados llegan a su columna (isVIP → is_vip, vipTier → vip_tier)', async () => {
            const u = await User.findById(ana);
            u.isVIP = true; u.vipTier = 'gold';
            await u.save();
            expect(await cuenta(ana)).toMatchObject({ is_vip: true, vip_tier: 'gold' });
            await pg.query("UPDATE users SET is_vip = false, vip_tier = NULL WHERE id = $1", [ana]);
        });

        it('el ascenso automático de las wallets de ADMIN_WALLETS funciona al iniciar sesión (antes daba 500) y queda guardado', async () => {
            const r = await request(app).get(`/api/users/activity/${W_ADMIN}`).set(con(admin)).expect(200);
            expect(r.body.activities).toEqual([]);
            const fila = await cuenta(admin);
            expect(fila.roles).toEqual(expect.arrayContaining(['ADMIN', 'DEVELOPER']));
            expect(fila).toMatchObject({ is_vip: true, vip_tier: 'platinum', subscription: 'PREMIUM' });
            // y no se vuelve a escribir en la siguiente petición
            const antes = (await cuenta(admin)).updated_at;
            await new Promise((r2) => setTimeout(r2, 15));
            await request(app).get(`/api/users/activity/${W_ADMIN}`).set(con(admin)).expect(200);
            expect((await cuenta(admin)).updated_at).toEqual(antes);
        });
    });
});
