/**
 * Política de puentes (fase 4): sin puente por defecto y cada puente con caso de
 * negocio, modelo de confianza, límites, pausa y salida.
 */
const pol = require('../../config/bridge-policy');

const BEZ = '0xEcBa873B534C54DE2B62acDE232ADCa4369f11A8';
const valido = () => ({
    id: 'polygon-ejemplo',
    desde: 137,
    hasta: 8453,
    token: BEZ,
    contratoOrigen: '0x' + '11'.repeat(20),
    contratoDestino: '0x' + '22'.repeat(20),
    casoDeNegocio: { motivo: 'Cliente X liquida en esa red por requisito contractual', aprobadoPor: 'Yoel', fecha: '2027-01-15' },
    modeloConfianza: { tipo: 'validadores', firmantes: 5, umbral: 3, auditoria: 'informe-2027-01' },
    limites: { maxPorTransferencia: String(10n ** 21n), maxPor24h: String(10n ** 23n) },
    pausa: { guardian: '0x' + '33'.repeat(20), minutosMax: 15 },
    salida: { procedimiento: 'Retirada en origen con prueba de quema durante 30 días', diasMax: 30 },
});

describe('política de puentes', () => {
    it('por defecto no hay ningún puente aprobado', () => {
        expect(pol.PUENTES_APROBADOS).toEqual([]);
        expect(Object.isFrozen(pol.PUENTES_APROBADOS)).toBe(true);
        expect(pol.rutaAprobada(137, 56, BEZ)).toBeNull();
        expect(pol.rutaAprobada(2708, 137, BEZ)).toBeNull();
    });

    it('acepta una entrada completa y la encuentra solo en su sentido y token', () => {
        const p = valido();
        expect(pol.validarPuente(p)).toEqual([]);
        expect(pol.rutaAprobada(137, 8453, BEZ.toLowerCase(), [p])).toBe(p);
        expect(pol.rutaAprobada(8453, 137, BEZ, [p])).toBeNull();
        expect(pol.rutaAprobada(137, 8453, '0x' + '44'.repeat(20), [p])).toBeNull();
        expect(pol.rutaAprobada(137, 8453, 'no-es-direccion', [p])).toBeNull();
    });

    it.each([
        ['sin caso de negocio', (p) => { delete p.casoDeNegocio; }, 'casoDeNegocio'],
        ['multisig de 1 firma', (p) => { p.modeloConfianza.umbral = 1; }, 'modeloConfianza.umbral'],
        ['modelo desconocido', (p) => { p.modeloConfianza.tipo = 'confia-en-mi'; }, 'modeloConfianza.tipo'],
        ['sin auditoría', (p) => { p.modeloConfianza.auditoria = ''; }, 'modeloConfianza.auditoria'],
        ['límite por transferencia mayor que el diario', (p) => { p.limites.maxPorTransferencia = String(10n ** 24n); }, 'limites'],
        ['límite como número (pierde precisión)', (p) => { p.limites.maxPor24h = 1e23; }, 'limites'],
        ['pausa sin guardián', (p) => { p.pausa.guardian = '0x0'; }, 'pausa.guardian'],
        ['pausa lenta', (p) => { p.pausa.minutosMax = 24 * 60; }, 'pausa.minutosMax'],
        ['sin salida', (p) => { p.salida = {}; }, 'salida'],
        ['misma cadena', (p) => { p.hasta = 137; }, 'desde/hasta'],
    ])('ataque/fallo: rechaza %s', (_n, romper, campo) => {
        const p = valido();
        romper(p);
        expect(pol.validarPuente(p)).toContain(campo);
        expect(() => pol.comprobarLista([p])).toThrow(/no cumple la política/);
    });

    it('rechaza ids duplicados', () => {
        expect(() => pol.comprobarLista([valido(), valido()])).toThrow(/duplicado/);
    });
});
