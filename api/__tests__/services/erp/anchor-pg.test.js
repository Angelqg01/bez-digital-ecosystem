/**
 * Anclaje ERP contra Postgres real (migración 089): registro, lote, prueba y verificación pública.
 * Se salta sin ERP_ANCHOR_TEST_DATABASE_URL. Nunca apuntarlo a producción.
 */
process.env.SECRET_VAULT_KEY = process.env.SECRET_VAULT_KEY || 'clave-de-pruebas-del-vault-erp-anchor-0123456789';
const URL = process.env.ERP_ANCHOR_TEST_DATABASE_URL;
const maybe = URL ? describe : describe.skip;

const mockObtener = jest.fn();
jest.mock('../../../services/erpConnections', () => ({ obtenerDocumento: (...a) => mockObtener(...a) }));

maybe('anclaje ERP (Postgres real)', () => {
    let db, anchor, appId, otraApp, connId;

    beforeAll(async () => {
        process.env.DATABASE_URL = URL;
        db = require('../../../db/pool');
        anchor = require('../../../services/erp/anchor');
    });

    beforeEach(async () => {
        await db.query('TRUNCATE erp_anchor_leaves, erp_anchor_batches, erp_batch_anchors');
        const sufijo = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
        const app = (n) => db.query(`INSERT INTO app_registry (app_name, api_key_hash) VALUES ($1, $2) RETURNING id`, [`erp-anchor-${n}-${sufijo}`, `h-${n}-${sufijo}`]);
        appId = (await app('a')).rows[0].id;
        otraApp = (await app('b')).rows[0].id;
        connId = (await db.query(
            `INSERT INTO erp_connections (app_id, erp, nombre, base_url) VALUES ($1, 'odoo', 'Odoo', 'https://erp.example') RETURNING id`, [appId],
        )).rows[0].id;
        mockObtener.mockImplementation(async (_app, _c, _t, id) => ({ numero: id, importe: Number(id.slice(2)), moneda: 'EUR' }));
    });

    afterAll(async () => { await db.pool.end(); });

    test('registra, cierra lote, da prueba y la verificación pública la acepta', async () => {
        const regs = [];
        for (const n of ['F-1', 'F-2', 'F-3']) regs.push(await anchor.registrar(appId, connId, 'factura', n));
        expect((await anchor.registrar(appId, connId, 'factura', 'F-2')).reutilizada).toBe(true);

        const lotes = await anchor.cerrarLotes();
        expect(lotes).toHaveLength(1);
        expect(lotes[0].leaf_count).toBe(3);

        const p = await anchor.pruebaDe(appId, regs[1].leafId);
        expect(p.valid).toBe(true);
        expect(anchor.verificarDocumento({ tipo: 'factura', documento: { numero: 'F-2', importe: 2, moneda: 'EUR' }, sal: p.salt, prueba: p.proof, raiz: p.merkleRoot })).toBe(true);

        const pub = await anchor.verificarPublico({ leaf: p.leaf, proof: p.proof });
        expect(pub).toMatchObject({ valid: true, merkleRoot: p.merkleRoot, leafCount: 3 });
        expect(JSON.stringify(pub)).not.toContain('F-2');
        expect(JSON.stringify(pub)).not.toContain(appId);
    });

    test('ataque: otra app no obtiene la prueba (ni la sal) de una hoja ajena', async () => {
        const r = await anchor.registrar(appId, connId, 'factura', 'F-9');
        expect(await anchor.pruebaDe(otraApp, r.leafId)).toBeNull();
    });

    test('ataque: alterar una hoja en la base invalida la prueba', async () => {
        const a = await anchor.registrar(appId, connId, 'factura', 'F-1');
        await anchor.registrar(appId, connId, 'factura', 'F-2');
        await anchor.cerrarLotes();
        await db.query(`UPDATE erp_anchor_leaves SET leaf = $1 WHERE doc_ref = 'F-2'`, ['0x' + 'ee'.repeat(32)]);
        expect((await anchor.pruebaDe(appId, a.leafId)).valid).toBe(false);
    });
});
