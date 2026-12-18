jest.mock('../../db/pool', () => ({ query: jest.fn(), getClient: jest.fn() }));
jest.mock('../../services/secretVault', () => ({ encryptSecret: (v) => v, decryptSecret: (v) => v }));
jest.mock('../../services/erp/anchor', () => {
    const real = jest.requireActual('../../services/erp/anchor');
    return { hojaDe: real.hojaDe, pruebaDe: jest.fn() };
});

const { ethers } = require('ethers');
const { query, getClient } = require('../../db/pool');
const anchor = require('../../services/erp/anchor');
const certs = require('../../services/labCertificates');

const lab = new ethers.Wallet(`0x${'11'.repeat(32)}`);
const base = { sha256: `0x${'ab'.repeat(32)}`, producto: 'Omega-3', lote: 'L-4471' };

const cliente = (insertado) => {
    const c = {
        query: jest.fn(async (sql) => {
            if (sql.includes('INTO erp_anchor_leaves')) return { rows: [{ id: 'leaf-1' }] };
            if (sql.includes('INTO lab_certificates')) return { rows: insertado ? [{ id: 'c-1' }] : [] };
            return { rows: [] };
        }),
        release: jest.fn(),
    };
    getClient.mockResolvedValue(c);
    return c;
};
const sql = (c) => c.query.mock.calls.map((x) => x[0]);

beforeEach(() => jest.resetAllMocks());

test('registra lo que el laboratorio firmó', async () => {
    const c = cliente(true);
    const firma = await lab.signMessage(certs.mensaje(base));
    const r = await certs.registrar('app-1', { ...base, firma, laboratorio: lab.address });
    expect(r).toMatchObject({ firmante: lab.address, yaExistia: false });
    expect(sql(c)).toContain('COMMIT');
});

test('un registro repetido no deja una hoja nueva', async () => {
    const c = cliente(false);
    const firma = await lab.signMessage(certs.mensaje(base));
    const r = await certs.registrar('app-1', { ...base, firma, laboratorio: lab.address });
    expect(r.yaExistia).toBe(true);
    expect(sql(c)).toContain('ROLLBACK');
    expect(sql(c)).not.toContain('COMMIT');
});

test('rechaza la firma de otro lote', async () => {
    const firma = await lab.signMessage(certs.mensaje(base));
    await expect(certs.registrar('app-1', { ...base, lote: 'L-9999', firma, laboratorio: lab.address }))
        .rejects.toMatchObject({ code: 'CERT_FIRMANTE' });
    expect(getClient).not.toHaveBeenCalled();
});

test('rechaza saltos de línea que alteren el texto firmado', () => {
    expect(() => certs.mensaje({ ...base, producto: 'A\nlote: falso' })).toThrow(certs.CertificadoError);
});

test.each([
    ['intacto y anclado', 'Omega-3', true],
    ['con el producto alterado en la base de datos', 'Otro', false],
])('verifica un registro %s', async (_n, productoGuardado, ok) => {
    const firma = await lab.signMessage(certs.mensaje(base));
    const sal = 'cd'.repeat(32);
    const leaf = `0x${anchor.hojaDe({ tipo: certs.TIPO, documento: { ...base, firmante: lab.address, firma }, sal }).toString('hex')}`;
    query.mockResolvedValue({ rows: [{ ...base, producto: productoGuardado, app_id: 'app-1', leaf_id: 'leaf-1', firmante: lab.address, firma }] });
    anchor.pruebaDe.mockResolvedValue({
        salt: `0x${sal}`, leaf, valid: true, proof: [],
        networks: { polygon: { status: 'confirmed', explorer: 'https://polygonscan.com/tx/0x1' } },
    });
    const r = await certs.verificar({ sha256: base.sha256 });
    expect(r.registros[0]).toMatchObject({ integro: ok, anclado: ok });
    expect(JSON.stringify(r)).not.toContain(sal);
    expect(JSON.stringify(r)).not.toContain('app-1');
});
