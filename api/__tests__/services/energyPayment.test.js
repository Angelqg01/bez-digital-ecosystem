'use strict';

/** Pagos y mercados de Energy: un hash cualquiera no compra nada. */

jest.mock('../../db/pool', () => ({ query: jest.fn() }));

const { ethers } = require('ethers');
const { query } = require('../../db/pool');
const payment = require('../../services/energyPayment');
const ledger = require('../../services/energyLedgerService');

const BEZ = '0xEcBa873B534C54DE2B62acDE232ADCa4369f11A8';
const BUYER = '0x1111111111111111111111111111111111111111';
const SELLER = '0x2222222222222222222222222222222222222222';
const TREASURY = '0x3333333333333333333333333333333333333333';
const HASH = `0x${'ab'.repeat(32)}`;
const iface = new ethers.Interface(['event Transfer(address indexed from, address indexed to, uint256 value)']);

const transfer = (from, to, bez, address = BEZ) => ({
  address, ...iface.encodeEventLog('Transfer', [from, to, ethers.parseUnits(String(bez), 18)]),
});

function chain({ logs = [], status = 1, block = 100, head = 200, ts = Math.floor(Date.now() / 1000), id = 137n, receipt } = {}) {
  payment._setProviderFactory(() => ({
    getNetwork: async () => ({ chainId: id }),
    getTransactionReceipt: async () => (receipt === null ? null : { status, blockNumber: block, logs }),
    getBlockNumber: async () => head,
    getBlock: async () => ({ timestamp: ts }),
  }));
}

const check = (over) => payment.verifyBezTransfer({
  txHash: HASH, from: BUYER, to: SELLER, minWei: ethers.parseUnits('10', 18), ...over,
});

const env = { ...process.env };
beforeEach(() => {
  query.mockReset();
  process.env.ENERGY_TREASURY_ADDRESS = TREASURY;
  delete process.env.ENERGY_P2P_MARKETS;
});
afterAll(() => { process.env = env; });

describe('verifyBezTransfer', () => {
  it('acepta el pago correcto', async () => {
    chain({ logs: [transfer(BUYER, SELLER, 10)] });
    await expect(check()).resolves.toMatchObject({ blockNumber: 100 });
  });

  it.each([
    ['hash inexistente', { receipt: null }, 'TX_NOT_FOUND'],
    ['revertida', { status: 0 }, 'TX_REVERTED'],
    ['sin confirmaciones', { head: 101, logs: [transfer(BUYER, SELLER, 10)] }, 'TX_NOT_CONFIRMED'],
    ['otra red', { id: 1n }, 'WRONG_CHAIN'],
    ['sin transferencia', { logs: [] }, 'PAYMENT_NOT_FOUND'],
    ['otro token', { logs: [transfer(BUYER, SELLER, 10, TREASURY)] }, 'PAYMENT_NOT_FOUND'],
    ['pagó otro', { logs: [transfer(TREASURY, SELLER, 10)] }, 'PAYMENT_NOT_FOUND'],
    ['a otro destino', { logs: [transfer(BUYER, TREASURY, 10)] }, 'PAYMENT_NOT_FOUND'],
    ['importe corto', { logs: [transfer(BUYER, SELLER, 9)] }, 'PAYMENT_NOT_FOUND'],
  ])('rechaza: %s', async (_n, setup, code) => {
    chain(setup);
    await expect(check()).rejects.toMatchObject({ code });
  });

  it('rechaza un pago anterior a la oferta', async () => {
    chain({ logs: [transfer(BUYER, SELLER, 10)], ts: 1000 });
    await expect(check({ notBefore: new Date() })).rejects.toMatchObject({ code: 'PAYMENT_TOO_OLD' });
  });
});

describe('compra de créditos', () => {
  const req = { user: { userId: 'u1', address: BUYER } };

  it('un hash sin pago no suma saldo', async () => {
    query.mockResolvedValue({ rows: [] });
    chain({ receipt: null });
    await expect(ledger.recordCreditPurchase(req, { amountBzhs: 100000, txHash: HASH })).rejects.toMatchObject({ status: 400 });
    expect(query.mock.calls.some(([sql]) => /UPDATE energy_wallets w|INSERT INTO energy_tx_history/.test(sql))).toBe(false);
  });

  it('la misma tx no entra dos veces, aunque cambien las mayúsculas', async () => {
    query.mockResolvedValue({ rows: [{ id: 7 }] });
    await expect(ledger.recordCreditPurchase(req, { amountBzhs: 1, txHash: HASH.toUpperCase().replace('0X', '0x') }))
      .rejects.toMatchObject({ status: 409 });
    expect(query.mock.calls[0][1]).toEqual([HASH]);
  });

  it('sin tesorería configurada está desactivada', async () => {
    delete process.env.ENERGY_TREASURY_ADDRESS;
    await expect(ledger.recordCreditPurchase(req, { amountBzhs: 1, txHash: HASH })).rejects.toMatchObject({ status: 503 });
  });
});

describe('P2P por país', () => {
  const nodeRows = [{ id: 'nd-0000aaaa', type: 'SOLAR', country: 'PT' }];
  const offer = {
    id: 1, status: 'ACTIVE', energy_kwh: '100.0000', price_bzhs_kwh: '0.100000', country: 'PT',
    seller_user_id: 'u2', seller_address: SELLER, created_at: new Date(Date.now() - 60_000), expires_at: null,
  };
  const req = { user: { userId: 'u1', address: BUYER, bezhas_id: 'BZ-1' } };
  const db = () => query.mockImplementation(async (sql) => {
    if (/FROM vpp_nodes/.test(sql) && !/energy_p2p_offers/.test(sql)) return { rows: nodeRows };
    if (/FROM energy_p2p_offers o/.test(sql)) return { rows: [offer] };
    if (/WITH venta/.test(sql)) return { rows: [{ id: 1 }] };
    return { rows: [] };
  });
  const sell = () => ledger.createP2pOffer(req, { energyKwh: 100, priceBzhsKwh: 0.1, nodeId: 'nd-0000aaaa', expiresInMinutes: 60 });
  const buy = () => ledger.buyP2pOffer(req, { offerId: 'p2p-x', txHash: HASH });

  it('cerrado en todo el mundo por defecto', async () => {
    db();
    await expect(sell()).rejects.toMatchObject({ code: 'MARKET_NOT_OPEN' });
    await expect(buy()).rejects.toMatchObject({ code: 'MARKET_NOT_OPEN' });
  });

  it('en un país abierto se vende y se compra pagando el total exacto', async () => {
    process.env.ENERGY_P2P_MARKETS = 'pt';
    db();
    await expect(sell()).resolves.toMatchObject({ total_bzhs: 10 });
    chain({ logs: [transfer(BUYER, SELLER, 10)] });
    await expect(buy()).resolves.toMatchObject({ offer_id: 'p2p-x' });
  });

  it('un pago por debajo del total no compra', async () => {
    process.env.ENERGY_P2P_MARKETS = 'PT';
    db();
    chain({ logs: [transfer(BUYER, SELLER, '9.999999999999999999')] });
    await expect(buy()).rejects.toMatchObject({ code: 'PAYMENT_NOT_FOUND' });
  });
});
