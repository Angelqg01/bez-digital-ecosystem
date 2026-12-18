const { evaluar, estadoOperacion } = require('../../../services/emission/state');
const { TOPES, leer } = require('../../../config/emission');

const CTL = '0x' + 'c'.repeat(40);
const G = '0x' + '7'.repeat(40);
const cfg = { ...leer({ EMISSION_CONTROLLER_ADDRESS: CTL, EMISSION_GUARDIAN_ADDRESS: G }) };
const sano = (c = {}, token = {}) => ({
    desplegado: true,
    token: { direccion: cfg.token, owner: cfg.controller, pausado: false, oferta: '1', ...token },
    controlador: {
        direccion: CTL, token: cfg.token, admin: cfg.admin, guardian: cfg.guardian, activo: true,
        windowCap: TOPES.windowCapWei, lifetimeCap: TOPES.lifetimeCapWei, mintDelay: TOPES.mintDelayS, migrationDelay: TOPES.migrationDelayS,
        ventana: { emitido: '0' }, pendientes: [], ...c,
    },
});
const codigos = (e) => evaluar(e, cfg).map((a) => a.codigo);
const op = (x) => ({ id: 1, destino: G, cantidad: '1000000000000000000', ejecutableDesde: 1, estado: 'esperando', ...x });

describe('emission/state · evaluar', () => {
    test('estado aprobado: sin avisos', () => expect(codigos(sano())).toEqual([]));

    test('sin desplegar: solo un aviso informativo', () => {
        expect(codigos({ desplegado: false, token: { owner: cfg.admin, pausado: false, oferta: '1' } })).toEqual(['CONTROLADOR_SIN_DESPLEGAR']);
    });

    test.each([
        ['controlador sin la propiedad del token', sano({ activo: false }), 'CONTROLADOR_INACTIVO'],
        ['guardián distinto del aprobado', sano({ guardian: '0x' + '9'.repeat(40) }), 'GUARDIAN_INESPERADO'],
        ['admin distinto del Safe', sano({ admin: '0x' + '9'.repeat(40) }), 'ADMIN_INESPERADO'],
        ['topes distintos de los aprobados', sano({ windowCap: '1' }), 'TOPES_DISTINTOS'],
        ['emisión anunciada', sano({ pendientes: [op({ tipo: 'emision' })] }), 'EMISION_ANUNCIADA'],
        ['migración anunciada', sano({ pendientes: [op({ tipo: 'migracion' })] }), 'MIGRACION_ANUNCIADA'],
        ['cambio de guardián anunciado', sano({ pendientes: [op({ tipo: 'cambio_guardian' })] }), 'CAMBIO_GUARDIAN_ANUNCIADO'],
        ['cupo de la ventana al 80 %', sano({ ventana: { emitido: (BigInt(TOPES.windowCapWei) * 8n / 10n).toString() } }), 'CUPO_VENTANA_ALTO'],
        ['token en pausa', sano({}, { pausado: true }), 'TOKEN_EN_PAUSA'],
    ])('ataque/fallo: %s', (_n, estado, codigo) => expect(codigos(estado)).toEqual([codigo]));

    test('una operación caducada ya no avisa', () => {
        expect(codigos(sano({ pendientes: [op({ tipo: 'emision', estado: 'caducada' })] }))).toEqual([]);
    });

    test('fallo: un dato sin leer es crítico, no «todo bien»', () => {
        expect(codigos({ desplegado: true, controlador: null, token: { owner: null, pausado: null, oferta: null } })).toEqual(['SIN_LECTURA', 'SIN_LECTURA']);
    });

    test('estado de una operación por su marca de tiempo', () => {
        expect(estadoOperacion(100, 99)).toBe('esperando');
        expect(estadoOperacion(100, 100)).toBe('ejecutable');
        expect(estadoOperacion(100, 100 + 14 * 86400)).toBe('ejecutable');
        expect(estadoOperacion(100, 101 + 14 * 86400)).toBe('caducada');
    });
});
