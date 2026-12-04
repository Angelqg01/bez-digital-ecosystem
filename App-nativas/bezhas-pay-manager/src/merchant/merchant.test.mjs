import test from 'node:test';
import assert from 'node:assert/strict';
import { parseToMinor, formatMinor, refundableMinor, canDecideRefund, groupBalances, statusTone, sortAlerts, settlementBalanced, linkTone, deliveryState, selectedEvents } from './format.js';
import { createMerchantApi, errorMessage, BezPayApiError } from './api.js';

const ORG = '11111111-2222-3333-4444-555555555555';
const PI = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';

test('parseToMinor: coma o punto decimal, miles, sin float', () => {
  assert.equal(parseToMinor('25,99'), 2599);
  assert.equal(parseToMinor('25.99'), 2599);
  assert.equal(parseToMinor('25'), 2500);
  assert.equal(parseToMinor('25,5'), 2550);
  assert.equal(parseToMinor('1.234,56'), 123456);
  assert.equal(parseToMinor('1,234.56'), 123456);
  assert.equal(parseToMinor(' 0,10 '), 10);
  assert.equal(parseToMinor('0.29'), 29); // 0.29 * 100 en float da 28.999…
  // Tres cifras tras el separador son miles, nunca decimales.
  assert.equal(parseToMinor('25.999'), 2599900);
});

test('parseToMinor rechaza lo ambiguo o inválido', () => {
  for (const v of ['', 'abc', '-5', '0', '0,00', '1,2,3', '1e3', null, undefined, '12.34.56']) {
    assert.equal(parseToMinor(v), null, String(v));
  }
});

test('formatMinor formatea en la moneda', () => {
  assert.match(formatMinor(2599, 'EUR'), /25,99/);
  assert.equal(formatMinor('x', 'EUR'), '—');
});

test('refundableMinor descuenta lo devuelto y lo que está en curso', () => {
  const intent = { status: 'partially_refunded', amountMinor: 10000, amountRefundedMinor: 2000 };
  const refunds = [
    { status: 'pending_approval', amountMinor: 3000 },
    { status: 'rejected', amountMinor: 9999 },
    { status: 'succeeded', amountMinor: 2000 },
  ];
  assert.equal(refundableMinor(intent, refunds), 5000);
  assert.equal(refundableMinor({ ...intent, status: 'disputed' }, []), 0);
  assert.equal(refundableMinor({ ...intent, status: 'requires_action' }, []), 0);
});

test('canDecideRefund: nunca quien la pidió, sólo roles financieros', () => {
  const r = { status: 'pending_approval', requestedBy: 'ana' };
  assert.equal(canDecideRefund(r, 'ana', 'owner'), false);
  assert.equal(canDecideRefund(r, 'bea', 'operator'), false);
  assert.equal(canDecideRefund(r, 'bea', 'financial'), true);
  assert.equal(canDecideRefund({ ...r, status: 'requested' }, 'bea', 'owner'), false);
});

test('groupBalances agrupa por moneda en el orden del plan de cuentas', () => {
  const g = groupBalances([
    { code: 'refunds', currency: 'EUR', balanceMinor: 5 },
    { code: 'sales', currency: 'EUR', balanceMinor: -10 },
    { code: 'psp_receivable', currency: 'USD', balanceMinor: 1 },
    { code: 'psp_receivable', currency: 'EUR', balanceMinor: 5 },
  ]);
  assert.deepEqual(g.map((x) => x.currency), ['EUR', 'USD']);
  assert.deepEqual(g[0].accounts.map((a) => a.code), ['psp_receivable', 'sales', 'refunds']);
});

test('statusTone', () => {
  assert.equal(statusTone('succeeded'), 'ok');
  assert.equal(statusTone('failed'), 'bad');
  assert.equal(statusTone('unknown'), 'warn');
});

function fakeFetch(responses) {
  const calls = [];
  const f = async (url, init) => {
    calls.push({ url, init });
    const r = responses.shift() || { status: 200, body: {} };
    return { ok: r.status < 400, status: r.status, json: async () => r.body };
  };
  f.calls = calls;
  return f;
}

test('api: rutas bajo la organización, sesión y Idempotency-Key en devoluciones', async () => {
  const f = fakeFetch([{ status: 202, body: { success: true, refund: { id: 'r', status: 'pending_approval' } } }]);
  const api = createMerchantApi({ apiBase: 'https://api.test', orgId: ORG, authHeaders: () => ({ Authorization: 'Bearer t' }), fetchImpl: f });
  const r = await api.requestRefund(PI, { amountMinor: 500, reason: 'roto' }, 'ref-clave-1234');
  assert.equal(r.httpStatus, 202);
  const { url, init } = f.calls[0];
  assert.equal(url, `https://api.test/api/organizations/${ORG}/bezpay/payment-intents/${PI}/refunds`);
  assert.equal(init.method, 'POST');
  assert.equal(init.headers.Authorization, 'Bearer t');
  assert.equal(init.headers['Idempotency-Key'], 'ref-clave-1234');
  assert.deepEqual(JSON.parse(init.body), { amountMinor: 500, reason: 'roto' });
});

