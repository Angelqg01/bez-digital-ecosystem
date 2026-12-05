const fs = require('fs');
const path = require('path');
const emission = require('../../config/emission');

describe('config/emission', () => {
    test('los topes de la API son los del script de despliegue', () => {
        const sol = fs.readFileSync(path.join(__dirname, '../../../smart-contracts/script/DeployBEZEmissionController.s.sol'), 'utf8');
        const num = (n) => BigInt(n.replace(/_/g, ''));
        const leer = (k) => new RegExp(`${k}\\s*=\\s*([0-9_]+)\\s*(ether|hours|days)`).exec(sol);
        const [, w, wu] = leer('WINDOW_CAP');
        const [, l] = leer('LIFETIME_CAP');
        const [, md, mdu] = leer('MINT_DELAY');
        const [, mg, mgu] = leer('MIGRATION_DELAY');
        expect(wu).toBe('ether');
        expect((num(w) * 10n ** 18n).toString()).toBe(emission.TOPES.windowCapWei);
        expect((num(l) * 10n ** 18n).toString()).toBe(emission.TOPES.lifetimeCapWei);
        expect(Number(num(md)) * (mdu === 'hours' ? 3600 : 86400)).toBe(emission.TOPES.mintDelayS);
        expect(Number(num(mg)) * (mgu === 'hours' ? 3600 : 86400)).toBe(emission.TOPES.migrationDelayS);
    });

    test('fallo: el Safe, sus propietarias y el paymaster no valen como guardián', () => {
        for (const a of ['0x3EfC42095E8503d41Ad8001328FC23388E00e8a3', '0x52Df82920CBAE522880dD7657e43d1A754eD044E',
            '0x89c23890c742d710265dD61be789C71dC8999b12', '0xC0ec3b1fCb7Dc0c764371919837C13b58cDc330A',
            '0x80b8E2bff10623C65e3a000a3EC649b6767A5c7C']) {
            expect(emission.leer({ EMISSION_GUARDIAN_ADDRESS: a }).guardianProhibido).toBe(true);
        }
        expect(emission.leer({ EMISSION_GUARDIAN_ADDRESS: '0x' + '7'.repeat(40) }).guardianProhibido).toBe(false);
    });

    test('sin desplegar: sin controlador, sin guardián, sin clave; una dirección mal escrita no se acepta', () => {
        expect(emission.leer({})).toMatchObject({ controller: null, guardian: null, kmsKey: null, chainId: 137 });
        expect(emission.leer({ EMISSION_CONTROLLER_ADDRESS: 'no-es-direccion' }).controller).toBeNull();
    });
});
