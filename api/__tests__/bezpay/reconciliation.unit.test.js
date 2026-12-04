'use strict';

// Casación de la conciliación de BEZ-Pay (Fase 4): funciones puras, sin base de datos.

const { classify, payoutTotals } = require('../../services/bezpay/reconciliation');
const { normalizeBalanceTransaction, normalizePayout } = require('../../services/bezpay/adapters/stripeConnect');

const intent = (over = {}) => ({
    id: 'pi-1', currency: 'EUR', amount_minor: 1000, application_fee_minor: 20, amount_refunded_minor: 0, status: 'succeeded', ...over,
});
const txn = (over = {}) => ({ category: 'charge', currency: 'EUR', amountMinor: 1000, applicationFeeMinor: 20, feeMinor: 30, netMinor: 950, ...over });

describe('classify', () => {
    test('sin pago de BEZ-Pay → external, sin asiento', () => {
        expect(classify(txn(), null)).toEqual({ status: 'external', postFee: false });
    });
    test('cobro que cuadra → matched y apunta la comisión del PSP', () => {
        expect(classify(txn(), intent())).toEqual({ status: 'matched', postFee: true });
        expect(classify(txn({ feeMinor: 0 }), intent())).toEqual({ status: 'matched', postFee: false });
    });
    test.each([
        [txn({ currency: 'USD' }), intent(), 'currency_mismatch'],
        [txn({ amountMinor: 999 }), intent(), 'amount_mismatch'],
        [txn({ applicationFeeMinor: 0 }), intent(), 'application_fee_mismatch'],
        [txn(), intent({ status: 'processing' }), 'state_mismatch'],
        [txn(), intent({ status: 'unknown' }), 'state_mismatch'],
        [txn({ category: 'refund', amountMinor: -500 }), intent(), 'state_mismatch'],
        [txn({ category: 'dispute', amountMinor: -1000 }), intent(), 'state_mismatch'],
    ])('excepción %#', (t, i, code) => {
        const r = classify(t, i);
        expect(r).toMatchObject({ status: 'exception', exceptionCode: code, postFee: false });
        expect(r.detail).toEqual(expect.any(String));
    });
    test('devolución y disputa registradas → matched', () => {
        expect(classify(txn({ category: 'refund', amountMinor: -500, feeMinor: 0 }), intent({ status: 'partially_refunded', amount_refunded_minor: 500 })).status).toBe('matched');
        expect(classify(txn({ category: 'dispute', amountMinor: -1000, feeMinor: 1500 }), intent({ status: 'disputed' }))).toEqual({ status: 'matched', postFee: true });
        expect(classify(txn({ category: 'dispute_reversal', amountMinor: 1000 }), intent(), { hadDispute: true }).status).toBe('matched');
    });
});

describe('payoutTotals', () => {
    test('excluye el propio movimiento de payout y separa la parte de BEZ-Pay', () => {
        const t = payoutTotals([
            { category: 'charge', netMinor: 950, itemStatus: 'matched', paymentIntentId: 'a' },
            { category: 'refund', netMinor: -200, itemStatus: 'matched', paymentIntentId: 'a' },
            { category: 'charge', netMinor: 500, itemStatus: 'external', paymentIntentId: null },
            { category: 'charge', netMinor: 300, itemStatus: 'exception', paymentIntentId: 'b' },
            { category: 'payout', netMinor: -1550 },
        ]);
        expect(t).toEqual({ linesNet: 1550, bezpayNet: 750, count: 4 });
    });
});

describe('normalizeBalanceTransaction (Stripe)', () => {
    test('separa comisión de Stripe y application_fee; referencia del PaymentIntent', () => {
        const n = normalizeBalanceTransaction({
            id: 'txn_1', amount: 1000, net: 950, currency: 'eur', created: 1764850000, reporting_category: 'charge',
            fee_details: [{ type: 'stripe_fee', amount: 30 }, { type: 'application_fee', amount: 20 }],
            source: { id: 'ch_1', payment_intent: 'pi_1' }, payout: 'po_1',
        });
        expect(n).toMatchObject({ providerRef: 'txn_1', sourceRef: 'ch_1', category: 'charge', providerPaymentRef: 'pi_1',
            amountMinor: 1000, feeMinor: 30, applicationFeeMinor: 20, netMinor: 950, currency: 'EUR', payoutRef: 'po_1' });
        expect(n.occurredAt).toEqual(new Date(1764850000 * 1000));
    });
    test('disputa: el PaymentIntent sale del cargo disputado', () => {
        const n = normalizeBalanceTransaction({
            id: 'txn_2', amount: -1000, net: -2500, currency: 'eur', created: 1, reporting_category: 'dispute',
            fee_details: [{ type: 'stripe_fee', amount: 1500 }], source: { id: 'du_1', charge: { id: 'ch_1', payment_intent: { id: 'pi_9' } } },
        });
        expect(n).toMatchObject({ category: 'dispute', providerPaymentRef: 'pi_9', feeMinor: 1500, sourceRef: 'du_1' });
    });
    test('categorías desconocidas → other; payout normalizado', () => {
        expect(normalizeBalanceTransaction({ id: 't', amount: 1, net: 1, currency: 'eur', created: 1, reporting_category: 'topup' }).category).toBe('other');
        expect(normalizePayout({ id: 'po_1', amount: 950, currency: 'eur', status: 'paid', arrival_date: 2, created: 1, automatic: true }))
            .toMatchObject({ providerRef: 'po_1', amountMinor: 950, currency: 'EUR', status: 'paid', automatic: true });
    });
});
