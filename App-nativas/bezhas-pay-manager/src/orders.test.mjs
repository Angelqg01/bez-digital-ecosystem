import test from 'node:test';
import assert from 'node:assert/strict';
import {
  presupuesto, mensajeError, etapaPedido, esFinal, pasosPedido, polygonscanTx, importePedido, avisoKyc, createPedidosApi,
} from './orders.js';

test('presupuesto en USD: comisión 2,5 %, total y BEZ al precio del oráculo', () => {
  const p = presupuesto({ importe: '100', moneda: 'USD', precioUsd: 0.0075 });
  assert.equal(p.valido, true);
  assert.equal(p.comision, 2.5);
  assert.equal(p.total, 102.5);
  assert.equal(Math.round(p.recibes), 13333);
  assert.equal(p.totalUsd, 102.5);
});

test('presupuesto en EUR: precio y límite KYC con el cambio del BCE', () => {
  const p = presupuesto({ importe: '100', moneda: 'EUR', precioUsd: 0.0075, cambio: 1.1 });
  assert.equal(p.total, 102.5);
  assert.ok(Math.abs(p.precioMoneda - 0.0075 / 1.1) < 1e-12);
  assert.ok(Math.abs(p.totalUsd - 112.75) < 1e-9);
  // Sin cambio no se inventa ni el precio en EUR ni el equivalente en USD.
  const sin = presupuesto({ importe: '100', moneda: 'EUR', precioUsd: 0.0075, cambio: null });
  assert.equal(sin.recibes, null);
  assert.equal(sin.totalUsd, null);
});

test('presupuesto: importe inválido o sin precio', () => {
  for (const importe of ['', '0.5', 'abc', '-3']) {
    const p = presupuesto({ importe, precioUsd: 0.0075 });
    assert.equal(p.valido, false, importe);
    assert.equal(p.total, 0);
    assert.equal(p.recibes, null);
  }
  assert.equal(presupuesto({ importe: '10', precioUsd: null }).recibes, null);
  assert.equal(presupuesto({ importe: '33.33', precioUsd: 1 }).comision, 0.83);
});

test('mensajeError', () => {
  assert.match(mensajeError({ code: 'KYC_REQUIRED' }), /KYC/);
  assert.match(mensajeError({ status: 401 }), /sesión/);
  assert.match(mensajeError({ status: 403 }), /sesión/);
  assert.match(mensajeError({ status: 404 }), /No encontramos/);
  assert.equal(mensajeError({ status: 500, message: 'x' }), 'x');
  assert.equal(mensajeError(null), '');
});

test('etapas del pedido y fin del sondeo', () => {
  assert.equal(etapaPedido({ status: 'pending' }), 'pending');
  assert.equal(etapaPedido({ status: 'completed', txHash: null }), 'paid');
  assert.equal(etapaPedido({ status: 'completed', txHash: '0xab' }), 'delivered');
  assert.equal(etapaPedido({ status: 'raro' }), 'unknown');
  assert.equal(esFinal('pending'), false);
  assert.equal(esFinal('paid'), false);
  for (const e of ['delivered', 'failed', 'expired', 'refunded']) assert.equal(esFinal(e), true);
  assert.deepEqual(pasosPedido('paid').map((p) => p.hecho), [true, true, false]);
  assert.deepEqual(pasosPedido('delivered').map((p) => p.hecho), [true, true, true]);
});

test('polygonscanTx sólo con un hash válido', () => {
  const h = '0x' + 'a'.repeat(64);
  assert.equal(polygonscanTx(h), `https://polygonscan.com/tx/${h}`);
  assert.equal(polygonscanTx('0x12'), null);
  assert.equal(polygonscanTx('javascript:alert(1)'), null);
});

test('importePedido usa EUR si el pedido es en EUR', () => {
  assert.deepEqual(importePedido({ amountUSD: 110, amountEUR: 100 }), { valor: 100, moneda: 'EUR' });
  assert.deepEqual(importePedido({ amountUSD: 110 }), { valor: 110, moneda: 'USD' });
});

test('avisoKyc', () => {
  assert.equal(avisoKyc(null, 10), null);
  assert.deepEqual(avisoKyc({ level: 2, limitUSD: null }, 1e6), { nivel: 2, sinLimite: true, excede: false, quedaUsd: null });
  const a = avisoKyc({ level: 0, limitUSD: 150, remainingUSD: 50 }, 102.5);
  assert.equal(a.excede, true);
  assert.equal(a.quedaUsd, 50);
  assert.equal(avisoKyc({ level: 0, limitUSD: 150, remainingUSD: 150 }, 102.5).excede, false);
  // Sin equivalente en USD (EUR sin cambio) no se afirma que exceda.
  assert.equal(avisoKyc({ level: 0, limitUSD: 150, remainingUSD: 0 }, null).excede, false);
});

test('createPedidosApi: rutas, sesión y errores', async () => {
  const calls = [];
  const fetchImpl = async (url, opts) => {
    calls.push([url, opts.headers.Authorization]);
    if (url.endsWith('/payments/9')) return { ok: false, status: 404, json: async () => ({ error: 'Payment order not found' }) };
    return { ok: true, status: 200, json: async () => ({ orders: [], payment: { paymentId: 1 } }) };
  };
  const api = createPedidosApi({ apiBase: 'https://api.x', authHeaders: () => ({ Authorization: 'Bearer t' }), fetchImpl });
  await api.mios({ status: 'pending', before: 5, limit: 20 });
  assert.equal((await api.pedido(1)).paymentId, 1);
  await api.kyc();
  assert.deepEqual(calls.map(([u]) => u), [
    'https://api.x/api/gateway/v1/payments/mine?status=pending&before=5&limit=20',
    'https://api.x/api/gateway/v1/payments/1',
    'https://api.x/api/gateway/v1/kyc/status/me',
  ]);
  assert.ok(calls.every(([, a]) => a === 'Bearer t'));
  await assert.rejects(api.pedido(9), (e) => e.status === 404);
  await assert.rejects(api.pedido('../x'), (e) => e.status === 404);
  assert.equal(calls.length, 4); // el id inválido no llega a la red
});