test('api: query string sin vacíos y errores con código', async () => {
  const f = fakeFetch([
    { status: 200, body: { data: [], nextCursor: null } },
    { status: 403, body: { code: 'self_approval', message: 'x', retryable: false, correlation_id: 'c1' } },
  ]);
  const api = createMerchantApi({ orgId: ORG, fetchImpl: f });
  await api.transactions({ limit: 25, status: '' });
  assert.equal(f.calls[0].url, `/api/organizations/${ORG}/bezpay/transactions?limit=25`);
  await assert.rejects(api.approveRefund(PI), (e) => e instanceof BezPayApiError && e.code === 'self_approval' && e.correlationId === 'c1');
  assert.match(errorMessage({ status: 403, code: 'self_approval' }), /otra persona/);
});

test('api: ids que no son UUID no llegan a la red', async () => {
  const f = fakeFetch([]);
  const api = createMerchantApi({ orgId: ORG, fetchImpl: f });
  await assert.rejects(api.timeline('../../admin'), /Identificador inválido/);
  assert.equal(f.calls.length, 0);
  assert.throws(() => createMerchantApi({ orgId: 'x', fetchImpl: f }), /organización inválida/);
});

test('conciliación: alertas graves primero y liquidación que cuadra', () => {
  const s = sortAlerts([{ code: 'a', severity: 'low' }, { code: 'b', severity: 'high' }, { code: 'c', severity: 'medium' }]);
  assert.deepEqual(s.map((a) => a.code), ['b', 'c', 'a']);
  assert.equal(settlementBalanced({ amountMinor: 1000, linesNetMinor: 1000 }), true);
  assert.equal(settlementBalanced({ amountMinor: 1000, linesNetMinor: 990 }), false);
  assert.equal(settlementBalanced({ amountMinor: 1000, linesNetMinor: null }), null);
  assert.equal(statusTone('exception'), 'bad');
  assert.equal(statusTone('matched'), 'ok');
});

test('api: conciliación a mano con Idempotency-Key y resolución con nota', async () => {
  const f = fakeFetch([{ status: 201, body: { success: true, run: { id: 'x' } } }, { status: 200, body: { success: true } }]);
  const api = createMerchantApi({ orgId: ORG, fetchImpl: f });
  await api.runReconciliation({ windowDays: 7 }, 'rec-clave-1234');
  assert.equal(f.calls[0].url, `/api/organizations/${ORG}/bezpay/reconciliation/runs`);
  assert.equal(f.calls[0].init.headers['Idempotency-Key'], 'rec-clave-1234');
  await api.resolveItem(PI, 'abono manual');
  assert.equal(f.calls[1].url, `/api/organizations/${ORG}/bezpay/reconciliation/items/${PI}/resolve`);
  assert.deepEqual(JSON.parse(f.calls[1].init.body), { note: 'abono manual' });
  await assert.rejects(api.settlement('nope'), /Identificador inválido/);
});

test('enlaces: un borrador se ve pendiente y se activa por su ruta', async () => {
  assert.equal(linkTone('draft'), 'pending_approval');
  assert.equal(linkTone('active'), 'succeeded');
  assert.equal(linkTone('expired'), 'cancelled');
  const f = fakeFetch([{ status: 200, body: { success: true } }]);
  await createMerchantApi({ orgId: ORG, fetchImpl: f }).activateLink(PI);
  assert.equal(f.calls[0].url, `/api/organizations/${ORG}/bezpay/payment-links/${PI}/activate`);
  assert.equal(f.calls[0].init.method, 'POST');
});

test('webhooks: rutas, ids enteros y bzev_', async () => {
  const calls = [];
  const fetchImpl = async (url, opts) => { calls.push([url, opts.method]); return { ok: true, status: 200, json: async () => ({}) }; };
  const api = createMerchantApi({ orgId: ORG, fetchImpl });
  await api.webhooks();
  await api.createWebhook({ url: 'https://x.example/h', events: ['bezpay.*'] });
  await api.testWebhook(12);
  await api.disableWebhook('12');
  await api.events({ limit: 10 });
  await api.redeliverEvent('bzev_7');
  assert.deepEqual(calls.map(([u, m]) => `${m} ${u.replace(`/api/organizations/${ORG}/bezpay`, '')}`), [
    'GET /webhooks', 'POST /webhooks', 'POST /webhooks/12/test', 'POST /webhooks/12/disable', 'GET /events?limit=10', 'POST /events/bzev_7/redeliver',
  ]);
  await assert.rejects(api.testWebhook('../x'), BezPayApiError);
  await assert.rejects(api.redeliverEvent('7'), BezPayApiError);
  await assert.rejects(api.disableWebhook(0), BezPayApiError);
});

test('deliveryState y selectedEvents', () => {
  assert.equal(deliveryState({ dispatchedAt: null, deliveries: { total: 0 } }), 'queued');
  assert.equal(deliveryState({ dispatchedAt: 'x', deliveries: { total: 0 } }), 'no_hooks');
  assert.equal(deliveryState({ dispatchedAt: 'x', deliveries: { total: 2, delivered: 1, dead: 1 } }), 'dead');
  assert.equal(deliveryState({ dispatchedAt: 'x', deliveries: { total: 1, pending: 1 } }), 'pending');
  assert.equal(deliveryState({ dispatchedAt: 'x', deliveries: { total: 1, delivered: 1 } }), 'delivered');
  const all = ['bezpay.*', 'bezpay.payment.succeeded', 'bezpay.refund.succeeded'];
  assert.deepEqual(selectedEvents(all, ['bezpay.refund.succeeded', 'bezpay.*']), ['bezpay.*']);
  assert.deepEqual(selectedEvents(all, ['bezpay.refund.succeeded', 'bezpay.payment.succeeded']), ['bezpay.payment.succeeded', 'bezpay.refund.succeeded']);
});
