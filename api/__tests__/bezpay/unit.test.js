/**
 * BEZ-Pay (comercios): piezas puras — máquina de estados, importes, idempotencia y
 * el adaptador de Stripe Connect con un cliente de Stripe simulado.
 */
const sm = require('../../services/bezpay/stateMachine');
const money = require('../../services/bezpay/money');
const idem = require('../../services/bezpay/idempotency');
const { BezPayError, ProviderError } = require('../../services/bezpay/errors');
const sc = require('../../services/bezpay/adapters/stripeConnect');

describe('stateMachine', () => {
    test('los estados terminales no salen a ningún sitio', () => {
        expect([...sm.TERMINAL].sort()).toEqual(['cancelled', 'expired', 'failed', 'refunded']);
        for (const t of sm.TERMINAL) for (const s of sm.STATES) expect(sm.canTransition(t, s)).toBe(false);
    });

    test('unknown nunca vuelve a created ni se queda en sí mismo como transición', () => {
        expect(sm.canTransition('unknown', 'created')).toBe(false);
        expect(sm.decide('unknown', 'unknown')).toBe('noop');
        expect(sm.canTransition('unknown', 'succeeded')).toBe(true);
        expect(sm.canTransition('unknown', 'failed')).toBe(true);
    });

    test('un webhook atrasado no hace retroceder un pago cobrado', () => {
        expect(sm.decide('succeeded', 'processing')).toBe('reject');
        expect(sm.decide('succeeded', 'requires_action')).toBe('reject');
        expect(sm.decide('succeeded', 'failed')).toBe('reject');
        expect(sm.decide('succeeded', 'succeeded')).toBe('noop');
    });

    test('nadie vuelve a created y todos los destinos son estados conocidos', () => {
        for (const [from, tos] of Object.entries(sm.TRANSITIONS)) {
            expect(sm.isState(from)).toBe(true);
            for (const to of tos) {
                expect(sm.isState(to)).toBe(true);
                expect(to).not.toBe('created');
                expect(to).not.toBe(from);
            }
        }
    });

    test('disputa ganada vuelve a cobrado; las devoluciones sólo tras cobrar', () => {
        expect(sm.canTransition('disputed', 'succeeded')).toBe(true);
        expect(sm.canTransition('requires_action', 'refunded')).toBe(false);
        expect(sm.canTransition('succeeded', 'partially_refunded')).toBe(true);
    });
});

describe('money', () => {
    test('sólo enteros positivos en unidades menores, dentro de los topes', () => {
        expect(money.validateAmountMinor(1050)).toBe(1050);
        expect(money.validateAmountMinor('1050')).toBe(1050);
        for (const bad of [10.5, -1, 0, '10.50', null, undefined, NaN, 2 ** 60]) {
            expect(() => money.validateAmountMinor(bad)).toThrow(BezPayError);
        }
        expect(() => money.validateAmountMinor(49)).toThrow(/mínimo/);
        expect(() => money.validateAmountMinor(money.MAX_AMOUNT_MINOR + 1)).toThrow(/máximo/);
    });

    test('monedas: lista cerrada y en mayúsculas', () => {
        expect(money.normalizeCurrency('eur')).toBe('EUR');
        expect(() => money.normalizeCurrency('BTC')).toThrow(BezPayError);
        expect(() => money.normalizeCurrency('JPY')).toThrow(BezPayError);
    });

    test('la comisión redondea hacia abajo, a favor del comercio', () => {
        expect(money.feeFromBps(999, 150)).toBe(14); // 14,985
        expect(money.feeFromBps(1000, 0)).toBe(0);
        expect(() => money.feeFromBps(1000, 10001)).toThrow();
    });
});

describe('idempotency', () => {
    test('el hash no depende del orden de las claves', () => {
        expect(idem.hashRequest({ a: 1, b: { c: 2, d: 3 } })).toBe(idem.hashRequest({ b: { d: 3, c: 2 }, a: 1 }));
        expect(idem.hashRequest({ a: 1 })).not.toBe(idem.hashRequest({ a: 2 }));
    });

    test('la clave es obligatoria y con formato acotado', () => {
        expect(() => idem.validateKey(undefined)).toThrow(/Falta/);
        expect(() => idem.validateKey('corta')).toThrow(BezPayError);
        expect(() => idem.validateKey('con espacios 123')).toThrow(BezPayError);
        expect(idem.validateKey('order-2026-0001')).toBe('order-2026-0001');
    });
});

