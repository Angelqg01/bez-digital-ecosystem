/**
 * Anclaje de documentos ERP (fase 3): hoja con sal, lotes Merkle, solo la raíz en cadena,
 * verificación pública sin datos y casos de ataque.
 */
const crypto = require('crypto');

process.env.SECRET_VAULT_KEY = process.env.SECRET_VAULT_KEY || 'clave-de-pruebas-del-vault-erp-anchor-0123456789';

const mockQuery = jest.fn();
const mockClientQuery = jest.fn();
jest.mock('../../../db/pool', () => ({
    query: (...a) => mockQuery(...a),
    getClient: async () => ({ query: (...a) => mockClientQuery(...a), release: jest.fn() }),
}));
const mockObtener = jest.fn();
jest.mock('../../../services/erpConnections', () => ({ obtenerDocumento: (...a) => mockObtener(...a) }));

const anchor = require('../../../services/erp/anchor');
const { merkleRoot, merkleProof } = require('../../../services/operantAnchor');
const { encryptSecret } = require('../../../services/secretVault');

const APP = '11111111-1111-4111-8111-111111111111';
const CONN = '22222222-2222-4222-8222-222222222222';
const DOC = { numero: 'F-2026-001', proveedor: 'Proveedor SL', importe: 1250.5, moneda: 'EUR' };
const SAL = Buffer.alloc(32, 7);
const hex = (b) => `0x${b.toString('hex')}`;

beforeEach(() => { mockQuery.mockReset(); mockClientQuery.mockReset(); mockObtener.mockReset(); });

describe('hoja y verificación local', () => {
    it('el JSON canónico no depende del orden de las claves', () => {
        expect(anchor.canonico({ b: 1, a: { d: 2, c: [3, { f: 4, e: 5 }] } }))
            .toBe(anchor.canonico({ a: { c: [3, { e: 5, f: 4 }], d: 2 }, b: 1 }));
    });

    it('la misma sal y documento dan la misma hoja; otra sal, otra hoja', () => {
        const h1 = anchor.hojaDe({ tipo: 'factura', documento: DOC, sal: SAL });
        expect(anchor.hojaDe({ tipo: 'factura', documento: { ...DOC }, sal: hex(SAL) })).toEqual(h1);
        expect(anchor.hojaDe({ tipo: 'factura', documento: DOC, sal: Buffer.alloc(32, 8) })).not.toEqual(h1);
    });

    it('ataque: sin la sal no se puede confirmar un importe adivinado', () => {
        const hoja = hex(anchor.hojaDe({ tipo: 'factura', documento: DOC, sal: SAL }));
        // Quien prueba importes sin conocer la sal nunca reproduce la hoja.
        const sinSal = crypto.createHash('sha256').update(anchor.canonico({ tipo: 'factura', documento: DOC })).digest('hex');
        expect(hoja).not.toBe(`0x${sinSal}`);
        expect(hex(anchor.hojaDe({ tipo: 'factura', documento: DOC, sal: Buffer.alloc(32, 0) }))).not.toBe(hoja);
    });

    it('rechaza una sal que no tenga 32 bytes', () => {
        expect(() => anchor.hojaDe({ tipo: 'factura', documento: DOC, sal: Buffer.alloc(16) })).toThrow(/32 bytes/);
    });

    it('verificarDocumento: acepta el original y rechaza un importe alterado', () => {
        const hojas = [anchor.hojaDe({ tipo: 'factura', documento: DOC, sal: SAL }),
            ...[1, 2, 3].map((i) => crypto.createHash('sha256').update(String(i)).digest())];
        const raiz = hex(merkleRoot(hojas));
        const prueba = merkleProof(hojas, 0).map(hex);
        expect(anchor.verificarDocumento({ tipo: 'factura', documento: DOC, sal: SAL, prueba, raiz })).toBe(true);
        expect(anchor.verificarDocumento({ tipo: 'factura', documento: { ...DOC, importe: 1250.51 }, sal: SAL, prueba, raiz })).toBe(false);
        expect(anchor.verificarDocumento({ tipo: 'pedido', documento: DOC, sal: SAL, prueba, raiz })).toBe(false);
    });
});

