'use strict';
/** Orden manual de arbitraje: nunca dice que ha salido si no ha salido, y lo caro lo aprueba otra persona. */
const request = require('supertest');
const { mockQuery, makeToken } = require('../helpers');

const app = require('../../index');
const agent = require('../../services/energyArbitrageAgent');
const broker = require('../../services/vppMqttBroker');
const hitlQueue = require('../../services/hitlQueue');

const auth = () => ({ Authorization: `Bearer ${makeToken({ bezhas_id: 'BZ-OWNER1', userId: 'op-1' })}` });
const send = (body) => request(app).post('/api/energy/arbitrage/execute').set(auth()).send({ strategy: 'CHARGE', powerKw: 10, nodeId: 'n4', ...body });

// requireRole lee el rol en la base; el resto de consultas devuelve lo que diga cada caso.
const db = (nodes = []) => mockQuery.mockImplementation(async (sql) => ({
  rows: /SELECT role FROM users/.test(sql) ? [{ role: 'operator' }] : /FROM vpp_nodes/.test(sql) ? nodes : [],
  rowCount: 0,
}));

let publish;
beforeEach(() => {
  mockQuery.mockReset();
  db();
  publish = jest.spyOn(broker, 'publishSignedControl').mockReturnValue(true);
  jest.spyOn(agent, 'zonePrice').mockResolvedValue({ price: 80, source: 'OMIE' });
  jest.spyOn(agent, 'aegisRecentHigh').mockReturnValue(false);
});
afterEach(() => jest.restoreAllMocks());

describe('POST /api/energy/arbitrage/execute', () => {
  it('envía la orden firmada y sólo entonces dice success', async () => {
    const res = await send();
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ success: true, delivered: true, command: 'CHARGE_BATTERY', estimated_value_eur: 0.2 });
    expect(publish).toHaveBeenCalledWith('n4', expect.anything());
  });

  it('sin equipo conectado no dice que haya salido', async () => {
    publish.mockReturnValue(false);
    const res = await send();
    expect(res.body).toMatchObject({ success: false, delivered: false });
    expect(res.body.warning).toBeTruthy();
  });

  it.each([['valor alto', { price: 90000 }], ['precio desconocido', { price: null }]])('%s → aprobación de otra persona, sin envío', async (_n, market) => {
    agent.zonePrice.mockResolvedValue(market);
    const res = await send({ powerKw: 500 });
    expect(res.status).toBe(202);
    expect(res.body.hitl_pending).toBe(true);
    expect(publish).not.toHaveBeenCalled();
    expect(hitlQueue.approve(res.body.job_id, 'op-1').error).toBe('self_approval_forbidden');
  });

  it('anomalía Aegis reciente → bloqueado', async () => {
    agent.aegisRecentHigh.mockReturnValue(true);
    const res = await send();
    expect(res.status).toBe(423);
    expect(publish).not.toHaveBeenCalled();
  });

  it('planta ajena o que no es batería → no se envía', async () => {
    expect((await send({ nodeId: 'nd-0a0b0c0d' })).status).toBe(404);
    db([{ id: 'nd-0a0b0c0d', type: 'SOLAR', owner_bezhas_id: 'BZ-OWNER1' }]);
    expect((await send({ nodeId: 'nd-0a0b0c0d' })).body.code).toBe('NOT_A_BATTERY');
    expect(publish).not.toHaveBeenCalled();
  });

  it('HOLD no envía nada', async () => {
    const res = await send({ strategy: 'HOLD' });
    expect(res.body).toMatchObject({ success: true, delivered: false });
    expect(publish).not.toHaveBeenCalled();
  });
});
