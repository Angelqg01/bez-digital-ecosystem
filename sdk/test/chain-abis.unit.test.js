const assert = require('node:assert/strict');
const test = require('node:test');

const sdk = require('../contracts');

const BEZ_V1 = '0xEcBa873B534C54DE2B62acDE232ADCa4369f11A8';
const names = (abi) => new Set(abi.filter((f) => f.type === 'function').map((f) => f.name));

test('token de producción en Polygon: BEZ-Coin V1 con su ABI verificado', () => {
    const t = sdk.getTokenContract('polygon');
    assert.equal(t.name, 'BEZCoin');
    assert.equal(t.address, BEZ_V1);
    assert.equal(t.abiSource, 'sourcify:exact_match');
    const fns = names(t.abi);
    // V1 es Ownable + Pausable + Permit, sin los roles de BEZCoinV2.
    assert.ok(fns.has('owner') && fns.has('permit') && fns.has('transfer'));
    assert.ok(!fns.has('MINTER_ROLE') && !fns.has('bridgeBurn'));
});

test('fuera de Polygon el token sigue siendo BEZCoinV2', () => {
    const t = sdk.getTokenContract('localhost');
    assert.ok(t, 'BEZCoinV2 debe estar en el deployment local');
    assert.equal(t.name, 'BEZCoinV2');
    assert.ok(names(t.abi).has('bridgeBurn'));
});

test('BezhasToken es alias de BEZCoin en Polygon', () => {
    const a = sdk.getContract('BezhasToken', 137);
    const b = sdk.getContract('BEZCoin', 137);
    assert.equal(a.address, b.address);
    assert.deepEqual(a.abi, b.abi);
});

test('GovernanceSystem y LiquidityFarming de Polygon usan el ABI de lo desplegado, no el del repo', () => {
    const farm = sdk.getContract('LiquidityFarming', 'polygon');
    assert.ok(names(farm.abi).has('rewardPerBlock'), 'versión del Hub');
    assert.ok(!names(farm.abi).has('bezPerBlock'), 'no la de smart-contracts/');
    // Sin red, getABI sigue devolviendo el del repo (compatibilidad).
    assert.ok(names(sdk.getABI('LiquidityFarming')).has('bezPerBlock'));
    assert.ok(names(sdk.getABI('LiquidityFarming', 137)).has('rewardPerBlock'));

    const gov = sdk.getContract('GovernanceSystem', 137);
    assert.match(gov.abiSource, /abi-probe/);
});

test('contrato de Polygon sin ABI verificado: sin ABI en vez de uno equivocado', () => {
    const warn = console.warn;
    console.warn = () => {};
    try {
        const m = sdk.getContract('Marketplace', 'polygon');
        assert.equal(m.abi, null);
        assert.equal(m.abiSource, null);
    } finally {
        console.warn = warn;
    }
});

test('cada ABI por red declara dirección y verificación, y la dirección es la de Polygon', () => {
    for (const [name, art] of Object.entries(sdk.chainArtifacts[137])) {
        assert.equal(art.chainId, 137, name);
        assert.ok(art.verification, `${name} sin verification`);
        assert.equal(sdk.getContract(name, 137).address.toLowerCase(), art.address.toLowerCase(), name);
    }
});

test('BSC no devuelve la dirección de Polygon como BEZCoin', () => {
    const addrs = sdk.getAddresses('bsc');
    assert.notEqual(addrs.BEZCoin, BEZ_V1);
    assert.notEqual(addrs.BezhasToken, BEZ_V1);
});