describe('registrar', () => {
    it('lee la proyección canónica, guarda la hoja con la sal cifrada y devuelve la sal', async () => {
        mockObtener.mockResolvedValue(DOC);
        mockQuery.mockImplementation(async (sql, params) => {
            if (sql.startsWith('SELECT id, leaf, salt_enc')) return { rows: [] };
            if (sql.includes('INSERT INTO erp_anchor_leaves')) {
                return { rows: [{ id: 'hoja-1', leaf: params[4], batch_id: null, created_at: new Date() }] };
            }
            return { rows: [] };
        });
        const r = await anchor.registrar(APP, CONN, 'factura', 'F-2026-001');
        expect(mockObtener).toHaveBeenCalledWith(APP, CONN, 'factura', 'F-2026-001');
        const insert = mockQuery.mock.calls.find((c) => c[0].includes('INSERT INTO erp_anchor_leaves'))[1];
        expect(insert[5]).not.toContain(r.salt.slice(2));               // la sal no se guarda en claro
        expect(JSON.stringify(insert)).not.toContain('Proveedor SL');    // el documento no se guarda
        expect(anchor.hojaDe({ tipo: 'factura', documento: DOC, sal: r.salt })).toEqual(Buffer.from(r.leaf.slice(2), 'hex'));
        expect(r).toMatchObject({ estado: 'pendiente', reutilizada: false });
    });

    it('el mismo documento sin cambios reutiliza el registro; si cambia, hoja nueva', async () => {
        const leaf = hex(anchor.hojaDe({ tipo: 'factura', documento: DOC, sal: SAL }));
        const previa = { id: 'hoja-0', leaf, salt_enc: encryptSecret(SAL.toString('hex')), batch_id: null, created_at: new Date() };
        mockQuery.mockImplementation(async (sql, params) => {
            if (sql.startsWith('SELECT id, leaf, salt_enc')) return { rows: [previa] };
            if (sql.includes('INSERT')) return { rows: [{ id: 'hoja-2', leaf: params[4], batch_id: null, created_at: new Date() }] };
            return { rows: [] };
        });
        mockObtener.mockResolvedValueOnce(DOC);
        expect(await anchor.registrar(APP, CONN, 'factura', 'F-2026-001')).toMatchObject({ leafId: 'hoja-0', reutilizada: true });
        mockObtener.mockResolvedValueOnce({ ...DOC, importe: 9999 });
        expect(await anchor.registrar(APP, CONN, 'factura', 'F-2026-001')).toMatchObject({ leafId: 'hoja-2', reutilizada: false });
    });

    it('conexión ajena o documento inexistente: null; tipo desconocido: error', async () => {
        mockObtener.mockResolvedValue(null);
        expect(await anchor.registrar(APP, CONN, 'factura', 'X')).toBeNull();
        await expect(anchor.registrar(APP, CONN, 'nomina', 'X')).rejects.toMatchObject({ code: 'ERP_TIPO_DESCONOCIDO' });
    });
});

describe('lotes y prueba', () => {
    const hojas = [1, 2, 3, 4, 5].map((i) => ({
        id: `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`,
        leaf: hex(crypto.createHash('sha256').update(`h${i}`).digest()),
        created_at: new Date(Date.UTC(2026, 11, 5, 10, 0, i)),
    }));

    it('cierra el lote con la raíz y una clave de anclaje que no identifica al cliente', async () => {
        mockClientQuery.mockImplementation(async (sql, params) => {
            if (sql.includes('FOR UPDATE')) return { rows: hojas };
            if (sql.includes('INSERT INTO erp_anchor_batches')) return { rows: [{ id: params[0], merkle_root: params[2], anchor_key: params[3] }] };
            return { rows: [] };
        });
        const lote = await anchor.cerrarLoteDe(APP);
        expect(lote.merkle_root).toBe(hex(merkleRoot(hojas.map((h) => Buffer.from(h.leaf.slice(2), 'hex')))));
        expect(lote.anchor_key).toBe(`erp:${lote.id}`);
        expect(lote.anchor_key).not.toContain(APP);
        expect(mockClientQuery.mock.calls.map((c) => c[0]).at(-1)).toBe('COMMIT');
    });

    it('ataque: si se altera una hoja guardada, la prueba lo dice en vez de darla', async () => {
        const bufs = hojas.map((h) => Buffer.from(h.leaf.slice(2), 'hex'));
        const raiz = hex(merkleRoot(bufs));
        const alteradas = hojas.map((h, i) => (i === 3 ? { ...h, leaf: hex(Buffer.alloc(32, 9)) } : h));
        mockQuery.mockImplementation(async (sql) => {
            if (sql.includes('FROM erp_anchor_leaves WHERE id')) {
                return { rows: [{ id: hojas[1].id, tipo: 'factura', doc_ref: 'F', leaf: hojas[1].leaf, salt_enc: encryptSecret(SAL.toString('hex')), batch_id: 'lote-1' }] };
            }
            if (sql.includes('FROM erp_anchor_batches WHERE id')) return { rows: [{ id: 'lote-1', merkle_root: raiz, anchor_key: 'erp:lote-1' }] };
            if (sql.includes('WHERE batch_id = $1 ORDER BY')) return { rows: alteradas };
            return { rows: [] };
        });
        const p = await anchor.pruebaDe(APP, hojas[1].id);
        expect(p.valid).toBe(false);
        expect(p.proof).toBeUndefined();
    });

    it('prueba válida: verificable con la misma regla que TelemetryAnchor.verify', async () => {
        const bufs = hojas.map((h) => Buffer.from(h.leaf.slice(2), 'hex'));
        const raiz = hex(merkleRoot(bufs));
        mockQuery.mockImplementation(async (sql) => {
            if (sql.includes('FROM erp_anchor_leaves WHERE id')) {
                return { rows: [{ id: hojas[2].id, tipo: 'factura', doc_ref: 'F', leaf: hojas[2].leaf, salt_enc: encryptSecret(SAL.toString('hex')), batch_id: 'lote-1' }] };
            }
            if (sql.includes('FROM erp_anchor_batches WHERE id')) return { rows: [{ id: 'lote-1', merkle_root: raiz, anchor_key: 'erp:lote-1' }] };
            if (sql.includes('WHERE batch_id = $1 ORDER BY')) return { rows: hojas };
            return { rows: [] };
        });
        const p = await anchor.pruebaDe(APP, hojas[2].id);
        expect(p.valid).toBe(true);
        expect(anchor.raizDesde(p.leaf, p.proof)).toBe(raiz);
    });
});

