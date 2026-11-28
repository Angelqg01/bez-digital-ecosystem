/**
 * SEC-09b — el servicio de facturación de IA anterior al Gateway es sólo lectura.
 *
 * payInvoice marcaba una factura como pagada con sólo leer el saldo del Paymaster.
 * Se retiró junto con recordUsage y purchaseSubscription. Estas pruebas impiden que
 * vuelva a existir un camino que escriba dinero en las tablas antiguas.
 */
const fs = require('fs');
const path = require('path');
const { mockQuery } = require('../helpers');

const RUTA = path.join(__dirname, '..', '..', 'services', 'aiBillingService.js');
const billing = require('../../services/aiBillingService');

describe('aiBillingService: sólo lectura (SEC-09b)', () => {
    it.each(['payInvoice', 'recordUsage', 'purchaseSubscription'])('ya no exporta %s', (nombre) => {
        expect(billing).not.toHaveProperty(nombre);
    });

    it('ninguna sentencia escribe en las tablas de facturación antiguas', () => {
        const codigo = fs.readFileSync(RUTA, 'utf8');
        expect(codigo).not.toMatch(/\b(INSERT\s+INTO|UPDATE|DELETE\s+FROM)\s+ai_(invoices|payments|usage|subscriptions)\b/i);
        expect(codigo).not.toMatch(/status\s*=\s*'paid'/i);
    });

    it('no habla con el Paymaster: no puede dar nada por pagado leyendo un saldo', () => {
        const codigo = fs.readFileSync(RUTA, 'utf8');
        expect(codigo).not.toMatch(/getContract|getEnterpriseBalance|Paymaster'/);
    });

    it('lo que queda sólo hace SELECT', async () => {
        mockQuery.mockReset().mockResolvedValue({ rows: [{ spent: '0', total_requests: 0 }], rowCount: 1 });
        await billing.getUserInvoices('u1', 'paid');
        await billing.getMonthlySpend('u1');
        await billing.getUserStats('u1');
        expect(mockQuery).toHaveBeenCalled();
        for (const [sql] of mockQuery.mock.calls) expect(sql.trim()).toMatch(/^SELECT/i);
    });
});
