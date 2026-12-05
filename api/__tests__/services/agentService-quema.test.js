/**
 * La comisión no se quema hoy: el panel no puede mostrar una cifra de «BEZ quemados»
 * calculada a partir del gas (antes gas_used × 0,0001).
 */
jest.mock('../../db/pool', () => ({ query: jest.fn() }));
jest.mock('../../cache/redis', () => ({
    redisClient: null, publish: jest.fn(), cacheGet: jest.fn().mockResolvedValue(null), cacheSet: jest.fn(),
}));
jest.mock('axios', () => ({ get: jest.fn().mockRejectedValue(new Error('offline')), post: jest.fn() }));

const { query } = require('../../db/pool');
const agentService = require('../../services/agentService');

describe('agentService: quema de BEZ', () => {
    it('no convierte el gas de las transacciones en BEZ quemados', async () => {
        query.mockImplementation(async (sql) => {
            if (/FROM transactions/i.test(sql)) return { rows: [{ total_gas: '5000000' }] };
            return { rows: [{ module: 'x', total: '3', critical: '0', warnings: '0', avg_confidence: null, last_activity: null }] };
        });
        const a = await agentService.getAgentAnalytics();
        expect(a.bez_burned_24h).toBeNull();
        expect(query.mock.calls.some(([sql]) => /FROM transactions/i.test(sql))).toBe(false);
    });

    it('sin fuente, total_burned es null y no 0', async () => {
        const t = await agentService.getBEZTokenData();
        expect(t.total_burned).toBeNull();
    });
});
