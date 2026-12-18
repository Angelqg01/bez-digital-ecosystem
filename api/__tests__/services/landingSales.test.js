const { esVentaLanding, componerAviso, avisarVenta } = require('../../services/landingSales');

const sesion = (over = {}) => ({
    id: 'cs_live_test123',
    amount_total: 726000,
    currency: 'eur',
    total_details: { amount_tax: 126000 },
    metadata: { source: 'landing-q-trust', tier: 'esencial' },
    customer_details: {
        email: 'compras@cliente.test', business_name: 'Cliente SL', address: { country: 'ES' },
        tax_ids: [{ type: 'eu_vat', value: 'ESB00000000' }],
    },
    custom_fields: [{ key: 'contactotecnico', type: 'text', text: { value: 'Ana, ana@cliente.test' } }],
    ...over,
});

describe('landingSales', () => {
    test('reconoce solo las sesiones de la landing', () => {
        expect(esVentaLanding(sesion())).toBe(true);
        expect(esVentaLanding({ metadata: { plan_id: 'pro' } })).toBe(false);
        expect(esVentaLanding({})).toBe(false);
        expect(esVentaLanding(null)).toBe(false);
    });

    test('aviso de Q-Readiness: producto, importe, empresa y contacto técnico', () => {
        const a = componerAviso(sesion());
        expect(a.subject).toContain('Q-Readiness Esencial');
        expect(a.subject).toContain('7.260,00 EUR');
        expect(a.text).toContain('IVA incluido: 1.260,00 EUR');
        expect(a.text).toContain('Cliente SL');
        expect(a.text).toContain('eu_vat: ESB00000000');
        expect(a.text).toContain('Ana, ana@cliente.test');
        expect(a.text).toContain('reunión de arranque');
    });

    test('aviso de fundador: muro de fundadores, anónimo si viene vacío', () => {
        const conNombre = componerAviso(sesion({
            metadata: { source: 'landing-q-trust', tier: 'fundador' },
            custom_fields: [{ key: 'murofundadores', type: 'text', text: { value: 'Naviera Sur' } }],
        }));
        expect(conNombre.subject).toContain('Socio fundador');
        expect(conNombre.text).toContain('muro de fundadores: Naviera Sur');
        const anon = componerAviso(sesion({ metadata: { source: 'landing-q-trust', tier: 'fundador' }, custom_fields: [] }));
        expect(anon.text).toContain('muro de fundadores: anónimo');
    });

    test('envía al correo configurado y, si falla, no lanza', async () => {
        const sendMail = jest.fn().mockResolvedValue({ sent: true });
        await expect(avisarVenta(sesion(), { sendMail, env: { LANDING_SALES_ALERT_EMAIL: 'ops@bezhas.test' } }))
            .resolves.toEqual({ notified: true });
        expect(sendMail.mock.calls[0][0].to).toBe('ops@bezhas.test');

        const roto = jest.fn().mockRejectedValue(new Error('smtp caído'));
        await expect(avisarVenta(sesion(), { sendMail: roto, env: {} })).resolves.toEqual({ notified: false });
        expect(roto.mock.calls[0][0].to).toBe('yoelceo@bezhas.com');
    });
});
