const { ESPERADO, evaluar, codigoSalida } = require('../../services/chainWatch/evaluar');
const { configPaymaster } = require('../../scripts/vigia-cadena');

const sana = () => ({
    owner: ESPERADO.safe, oferta: ESPERADO.ofertaBase, pausado: false, umbral: 2,
    propietarios: ['0x' + '1'.repeat(40), '0x' + '2'.repeat(40)], hotWalletPol: ESPERADO.hotWalletMinPol,
});
const codigos = (a) => a.map((x) => x.codigo);
const pm = { owner: ESPERADO.safe, maxTopePorOp: '100', maxDeposito: '1000', minDeposito: '10' };
const fotoPm = (x = {}) => ({ ...sana(), paymaster: { owner: ESPERADO.safe, firmanteValido: true, pausado: false, topePorOp: '100', deposito: '500', ...x } });

describe('vigía de cadena', () => {
    test('estado esperado: sin avisos', () => {
        expect(evaluar(sana())).toEqual([]);
        expect(codigoSalida([])).toBe(0);
    });

    test.each([
        ['acuñación', { oferta: (BigInt(ESPERADO.ofertaBase) + 1n).toString() }, 'EMISION_DETECTADA', 2],
        ['owner del token cambiado', { owner: '0x' + '9'.repeat(40) }, 'OWNER_TOKEN_CAMBIADO', 2],
        ['Safe con una firma', { umbral: 1 }, 'SAFE_UMBRAL_BAJO', 2],
        ['Hot Wallet propietaria', { propietarios: [ESPERADO.hotWallet.toLowerCase()] }, 'HOT_WALLET_ES_PROPIETARIA', 1],
        ['token en pausa', { pausado: true }, 'TOKEN_EN_PAUSA', 1],
    ])('ataque/fallo: %s', (_n, cambio, codigo, salida) => {
        const a = evaluar({ ...sana(), ...cambio });
        expect(codigos(a)).toContain(codigo);
        expect(codigoSalida(a)).toBe(salida);
    });

    test('fallo: un dato sin leer es crítico, no «todo bien»', () => {
        const a = evaluar({ ...sana(), umbral: null });
        expect(codigos(a)).toEqual(['SIN_LECTURA']);
        expect(codigoSalida(a)).toBe(2);
        expect(codigos(evaluar(sana(), ESPERADO, pm))).toEqual(['SIN_LECTURA']);
    });

    test('paymaster: depósito expuesto, tope alto, firmante y owner', () => {
        expect(evaluar(fotoPm(), ESPERADO, pm)).toEqual([]);
        expect(codigos(evaluar(fotoPm({ deposito: '1001', topePorOp: '101', firmanteValido: false, owner: '0x' + '9'.repeat(40) }), ESPERADO, pm)))
            .toEqual(['PAYMASTER_OWNER_CAMBIADO', 'PAYMASTER_FIRMANTE_NO_AUTORIZADO', 'PAYMASTER_TOPE_ALTO', 'PAYMASTER_DEPOSITO_EXCESIVO']);
        expect(codigos(evaluar(fotoPm({ deposito: '9' }), ESPERADO, pm))).toEqual(['PAYMASTER_DEPOSITO_BAJO']);
    });

    test('conciliador: atrasado, sin cursor o sin lectura; al día no avisa', () => {
        const con = (conciliador) => codigos(evaluar({ ...sana(), conciliador }));
        expect(con({ filas: [{ name: 'gas-tank-paymaster', segundosAtraso: 30 }] })).toEqual([]);
        expect(con({ filas: [{ name: 'gas-tank-paymaster', segundosAtraso: 601 }] })).toEqual(['CONCILIADOR_ATRASADO']);
        expect(con({ filas: [{ name: 'x', segundosAtraso: null }] })).toEqual(['CONCILIADOR_ATRASADO']);
        expect(con({ filas: [] })).toEqual(['CONCILIADOR_SIN_CURSOR']);
        expect(con(null)).toEqual(['SIN_LECTURA']);
        expect(codigoSalida(evaluar({ ...sana(), conciliador: { filas: [{ name: 'x', segundosAtraso: 9999 }] } }))).toBe(1);
    });

    test('fallo: configuración del paymaster a medias no se ignora', () => {
        expect(configPaymaster({})).toBeNull();
        expect(() => configPaymaster({ GAS_TANK_PAYMASTER: '0x' + '4'.repeat(40) })).toThrow(/incompleta/);
    });
});