describe('stripeConnect adapter', () => {
    const session = (over = {}) => ({ id: 'cs_test_1', url: 'https://checkout.stripe.com/c/pay/cs_test_1', status: 'open', payment_status: 'unpaid', payment_intent: null, expires_at: 2_000_000_000, livemode: false, ...over });

    function stripeMock() {
        return {
            checkout: { sessions: { create: jest.fn(async () => session()), retrieve: jest.fn(), expire: jest.fn() } },
            refunds: { create: jest.fn(async () => ({ id: 're_1', status: 'pending' })) },
            accounts: { create: jest.fn(async () => ({ id: 'acct_1', livemode: false })), retrieve: jest.fn() },
            accountLinks: { create: jest.fn(async () => ({ url: 'https://connect.stripe.com/setup/x', expires_at: 2_000_000_000 })) },
        };
    }

    const input = {
        idempotencyKey: 'bezpay_att_1', accountRef: 'acct_comercio', amountMinor: 2599, currency: 'EUR',
        applicationFeeMinor: 39, description: 'Pedido 77', orderRef: 'ORD-77', returnUrl: 'https://tienda.test/vuelta',
        expiresAt: new Date(Date.now() + 10 * 60 * 1000), metadata: { intentId: 'pi-uuid', attemptId: 'att-uuid' },
    };

    test('crea la sesión como cargo directo en la cuenta del comercio, con clave estable', async () => {
        const stripe = stripeMock();
        const a = sc.createStripeConnectAdapter({ stripe });
        const r = await a.createPayment(input);
        const [params, opts] = stripe.checkout.sessions.create.mock.calls[0];
        expect(opts).toEqual({ stripeAccount: 'acct_comercio', idempotencyKey: 'bezpay_att_1' });
        expect(params.line_items[0].price_data).toMatchObject({ currency: 'eur', unit_amount: 2599 });
        expect(params.payment_intent_data.application_fee_amount).toBe(39);
        expect(params.payment_method_types).toBeUndefined();
        // Stripe exige al menos 30 minutos de vida a la sesión.
        expect(params.expires_at).toBeGreaterThanOrEqual(Math.floor(Date.now() / 1000) + 30 * 60 - 2);
        expect(r).toMatchObject({ providerRef: 'cs_test_1', status: 'requires_action', redirectUrl: expect.stringContaining('cs_test_1') });
    });

    test('sin comisión no se envía application_fee_amount', async () => {
        const stripe = stripeMock();
        await sc.createStripeConnectAdapter({ stripe }).createPayment({ ...input, applicationFeeMinor: 0 });
        expect(stripe.checkout.sessions.create.mock.calls[0][0].payment_intent_data.application_fee_amount).toBeUndefined();
    });

    test('estado de la sesión normalizado', () => {
        expect(sc.sessionStatus(session())).toBe('requires_action');
        expect(sc.sessionStatus(session({ status: 'expired' }))).toBe('expired');
        expect(sc.sessionStatus(session({ status: 'complete', payment_status: 'paid' }))).toBe('succeeded');
        expect(sc.sessionStatus(session({ status: 'complete', payment_status: 'unpaid', payment_intent: { id: 'pi', status: 'processing' } }))).toBe('processing');
        expect(sc.sessionStatus(session({ status: 'complete', payment_status: 'unpaid', payment_intent: { id: 'pi', status: 'requires_payment_method' } }))).toBe('failed');
        expect(sc.sessionStatus(session({ status: 'complete', payment_status: 'paid', payment_intent: { id: 'pi', status: 'requires_capture' } }))).toBe('authorized');
    });

    test('errores: rechazo seguro frente a resultado desconocido', () => {
        expect(sc.classifyStripeError({ type: 'StripeCardError', statusCode: 402, code: 'card_declined' })).toMatchObject({ definitive: true, code: 'card_declined' });
        expect(sc.classifyStripeError({ type: 'StripeInvalidRequestError', statusCode: 400 }).definitive).toBe(true);
        expect(sc.classifyStripeError({ type: 'StripeConnectionError' }).definitive).toBe(false);
        expect(sc.classifyStripeError({ type: 'StripeAPIError', statusCode: 500 }).definitive).toBe(false);
        expect(sc.classifyStripeError(new Error('socket hang up')).definitive).toBe(false);
    });

    test('un timeout del SDK sale como ProviderError no definitivo', async () => {
        const stripe = stripeMock();
        stripe.checkout.sessions.create.mockRejectedValueOnce(Object.assign(new Error('timeout'), { type: 'StripeConnectionError' }));
        await expect(sc.createStripeConnectAdapter({ stripe }).createPayment(input)).rejects.toMatchObject({ name: 'ProviderError', definitive: false });
    });

    test('se niega a usar una clave live sin BEZPAY_ALLOW_LIVE', async () => {
        const prev = { key: process.env.STRIPE_SECRET_KEY, allow: process.env.BEZPAY_ALLOW_LIVE };
        process.env.STRIPE_SECRET_KEY = 'sk_live_no_vale';
        delete process.env.BEZPAY_ALLOW_LIVE;
        try {
            await expect(sc.createStripeConnectAdapter().createPayment(input)).rejects.toMatchObject({ code: 'live_mode_disabled', definitive: true });
        } finally {
            if (prev.key === undefined) delete process.env.STRIPE_SECRET_KEY; else process.env.STRIPE_SECRET_KEY = prev.key;
            if (prev.allow !== undefined) process.env.BEZPAY_ALLOW_LIVE = prev.allow;
        }
    });

    describe('webhooks', () => {
        const secret = 'whsec_test_bezpay';
        const stripeLib = require('stripe')('sk_test_dummy');
        const sign = (event, opts = {}) => {
            const payload = JSON.stringify(event);
            const header = stripeLib.webhooks.generateTestHeaderString({ payload, secret, ...opts });
            return { rawBody: Buffer.from(payload), headers: { 'stripe-signature': header } };
        };
        const evt = (over = {}) => ({
            id: 'evt_1', type: 'checkout.session.completed', account: 'acct_comercio', livemode: false, created: 1,
            data: { object: { id: 'cs_test_1', object: 'checkout.session', status: 'complete', payment_status: 'paid', payment_intent: 'pi_1',
                customer_details: { email: 'cliente@example.com', name: 'Ana' }, amount_total: 2599, currency: 'eur' } },
            ...over,
        });

        test('firma válida → evento normalizado y sin datos personales', async () => {
            const a = sc.createStripeConnectAdapter({ webhookSecret: secret });
            const n = await a.verifyWebhook(sign(evt()));
            expect(n).toMatchObject({ eventId: 'evt_1', kind: 'payment', accountRef: 'acct_comercio', objectRef: 'cs_test_1', paymentRef: 'pi_1' });
            const dump = JSON.stringify(n.redacted);
            expect(dump).not.toMatch(/cliente@example.com|Ana/);
            expect(n.redacted.object).toMatchObject({ amount_total: 2599, currency: 'eur' });
        });

        test('firma con otro secreto o caducada → rechazo', async () => {
            const a = sc.createStripeConnectAdapter({ webhookSecret: secret });
            const ajeno = sign(evt());
            ajeno.headers['stripe-signature'] = stripeLib.webhooks.generateTestHeaderString({ payload: ajeno.rawBody.toString(), secret: 'whsec_otro' });
            await expect(a.verifyWebhook(ajeno)).rejects.toMatchObject({ code: 'invalid_signature' });
            const viejo = sign(evt(), { timestamp: Math.floor(Date.now() / 1000) - 3600 });
            await expect(a.verifyWebhook(viejo)).rejects.toMatchObject({ code: 'invalid_signature' });
            await expect(a.verifyWebhook({ rawBody: Buffer.from('{}'), headers: {} })).rejects.toMatchObject({ code: 'invalid_signature' });
        });

        test('evento live con BEZ-Pay en modo test → rechazo', async () => {
            delete process.env.BEZPAY_ALLOW_LIVE;
            const a = sc.createStripeConnectAdapter({ webhookSecret: secret });
            await expect(a.verifyWebhook(sign(evt({ livemode: true })))).rejects.toMatchObject({ code: 'live_mode_disabled' });
        });

        test('clasificación de disputas, devoluciones y cuentas', () => {
            const d = sc.normalizeEvent({ id: 'e', type: 'charge.dispute.created', account: 'acct', data: { object: { id: 'dp_1', payment_intent: 'pi_1', status: 'needs_response', amount: 500, currency: 'eur', evidence_details: { due_by: 2_000_000_000 } } } });
            expect(d).toMatchObject({ kind: 'dispute', objectRef: 'dp_1', paymentRef: 'pi_1', dispute: { status: 'needs_response', amountMinor: 500, currency: 'EUR' } });
            const r = sc.normalizeEvent({ id: 'e', type: 'charge.refunded', account: 'acct', data: { object: { id: 'ch_1', object: 'charge', payment_intent: 'pi_1', amount_refunded: 300 } } });
            expect(r).toMatchObject({ kind: 'refund', paymentRef: 'pi_1', refund: { amountRefundedMinor: 300 } });
            expect(sc.normalizeEvent({ id: 'e', type: 'account.updated', account: 'acct', data: { object: { id: 'acct' } } }).kind).toBe('account');
            expect(sc.normalizeEvent({ id: 'e', type: 'customer.created', data: { object: { id: 'cus' } } }).kind).toBe('other');
        });
    });

    test('ProviderError conserva si el rechazo es definitivo', () => {
        expect(new ProviderError('x', { definitive: true }).definitive).toBe(true);
        expect(new ProviderError('x').definitive).toBe(false);
    });
});
