/**
 * Rutas de puente del Gateway bajo la política de puentes (fase 4).
 */
const { mockQuery, makeToken } = require('../helpers');

const BEZ = '0xEcBa873B534C54DE2B62acDE232ADCa4369f11A8';
const YO = '0x' + 'f'.repeat(40);
const OTRO = '0x' + 'a'.repeat(40);
let mockRuta = null;
jest.mock('../../config/bridge-policy', () => ({
    rutaAprobada: (d, h) => (mockRuta && mockRuta.desde === Number(d) && mockRuta.hasta === Number(h) ? mockRuta : null),
}));

const request = require('supertest');
const express = require('express');
// La ruta usa una transacción: el cliente delega en el mismo mock salvo el control de la transacción.
const mockSql = [];
require('../../db/pool').getClient = async () => ({
    query: async (sql, params) => {
        mockSql.push(sql);
        return /^(BEGIN|COMMIT|ROLLBACK)|pg_advisory_xact_lock/.test(sql) ? { rows: [] } : mockQuery(sql, params);
    },
    release: () => {},
});
const gatewayRoutes = require('../../routes/gateway');
const app = express();
app.use(express.json());
app.use('/api/gateway/v1', gatewayRoutes);

const token = makeToken({ address: YO });
const cuerpo = (extra = {}) => ({ sender: YO, recipient: YO, fromChainId: 137, toChainId: 8453, tokenAddress: BEZ, amount: '5', ...extra });

afterEach(() => { mockRuta = null; mockQuery.mockReset(); });

describe('POST /bridge/initiate', () => {
    it('ataque/fallo: sin puente aprobado responde 409 y no escribe nada', async () => {
        const res = await request(app).post('/api/gateway/v1/bridge/initiate').set('Authorization', `Bearer ${token}`).send(cuerpo());
        expect(res.status).toBe(409);
        expect(res.body.code).toBe('BRIDGE_NO_APROBADO');
        const escrituras = mockQuery.mock.calls.filter(([sql]) => /INSERT INTO bridge_transfers/.test(String(sql)));
        expect(escrituras).toHaveLength(0);
    });

    it('rechaza importes numéricos (precisión) y con más de 18 decimales', async () => {
        for (const amount of [5, '1.' + '1'.repeat(19)]) {
            const res = await request(app).post('/api/gateway/v1/bridge/initiate').set('Authorization', `Bearer ${token}`).send(cuerpo({ amount }));
            expect(res.status).toBe(400);
        }
    });

    describe('con una ruta aprobada', () => {
        beforeEach(() => {
            mockRuta = { id: 'r', desde: 137, hasta: 8453, limites: { maxPorTransferencia: String(10n * 10n ** 18n), maxPor24h: String(12n * 10n ** 18n) } };
        });

        it('ataque/fallo: supera el máximo por transferencia', async () => {
            const res = await request(app).post('/api/gateway/v1/bridge/initiate').set('Authorization', `Bearer ${token}`).send(cuerpo({ amount: '10.000000000000000001' }));
            expect(res.status).toBe(422);
            expect(res.body.code).toBe('BRIDGE_LIMITE_TRANSFERENCIA');
        });

        it('ataque/fallo: supera el límite de 24 h sumando lo ya enviado', async () => {
            mockQuery.mockResolvedValueOnce({ rows: [{ total: '7.5' }] });
            const res = await request(app).post('/api/gateway/v1/bridge/initiate').set('Authorization', `Bearer ${token}`).send(cuerpo({ amount: '5' }));
            expect(res.status).toBe(422);
            expect(res.body.code).toBe('BRIDGE_LIMITE_DIARIO');
        });

        it('dentro de límites anota el traspaso', async () => {
            mockQuery
                .mockResolvedValueOnce({ rows: [{ total: '2' }] })
                .mockResolvedValueOnce({ rows: [{ id: 1, status: 'initiated' }] });
            const res = await request(app).post('/api/gateway/v1/bridge/initiate').set('Authorization', `Bearer ${token}`).send(cuerpo({ amount: '5' }));
            expect(res.status).toBe(200);
            expect(res.body.transfer.status).toBe('initiated');
            // Suma e inserción van dentro de la misma transacción, con candado.
            const orden = mockSql.slice(-5).map((q) => (q.match(/BEGIN|pg_advisory_xact_lock|SUM|INSERT|COMMIT/) || [])[0]);
            expect(orden).toEqual(['BEGIN', 'pg_advisory_xact_lock', 'SUM', 'INSERT', 'COMMIT']);
        });
    });
});

describe('GET /bridge/status/:id', () => {
    it('devuelve el traspaso propio', async () => {
        mockQuery.mockResolvedValueOnce({ rows: [{ id: 1, sender: YO, recipient: OTRO }] });
        const res = await request(app).get('/api/gateway/v1/bridge/status/1').set('Authorization', `Bearer ${token}`);
        expect(res.status).toBe(200);
    });

    it('ataque/fallo: no deja leer el traspaso de otra persona', async () => {
        mockQuery.mockResolvedValue({ rows: [{ id: 2, sender: OTRO, recipient: OTRO }] });
        const res = await request(app).get('/api/gateway/v1/bridge/status/2').set('Authorization', `Bearer ${token}`);
        expect(res.status).toBe(403);
    });
});