describe('verificación pública', () => {
    it('valida hoja + prueba y no devuelve datos del cliente ni del documento', async () => {
        mockQuery.mockImplementation(async (sql) => {
            if (sql.includes('JOIN erp_anchor_leaves')) return { rows: [{ id: 'lote-1', anchor_key: 'erp:lote-1', leaf_count: 2, created_at: new Date() }] };
            return { rows: [] };
        });
        const a = Buffer.alloc(32, 1); const b = Buffer.alloc(32, 2);
        const r = await anchor.verificarPublico({ leaf: hex(a), proof: [hex(b)] });
        expect(r.valid).toBe(true);
        expect(r.merkleRoot).toBe(hex(merkleRoot([a, b])));
        expect(Object.keys(r)).not.toEqual(expect.arrayContaining(['appId', 'tipo', 'docRef']));
        const consulta = mockQuery.mock.calls.find((c) => c[0].includes('JOIN erp_anchor_leaves'));
        expect(consulta[1][1]).toBe(hex(a)); // exige que la hoja sea una hoja registrada
    });

    it('ataque: un nodo intermedio con prueba más corta no valida', async () => {
        mockQuery.mockResolvedValue({ rows: [] }); // no es una hoja registrada
        const r = await anchor.verificarPublico({ leaf: hex(Buffer.alloc(32, 3)), proof: [] });
        expect(r.valid).toBe(false);
    });

    it('rechaza entradas mal formadas o pruebas demasiado largas', async () => {
        await expect(anchor.verificarPublico({ leaf: 'abc', proof: [] })).rejects.toMatchObject({ code: 'ERP_ANCLA_HOJA' });
        await expect(anchor.verificarPublico({ leaf: hex(Buffer.alloc(32)), proof: ['0x12'] })).rejects.toMatchObject({ code: 'ERP_ANCLA_PRUEBA' });
        await expect(anchor.verificarPublico({ leaf: hex(Buffer.alloc(32)), proof: Array(33).fill(hex(Buffer.alloc(32))) }))
            .rejects.toMatchObject({ code: 'ERP_ANCLA_PRUEBA' });
    });
});

describe('redes', () => {
    const env = { ...process.env };
    afterEach(() => { process.env = { ...env }; });

    it('sin clave dedicada no ancla aunque haya RPC y dirección', () => {
        process.env.POLYGON_RPC_URL = 'https://polygon.example';
        process.env.ERP_ANCHOR_POLYGON_ADDRESS = '0x' + '1'.repeat(40);
        delete process.env.ERP_ANCHOR_KEY;
        process.env.OPERATOR_PRIVATE_KEY = '0x' + '2'.repeat(64);
        expect(anchor.redesActivas()).toEqual([]);
        process.env.ERP_ANCHOR_KEY = '0x' + '3'.repeat(64);
        expect(anchor.redesActivas()).toEqual([{ red: 'polygon', chainId: 137, direccion: '0x' + '1'.repeat(40) }]);
    });
});
