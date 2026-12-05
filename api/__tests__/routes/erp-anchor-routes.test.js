/**
 * Rutas de la fase 3: anclaje ERP (autenticado), verificación pública y OpenAPI.
 */
const request = require('supertest');
const { mockQuery } = require('../helpers');
const app = require('../../index');

function conApp(scopes = ['contracts', 'wallet']) {
    mockQuery.mockResolvedValueOnce({
        rows: [{ id: 'app-1', app_name: 'cliente', scopes, is_active: true, address_access_mode: 'strict' }],
    });
}

beforeEach(() => {
    mockQuery.mockReset();
    mockQuery.mockResolvedValue({ rows: [], rowCount: 0 });
});

describe('anclaje ERP', () => {
    it('sin api-key no se puede anclar ni pedir pruebas', async () => {
        expect((await request(app).post('/api/erp/connections/c/anchor/factura/F-1')).status).toBe(401);
        expect((await request(app).get('/api/erp/anchor/leaves/00000000-0000-4000-8000-000000000001')).status).toBe(401);
    });

    it('conexión ajena: 404 sin revelar nada', async () => {
        conApp();
        const res = await request(app).post('/api/erp/connections/c/anchor/factura/F-1').set('x-api-key', 'k');
        expect(res.status).toBe(404);
    });

    it('tipo desconocido: 400', async () => {
        conApp();
        const res = await request(app).post('/api/erp/connections/c/anchor/nomina/F-1').set('x-api-key', 'k');
        expect(res.status).toBe(400);
        expect(res.body.code).toBe('ERP_TIPO_DESCONOCIDO');
    });

    it('leafId mal formado: 400', async () => {
        conApp();
        expect((await request(app).get('/api/erp/anchor/leaves/x').set('x-api-key', 'k')).status).toBe(400);
    });
});

describe('verificación pública', () => {
    it('no exige credencial y no valida una hoja desconocida', async () => {
        const res = await request(app).post('/api/public/erp-anchor/verify')
            .send({ leaf: '0x' + 'ab'.repeat(32), proof: [] });
        expect(res.status).toBe(200);
        expect(res.body.valid).toBe(false);
    });

    it('rechaza entradas mal formadas', async () => {
        const res = await request(app).post('/api/public/erp-anchor/verify').send({ leaf: 'x', proof: [] });
        expect(res.status).toBe(400);
        expect(res.body.code).toBe('ERP_ANCLA_HOJA');
    });
});

describe('OpenAPI', () => {
    it('GET /api/openapi.json es público y lista las herramientas MCP', async () => {
        const res = await request(app).get('/api/openapi.json');
        expect(res.status).toBe(200);
        expect(res.body.openapi).toBe('3.1.0');
        expect(res.body['x-mcp-tools'].length).toBeGreaterThan(10);
    });
});
