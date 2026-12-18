/**
 * Auditoría MCP (fase 3): se escribe siempre, sin argumentos en claro, y no rompe la respuesta.
 */
const mockQuery = jest.fn();
jest.mock('../../db/pool', () => ({ query: (...a) => mockQuery(...a) }));
const audit = require('../../services/mcpAudit');

beforeEach(() => mockQuery.mockReset());

describe('mcpAudit', () => {
    it('guarda el sha256 canónico de los argumentos, nunca los argumentos', async () => {
        mockQuery.mockResolvedValue({ rows: [] });
        const args = { to: '0x' + '1'.repeat(40), amount: '1250.50', nota: 'Factura Proveedor SL' };
        expect(await audit.registrar({ app: { id: 'a1' }, tool: 'bezhas_tx_prepare', scope: 'wallet', nivelRiesgo: 1, resultado: 'ok', args, latenciaMs: 12.4 })).toBe(true);
        const params = mockQuery.mock.calls[0][1];
        expect(JSON.stringify(params)).not.toContain('Proveedor SL');
        expect(JSON.stringify(params)).not.toContain('1250.50');
        expect(params[7]).toBe(audit.hashArgs({ nota: 'Factura Proveedor SL', amount: '1250.50', to: args.to }));
        expect(params.slice(0, 7)).toEqual(['a1', 'api_key', 'bezhas_tx_prepare', 'wallet', 1, 'ok', null]);
        expect(params[8]).toBe(12);
    });

    it('distingue OAuth de api-key y normaliza error_servidor', async () => {
        mockQuery.mockResolvedValue({ rows: [] });
        await audit.registrar({ app: { id: 'a1', viaOAuth: true }, tool: 't', resultado: 'error_servidor' });
        expect(mockQuery.mock.calls[0][1][1]).toBe('oauth');
        expect(mockQuery.mock.calls[0][1][5]).toBe('error');
    });

    it('si la base falla no lanza (la respuesta al cliente sigue)', async () => {
        mockQuery.mockRejectedValue(new Error('db caída'));
        await expect(audit.registrar({ app: { id: 'a1' }, tool: 't', resultado: 'ok' })).resolves.toBe(false);
    });

    it('ignora resultados desconocidos o llamadas sin app', async () => {
        expect(await audit.registrar({ app: { id: 'a1' }, tool: 't', resultado: 'raro' })).toBe(false);
        expect(await audit.registrar({ tool: 't', resultado: 'ok' })).toBe(false);
        expect(mockQuery).not.toHaveBeenCalled();
    });
});
