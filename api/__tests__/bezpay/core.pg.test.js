/**
 * BEZ-Pay (comercios) contra un Postgres REAL y un proveedor simulado.
 *
 * Criterio de salida de la Fase 1: un pago se crea, pasa por el proveedor, se
 * notifica y queda cobrado EXACTAMENTE una vez, con webhooks duplicados, fuera de
 * orden, timeouts y reintentos; y ninguna organización ve los pagos de otra.
 *
 * Sólo corre con BEZPAY_TEST_DATABASE_URL apuntando a una base DESECHABLE (borra tablas):
 *   docker run -d --rm --name bezpay-test-pg -e POSTGRES_PASSWORD=test -e POSTGRES_DB=bezpay -p 55433:5432 postgres:16-alpine
 *   BEZPAY_TEST_DATABASE_URL=postgres://postgres:test@localhost:55433/bezpay pnpm exec jest __tests__/bezpay
 */
const fs = require('fs');
const path = require('path');

const URL = process.env.BEZPAY_TEST_DATABASE_URL;
const maybe = URL ? describe : describe.skip;

jest.mock('../../middleware/security', () => {
    const actual = jest.requireActual('../../middleware/security');
    return {
        ...actual,
        // El JWT no es lo que se prueba aquí: la cabecera x-test-user hace de sesión.
        authenticateToken: (req, res, next) => {
            const u = req.headers['x-test-user'];
            if (!u) return res.status(401).json({ error: 'Authentication required' });
            req.user = { userId: u, role: 'user' };
            return next();
        },
    };
});

jest.mock('../../utils/safeFetch', () => {
    const actual = jest.requireActual('../../utils/safeFetch');
    return {
        ...actual,
        // Sin DNS en los tests: los hosts locales o privados se rechazan, el resto pasa.
        validarDestinoPublico: async (url) => {
            const u = new globalThis.URL(url); // URL a secas es la cadena de conexión de este fichero
            if (u.protocol !== 'https:' || /^(localhost|127\.|10\.|192\.168\.)/.test(u.hostname)) throw new Error('Destino no permitido');
            return u;
        },
    };
});

maybe('BEZ-Pay núcleo (Postgres real)', () => {
    let db; let intents; let inbox; let adapters; let fake; let app; let request;
    let orgA; let orgB;

    beforeAll(async () => {
        process.env.DATABASE_URL = URL;
        process.env.BEZPAY_REQUIRE_KYB = 'true';
        process.env.BEZPAY_PUBLIC_CHECKOUT_LIMIT = '1000';
        db = require('../../db/pool');
        await db.query('DROP TABLE IF EXISTS payment_webhook_deliveries, payment_webhooks, app_registry, bezpay_event_outbox, bezpay_demo_psp_objects, bezpay_webhook_rejections, bezpay_settlement_lines, bezpay_settlement_batches, bezpay_reconciliation_items, bezpay_reconciliation_runs, security_audit_log, bezpay_approvals, bezpay_payment_links, bezpay_journal_lines, bezpay_journal_entries, bezpay_ledger_accounts, bezpay_disputes, bezpay_refunds, bezpay_idempotency_keys, bezpay_provider_events, bezpay_payment_attempts, bezpay_payment_intents, bezpay_merchant_accounts, organization_members, organizations CASCADE');
        await db.query(`CREATE TABLE organizations (
            id UUID PRIMARY KEY DEFAULT gen_random_uuid(), name TEXT NOT NULL,
            verification_status VARCHAR(20) NOT NULL DEFAULT 'verified', legacy_enterprise_id UUID,
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`);
        await db.query(`CREATE TABLE organization_members (
            organization_id UUID NOT NULL REFERENCES organizations(id), user_id TEXT NOT NULL,
            role VARCHAR(20) NOT NULL, status VARCHAR(20) NOT NULL DEFAULT 'active')`);
        await db.query(fs.readFileSync(path.join(__dirname, '../../db/migrations/082_bezpay_core.sql'), 'utf8'));
        await db.query(fs.readFileSync(path.join(__dirname, '../../db/migrations/083_bezpay_ledger.sql'), 'utf8'));
        await db.query(fs.readFileSync(path.join(__dirname, '../../db/migrations/084_bezpay_links_refunds.sql'), 'utf8'));
        await db.query(fs.readFileSync(path.join(__dirname, '../../db/migrations/085_bezpay_reconciliation.sql'), 'utf8'));
        await db.query(fs.readFileSync(path.join(__dirname, '../../db/migrations/086_bezpay_mcp_drafts.sql'), 'utf8'));
        await db.query(fs.readFileSync(path.join(__dirname, '../../db/migrations/087_bezpay_demo_provider.sql'), 'utf8'));
        await db.query(`CREATE TABLE app_registry (
            id UUID PRIMARY KEY DEFAULT gen_random_uuid(), app_name TEXT NOT NULL UNIQUE, enterprise_id UUID,
            is_active BOOLEAN DEFAULT TRUE, created_at TIMESTAMPTZ DEFAULT NOW())`);
        await db.query(`CREATE TABLE payment_webhooks (
            id SERIAL PRIMARY KEY, app_id UUID NOT NULL REFERENCES app_registry(id) ON DELETE CASCADE, url TEXT NOT NULL,
            secret VARCHAR(120) NOT NULL, events JSONB NOT NULL DEFAULT '["payment.settled"]'::jsonb,
            is_active BOOLEAN NOT NULL DEFAULT TRUE, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), UNIQUE (app_id, url))`);
        await db.query(`CREATE TABLE payment_webhook_deliveries (
            id SERIAL PRIMARY KEY, webhook_id INTEGER NOT NULL REFERENCES payment_webhooks(id) ON DELETE CASCADE,
            event_name VARCHAR(60) NOT NULL, payload JSONB NOT NULL, status VARCHAR(20) NOT NULL DEFAULT 'pending',
            attempts INTEGER NOT NULL DEFAULT 0, max_attempts INTEGER NOT NULL DEFAULT 8, next_attempt_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            last_http_status INTEGER, last_error TEXT, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`);
        await db.query(fs.readFileSync(path.join(__dirname, '../../db/migrations/088_bezpay_event_outbox.sql'), 'utf8'));
        await db.query(`CREATE TABLE security_audit_log (
            seq BIGINT PRIMARY KEY, prev_hash CHAR(66) NOT NULL, hash CHAR(66) NOT NULL UNIQUE, occurred_at TIMESTAMPTZ NOT NULL,
            app_id TEXT, agent_id VARCHAR(64), actor VARCHAR(120), event_type VARCHAR(60) NOT NULL, intent_id UUID, payload JSONB)`);

        intents = require('../../services/bezpay/intents');
        inbox = require('../../services/bezpay/inbox');
        adapters = require('../../services/bezpay/adapters');

        const express = require('express');
        request = require('supertest');
        app = express();
        app.use('/api/webhooks/bezpay', require('../../routes/bezpay-webhooks'));
        app.use(express.json());
        app.use('/api/organizations', require('../../routes/bezpay'));
        app.use('/api/bezpay/public', require('../../routes/bezpay-public'));
        app.use('/c', require('../../routes/bezpay-link-page'));
    });

    beforeEach(async () => {
        fake = require('../../services/bezpay/adapters/fake').createFakeAdapter();
        adapters.setAdapterForTests('stripe_connect', fake);
        await db.query('TRUNCATE payment_webhook_deliveries, payment_webhooks, app_registry, bezpay_event_outbox, bezpay_demo_psp_objects, bezpay_webhook_rejections, bezpay_settlement_lines, bezpay_settlement_batches, bezpay_reconciliation_items, bezpay_reconciliation_runs, security_audit_log, bezpay_approvals, bezpay_journal_lines, bezpay_journal_entries, bezpay_ledger_accounts, bezpay_disputes, bezpay_refunds, bezpay_idempotency_keys, bezpay_provider_events, bezpay_payment_attempts, bezpay_payment_intents, bezpay_payment_links, bezpay_merchant_accounts, organization_members, organizations CASCADE');
        orgA = (await db.query(`INSERT INTO organizations (name) VALUES ('Tienda A') RETURNING id`)).rows[0].id;
        orgB = (await db.query(`INSERT INTO organizations (name) VALUES ('Tienda B') RETURNING id`)).rows[0].id;
        await db.query(`INSERT INTO organization_members (organization_id, user_id, role) VALUES
            ($1, 'ana', 'owner'), ($1, 'dev', 'developer'), ($1, 'fin', 'financial'), ($1, 'ope', 'operator'), ($2, 'bea', 'owner')`, [orgA, orgB]);
        for (const [org, ref] of [[orgA, 'acct_A'], [orgB, 'acct_B']]) {
            await db.query(`INSERT INTO bezpay_merchant_accounts (organization_id, provider, provider_account_ref, status, charges_enabled)
                VALUES ($1, 'stripe_connect', $2, 'active', TRUE)`, [org, ref]);
        }
    });

    afterAll(async () => {
        adapters.setAdapterForTests('stripe_connect', null);
        await db.pool.end();
    });

    const input = (over = {}) => ({ amountMinor: 2599, currency: 'EUR', returnUrl: 'https://tienda-a.test/vuelta', orderRef: 'ORD-1', ...over });
    const create = (over) => intents.createIntent({ organizationId: orgA, userId: 'ana', input: input(over) });
    const attemptOf = async (id) => (await db.query('SELECT * FROM bezpay_payment_attempts WHERE payment_intent_id = $1', [id])).rows;
    const webhook = (event) => {
        const { rawBody, headers } = fake.signedEvent(event);
        // La ruta usa el adaptador registrado como stripe_connect (aquí, el simulado).
        return request(app).post('/api/webhooks/bezpay/stripe-connect').set('content-type', 'application/json')
            .set(headers).send(rawBody.toString("utf8"));
    };
    const settle = () => new Promise((r) => setTimeout(r, 50)).then(() => inbox.processPending());

    test('flujo feliz: crear → webhook (x3, desordenados) → cobrado una sola vez', async () => {
        const pi = await create();
        expect(pi).toMatchObject({ status: 'requires_action', amountMinor: 2599, currency: 'EUR', checkoutUrl: expect.stringContaining('fake_cs_') });
        const [att] = await attemptOf(pi.id);
        expect(att.provider_account_ref).toBe('acct_A');

        fake.setStatus(att.provider_ref, 'succeeded');
        const evt = { id: 'evt_ok', type: 'checkout.session.completed', kind: 'payment', account: 'acct_A', objectRef: att.provider_ref, paymentRef: att.provider_payment_ref };
        const r1 = await webhook(evt);
        const r2 = await webhook(evt);
        expect(r1.status).toBe(200);
        expect(r2.body).toEqual({ received: true, duplicate: true });
        // Un evento atrasado de «sesión abierta» no hace retroceder nada.
        await webhook({ ...evt, id: 'evt_old', type: 'checkout.session.async_payment_pending' });
        await settle();

        const after = await intents.getIntent({ organizationId: orgA, intentId: pi.id });
        expect(after.status).toBe('succeeded');
        expect(after.checkoutUrl).toBeNull();
        expect((await db.query('SELECT COUNT(*)::int AS n FROM bezpay_provider_events')).rows[0].n).toBe(2);
        expect(fake.calls.createPayment).toBe(1);
    });

    test('timeout DESPUÉS de crear en el PSP → unknown → refresh recupera la MISMA sesión', async () => {
        fake.behaviour.create = 'timeout_after';
        const pi = await create();
        expect(pi.status).toBe('unknown');
        expect(pi.checkoutUrl).toBeNull();
        expect((await attemptOf(pi.id))[0].provider_ref).toBeNull();

        fake.behaviour.create = 'ok';
        const r = await intents.refreshIntent({ organizationId: orgA, intentId: pi.id });
        expect(r.status).toBe('requires_action');
        // Una sola sesión en el PSP aunque se llamó dos veces a createPayment.
        expect(fake.payments.size).toBe(1);
        expect(fake.calls.createPayment).toBe(2);
    });

    test('timeout ANTES de crear: sigue unknown, el barrido lo resuelve sin duplicar', async () => {
        fake.behaviour.create = 'timeout_before';
        const pi = await create();
        expect(pi.status).toBe('unknown');
        fake.behaviour.create = 'ok';
        await db.query(`UPDATE bezpay_payment_intents SET updated_at = NOW() - INTERVAL '5 minutes' WHERE id = $1`, [pi.id]);
        expect(await intents.sweepOpenIntents()).toEqual({ checked: 1, resolved: 1 });
        expect((await intents.getIntent({ organizationId: orgA, intentId: pi.id })).status).toBe('requires_action');
        expect(fake.payments.size).toBe(1);
    });

    test('unknown no se convierte en failed si el PSP sigue sin responder', async () => {
        fake.behaviour.create = 'timeout_after';
        const pi = await create();
        fake.behaviour.create = 'timeout_before';
        await expect(intents.refreshIntent({ organizationId: orgA, intentId: pi.id })).resolves.toMatchObject({ status: 'unknown' });
        fake.behaviour.create = 'ok';
        await intents.refreshIntent({ organizationId: orgA, intentId: pi.id });
        const [att] = await attemptOf(pi.id);
        fake.behaviour.get = 'timeout';
        await expect(intents.refreshIntent({ organizationId: orgA, intentId: pi.id })).rejects.toMatchObject({ code: 'provider_unavailable', retryable: true });
        expect((await intents.getIntent({ organizationId: orgA, intentId: pi.id })).status).toBe('requires_action');
        expect(att.provider_ref).toBeTruthy();
    });

    test('rechazo definitivo del PSP → failed con su código', async () => {
        fake.behaviour.create = 'decline';
        const pi = await create();
        expect(pi).toMatchObject({ status: 'failed', failureCode: 'card_declined' });
    });

    test('sin cuenta de cobro activa no se crea nada', async () => {
        await db.query(`UPDATE bezpay_merchant_accounts SET charges_enabled = FALSE, status = 'restricted' WHERE organization_id = $1`, [orgA]);
        await expect(create()).rejects.toMatchObject({ code: 'merchant_not_ready', status: 409 });
        expect((await db.query('SELECT COUNT(*)::int AS n FROM bezpay_payment_intents')).rows[0].n).toBe(0);
    });

    test('validación: importe, moneda y URL de vuelta', async () => {
        await expect(create({ amountMinor: 25.99 })).rejects.toMatchObject({ code: 'invalid_amount' });
        await expect(create({ currency: 'XXX' })).rejects.toMatchObject({ code: 'unsupported_currency' });
        await expect(create({ returnUrl: 'javascript:alert(1)' })).rejects.toMatchObject({ code: 'invalid_return_url' });
        await expect(create({ returnUrl: 'http://tienda.test/vuelta' })).rejects.toMatchObject({ code: 'invalid_return_url' });
    });

    test('cancelar: expira la sesión en el PSP; un pago cobrado no se cancela', async () => {
        const pi = await create();
        expect((await intents.cancelIntent({ organizationId: orgA, intentId: pi.id })).status).toBe('cancelled');
        expect(fake.calls.cancelPayment).toBe(1);

        const pi2 = await create({ orderRef: 'ORD-2' });
        const [att] = await attemptOf(pi2.id);
        fake.setStatus(att.provider_ref, 'succeeded');
        await intents.refreshIntent({ organizationId: orgA, intentId: pi2.id });
        await expect(intents.cancelIntent({ organizationId: orgA, intentId: pi2.id })).rejects.toMatchObject({ code: 'not_cancellable' });
    });

    test('aislamiento: la organización B no ve ni toca los pagos de A', async () => {
        const pi = await create();
        await expect(intents.getIntent({ organizationId: orgB, intentId: pi.id })).rejects.toMatchObject({ status: 404 });
        await expect(intents.cancelIntent({ organizationId: orgB, intentId: pi.id })).rejects.toMatchObject({ status: 404 });
        expect((await intents.listTransactions({ organizationId: orgB })).data).toHaveLength(0);

        // Por HTTP: un miembro de B no entra en la ruta de A.
        const res = await request(app).get(`/api/organizations/${orgA}/bezpay/payment-intents/${pi.id}`).set('x-test-user', 'bea');
        expect(res.status).toBe(403);
    });

    test('un webhook de OTRA cuenta conectada no mueve un pago ajeno', async () => {
        const pi = await create();
        const [att] = await attemptOf(pi.id);
        fake.setStatus(att.provider_ref, 'succeeded');
        await webhook({ id: 'evt_spoof', type: 'checkout.session.completed', kind: 'payment', account: 'acct_B', objectRef: att.provider_ref });
        await settle();
        expect((await intents.getIntent({ organizationId: orgA, intentId: pi.id })).status).toBe('requires_action');
        expect((await db.query(`SELECT status FROM bezpay_provider_events WHERE provider_event_id = 'evt_spoof'`)).rows[0].status).toBe('ignored');
    });

    test('firma mala → 400 y no se guarda', async () => {
        const { rawBody } = fake.signedEvent({ id: 'evt_bad', kind: 'payment' });
        const res = await request(app).post('/api/webhooks/bezpay/stripe-connect').set('content-type', 'application/json')
            .set("x-fake-signature", "f".repeat(64)).send(rawBody.toString("utf8"));
        expect(res.status).toBe(400);
        expect((await db.query('SELECT COUNT(*)::int AS n FROM bezpay_provider_events')).rows[0].n).toBe(0);
    });

    test('disputa y devolución parcial llegadas por webhook', async () => {
        const pi = await create();
        const [att] = await attemptOf(pi.id);
        fake.setStatus(att.provider_ref, 'succeeded');
        await intents.refreshIntent({ organizationId: orgA, intentId: pi.id });

        await webhook({ id: 'evt_ref', type: 'charge.refunded', kind: 'refund', account: 'acct_A', paymentRef: att.provider_payment_ref });
        await settle(); // sin importe devuelto: se ignora
        const ev = { id: 'evt_ref2', type: 'charge.refunded', kind: 'refund', account: 'acct_A', paymentRef: att.provider_payment_ref };
        // El simulado no lleva `refund` en verifyWebhook: se inyecta como lo haría Stripe.
        const origVerify = fake.verifyWebhook;
        fake.verifyWebhook = async (args) => ({ ...(await origVerify(args)), refund: { amountRefundedMinor: 1000 } });
        await webhook(ev);
        await settle();
        let now = await intents.getIntent({ organizationId: orgA, intentId: pi.id });
        expect(now).toMatchObject({ status: 'partially_refunded', amountRefundedMinor: 1000 });

        fake.verifyWebhook = async (args) => ({ ...(await origVerify(args)), dispute: { status: 'needs_response', amountMinor: 1599, currency: 'EUR' } });
        await webhook({ id: 'evt_dp', type: 'charge.dispute.created', kind: 'dispute', account: 'acct_A', objectRef: 'dp_1', paymentRef: att.provider_payment_ref });
        await settle();
        now = await intents.getIntent({ organizationId: orgA, intentId: pi.id });
        expect(now.status).toBe('disputed');
        expect((await db.query('SELECT status FROM bezpay_disputes')).rows[0].status).toBe('needs_response');
    });

    test('evento que falla se reintenta con backoff y acaba en dead', async () => {
        const pi = await create();
        const [att] = await attemptOf(pi.id);
        fake.behaviour.get = 'timeout';
        await webhook({ id: 'evt_retry', type: 'checkout.session.completed', kind: 'payment', account: 'acct_A', objectRef: att.provider_ref });
        await settle();
        const row = (await db.query(`SELECT * FROM bezpay_provider_events WHERE provider_event_id = 'evt_retry'`)).rows[0];
        expect(row).toMatchObject({ status: 'pending', attempts: 1 });
        expect(new Date(row.next_attempt_at).getTime()).toBeGreaterThan(Date.now());
        await db.query(`UPDATE bezpay_provider_events SET attempts = $1, next_attempt_at = NOW() WHERE id = $2`, [inbox.MAX_ATTEMPTS - 1, row.id]);
        await inbox.processPending();
        expect((await db.query('SELECT status FROM bezpay_provider_events WHERE id = $1', [row.id])).rows[0].status).toBe('dead');
        expect(await inbox.replayEvent(row.id)).toBe(true);
    });

    describe('HTTP', () => {
        const post = (key, body, user = 'ana') => request(app).post(`/api/organizations/${orgA}/bezpay/payment-intents`)
            .set('x-test-user', user).set('Idempotency-Key', key).send(body);

        test('Idempotency-Key: misma petición → misma respuesta; cuerpo distinto → 409', async () => {
            const a = await post('pedido-0001', input());
            expect(a.status).toBe(201);
            expect(a.headers['x-correlation-id']).toBeTruthy();
            const b = await post('pedido-0001', input());
            expect(b.status).toBe(201);
            expect(b.headers['idempotent-replayed']).toBe('true');
            expect(b.body.paymentIntent.id).toBe(a.body.paymentIntent.id);
            const c = await post('pedido-0001', input({ amountMinor: 9999 }));
            expect(c.status).toBe(409);
            expect(c.body).toMatchObject({ code: 'idempotency_key_reused', retryable: false, correlation_id: expect.any(String) });
            expect(fake.calls.createPayment).toBe(1);
        });

        test('peticiones simultáneas con la misma clave crean un solo pago', async () => {
            const res = await Promise.all(Array.from({ length: 8 }, () => post('pedido-concurrente', input())));
            const ok = res.filter((r) => r.status === 201);
            expect(ok.length).toBeGreaterThanOrEqual(1);
            for (const r of res) expect([201, 409]).toContain(r.status);
            expect(new Set(ok.map((r) => r.body.paymentIntent.id)).size).toBe(1);
            expect((await db.query('SELECT COUNT(*)::int AS n FROM bezpay_payment_intents')).rows[0].n).toBe(1);
        });

        test('un error de validación libera la clave', async () => {
            expect((await post('pedido-0002', input({ amountMinor: -1 }))).status).toBe(422);
            expect((await post('pedido-0002', input())).status).toBe(201);
        });

        test('sin Idempotency-Key → 400; rol developer no cobra', async () => {
            const r = await request(app).post(`/api/organizations/${orgA}/bezpay/payment-intents`).set('x-test-user', 'ana').send(input());
            expect(r.status).toBe(400);
            expect(r.body.code).toBe('idempotency_key_required');
            expect((await post('pedido-0003', input(), 'dev')).status).toBe(403);
        });

        test('listado paginado por cursor, filtrable por estado', async () => {
            for (let i = 0; i < 5; i += 1) await create({ orderRef: `ORD-${i}` });
            const p1 = await request(app).get(`/api/organizations/${orgA}/bezpay/transactions?limit=2`).set('x-test-user', 'dev');
            expect(p1.status).toBe(200);
            expect(p1.body.data).toHaveLength(2);
            const p2 = await request(app).get(`/api/organizations/${orgA}/bezpay/transactions?limit=2&cursor=${p1.body.nextCursor}`).set('x-test-user', 'dev');
            const p3 = await request(app).get(`/api/organizations/${orgA}/bezpay/transactions?limit=2&cursor=${p2.body.nextCursor}`).set('x-test-user', 'dev');
            const ids = [...p1.body.data, ...p2.body.data, ...p3.body.data].map((x) => x.id);
            expect(new Set(ids).size).toBe(5);
            expect(p3.body.nextCursor).toBeNull();
            const bad = await request(app).get(`/api/organizations/${orgA}/bezpay/transactions?cursor=zzz`).set('x-test-user', 'dev');
            expect(bad.status).toBe(400);
            const f = await request(app).get(`/api/organizations/${orgA}/bezpay/transactions?status=succeeded`).set('x-test-user', 'dev');
            expect(f.body.data).toHaveLength(0);
        });

        test('onboarding exige KYB de BeZhas y sólo owner/admin', async () => {
            await db.query('DELETE FROM bezpay_merchant_accounts WHERE organization_id = $1', [orgA]);
            await db.query(`UPDATE organizations SET verification_status = 'pending' WHERE id = $1`, [orgA]);
            const url = `/api/organizations/${orgA}/bezpay/merchant-account/onboarding`;
            expect((await request(app).post(url).set('x-test-user', 'ana')).body.code).toBe('kyb_required');
            await db.query(`UPDATE organizations SET verification_status = 'verified' WHERE id = $1`, [orgA]);
            expect((await request(app).post(url).set('x-test-user', 'dev')).status).toBe(403);
            const ok = await request(app).post(url).set('x-test-user', 'ana');
            expect(ok.status).toBe(200);
            expect(ok.body.onboardingUrl).toContain('fake.test/onboard');
            const st = await request(app).get(`/api/organizations/${orgA}/bezpay/merchant-account`).set('x-test-user', 'dev');
            expect(st.body.account).toMatchObject({ status: 'active', chargesEnabled: true });
        });
    });

    describe('libro de doble partida', () => {
        const ledgerSvc = () => require('../../services/bezpay/ledger');
        const sm = require('../../services/bezpay/stateMachine');
        const bal = async (org = orgA) => Object.fromEntries((await ledgerSvc().balances(db.query, org)).accounts.map((a) => [a.code, a.balanceMinor]));
        const unbalanced = async () => (await db.query(`SELECT entry_id FROM bezpay_journal_lines GROUP BY entry_id, currency HAVING SUM(amount_minor) <> 0`)).rows;
        const paidIntent = async (over) => {
            const pi = await create(over);
            const [att] = await attemptOf(pi.id);
            fake.setStatus(att.provider_ref, 'succeeded');
            await intents.refreshIntent({ organizationId: orgA, intentId: pi.id });
            return { pi, att };
        };

        test('cobro, devolución parcial, disputa ganada: asientos cuadrados y sin duplicar', async () => {
            const { pi, att } = await paidIntent();
            await intents.refreshIntent({ organizationId: orgA, intentId: pi.id }); // repetir no apunta dos veces
            expect(await bal()).toEqual({ psp_receivable: 2599, sales: -2599 });

            const origVerify = fake.verifyWebhook;
            fake.verifyWebhook = async (a) => ({ ...(await origVerify(a)), refund: { amountRefundedMinor: 1000 } });
            const refundEvt = { id: 'evt_r1', type: 'charge.refunded', kind: 'refund', account: 'acct_A', paymentRef: att.provider_payment_ref };
            await webhook(refundEvt);
            await webhook({ ...refundEvt, id: 'evt_r1_bis' }); // mismo acumulado con otro id: no apunta otra vez
            await settle();
            expect(await bal()).toEqual({ psp_receivable: 1599, sales: -2599, refunds: 1000 });

            fake.verifyWebhook = async (a) => ({ ...(await origVerify(a)), dispute: { status: 'needs_response', amountMinor: 1599, currency: 'EUR' } });
            await webhook({ id: 'evt_d1', type: 'charge.dispute.created', kind: 'dispute', account: 'acct_A', objectRef: 'dp_9', paymentRef: att.provider_payment_ref });
            await settle();
            expect(await bal()).toEqual({ psp_receivable: 0, sales: -2599, refunds: 1000, disputes: 1599 });

            fake.verifyWebhook = async (a) => ({ ...(await origVerify(a)), dispute: { status: 'won', amountMinor: 1599, currency: 'EUR' } });
            await webhook({ id: 'evt_d2', type: 'charge.dispute.closed', kind: 'dispute', account: 'acct_A', objectRef: 'dp_9', paymentRef: att.provider_payment_ref });
            await settle();
            fake.verifyWebhook = origVerify;
            expect(await bal()).toEqual({ psp_receivable: 1599, sales: -2599, refunds: 1000, disputes: 0 });

            const res = await request(app).get(`/api/organizations/${orgA}/bezpay/payment-intents/${pi.id}/ledger`).set('x-test-user', 'ana');
            expect(res.status).toBe(200);
            expect(res.body.kind).toBe('accounting_record');
            expect(res.body.entries.map((e) => e.type)).toEqual(['payment_captured', 'refund', 'dispute_opened', 'dispute_won']);
            for (const e of res.body.entries) expect(e.lines.reduce((x, l) => x + l.amountMinor, 0)).toBe(0);
            expect(await unbalanced()).toEqual([]);
        });

        test('comisión de BeZhas: se apunta como gasto del comercio', async () => {
            process.env.BEZPAY_APPLICATION_FEE_BPS = '150';
            try {
                await paidIntent({ amountMinor: 10000 });
            } finally {
                delete process.env.BEZPAY_APPLICATION_FEE_BPS;
            }
            expect(await bal()).toEqual({ psp_receivable: 9850, sales: -10000, platform_fee: 150 });
        });

        test('la base rechaza asientos descuadrados, de una sola línea, y cualquier cambio', async () => {
            const { pi } = await paidIntent();
            const client = await db.getClient();
            const tryTx = async (fn) => {
                await client.query('BEGIN');
                try { await fn(); await client.query('COMMIT'); return null; } catch (e) { await client.query('ROLLBACK').catch(() => {}); return e; }
            };
            try {
                const accs = (await client.query(`SELECT id, code FROM bezpay_ledger_accounts WHERE organization_id = $1`, [orgA])).rows;
                const acc = (c) => accs.find((a) => a.code === c).id;
                const mk = async (ref) => (await client.query(
                    `INSERT INTO bezpay_journal_entries (organization_id, payment_intent_id, entry_type, source_ref) VALUES ($1, $2, 'adjustment', $3) RETURNING id`,
                    [orgA, pi.id, ref])).rows[0].id;

                let err = await tryTx(async () => {
                    const e = await mk('adj-1');
                    await client.query(`INSERT INTO bezpay_journal_lines (entry_id, account_id, currency, amount_minor) VALUES ($1, $2, 'EUR', 5), ($1, $3, 'EUR', -4)`, [e, acc('sales'), acc('psp_receivable')]);
                });
                expect(err && err.message).toMatch(/no cuadra/);
                err = await tryTx(async () => { await mk('adj-2'); });
                expect(err && err.message).toMatch(/mínimo 2/);
                err = await tryTx(async () => {
                    const e = await mk('adj-3');
                    await client.query(`INSERT INTO bezpay_journal_lines (entry_id, account_id, currency, amount_minor) VALUES ($1, $2, 'USD', 5), ($1, $3, 'EUR', -5)`, [e, acc('sales'), acc('psp_receivable')]);
                });
                expect(err && err.message).toMatch(/la línea es en USD/);
                const other = (await client.query(`INSERT INTO bezpay_ledger_accounts (organization_id, code, currency) VALUES ($1, 'sales', 'EUR') RETURNING id`, [orgB])).rows[0].id;
                err = await tryTx(async () => {
                    const e = await mk('adj-4');
                    await client.query(`INSERT INTO bezpay_journal_lines (entry_id, account_id, currency, amount_minor) VALUES ($1, $2, 'EUR', 5), ($1, $3, 'EUR', -5)`, [e, other, acc('psp_receivable')]);
                });
                expect(err && err.message).toMatch(/no es de la organización/);
                // Una corrección cuadrada sí entra.
                expect(await tryTx(async () => {
                    const e = await mk('adj-ok');
                    await client.query(`INSERT INTO bezpay_journal_lines (entry_id, account_id, currency, amount_minor) VALUES ($1, $2, 'EUR', 5), ($1, $3, 'EUR', -5)`, [e, acc('sales'), acc('psp_receivable')]);
                })).toBeNull();
                for (const sql of ['UPDATE bezpay_journal_lines SET amount_minor = amount_minor * 2', 'DELETE FROM bezpay_journal_lines',
                    "UPDATE bezpay_journal_entries SET description = 'x'", 'DELETE FROM bezpay_journal_entries', 'DELETE FROM bezpay_ledger_accounts']) {
                    err = await tryTx(async () => { await client.query(sql); });
                    expect(err && err.message).toMatch(/no permitido/);
                }
            } finally {
                client.release();
            }
            expect(await unbalanced()).toEqual([]);
        });

        test('propiedad: secuencias aleatorias de eventos contra la base cuadran siempre', async () => {
            let s = 7;
            const r = () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 2 ** 32; };
            const created = [];
            for (let k = 0; k < 6; k += 1) created.push(await create({ orderRef: `P-${k}`, amountMinor: 100 + Math.floor(r() * 90000) }));
            for (let step = 0; step < 120; step += 1) {
                const pi = created[Math.floor(r() * created.length)];
                const [att] = await attemptOf(pi.id);
                const op = r();
                if (op < 0.35) {
                    const to = ['succeeded', 'failed', 'processing', 'expired'][Math.floor(r() * 4)];
                    await intents.applyAttemptResult(att.id, { status: to });
                } else {
                    const to = sm.STATES[Math.floor(r() * sm.STATES.length)];
                    const opts = r() < 0.4 ? { amountRefundedMinor: Math.floor(r() * 100000) } : {};
                    if (r() < 0.5) opts.dispute = { ref: `dp_${step}`, amountMinor: r() < 0.5 ? Math.floor(r() * 50000) : undefined };
                    await intents.applyIntentStatus(pi.id, to, opts);
                }
            }
            expect(await unbalanced()).toEqual([]);
            const b = await bal();
            expect(Object.values(b).reduce((x, v) => x + v, 0)).toBe(0);
            const rows = (await db.query('SELECT * FROM bezpay_payment_intents WHERE organization_id = $1', [orgA])).rows;
            const paid = rows.filter((x) => sm.PAID.includes(x.status));
            expect(-(b.sales || 0)).toBe(paid.reduce((x, i) => x + Number(i.amount_minor), 0));
            expect(b.refunds || 0).toBe(paid.reduce((x, i) => x + Number(i.amount_refunded_minor), 0));
            expect(b.disputes || 0).toBeGreaterThanOrEqual(0);
        });

        test('HTTP: saldos son registro contable; developer no entra; otra organización tampoco', async () => {
            await paidIntent();
            const ok = await request(app).get(`/api/organizations/${orgA}/bezpay/ledger/balances`).set('x-test-user', 'ana');
            expect(ok.status).toBe(200);
            expect(ok.body).toMatchObject({ kind: 'accounting_record', note: expect.stringMatching(/No es un saldo disponible/) });
            expect((await request(app).get(`/api/organizations/${orgA}/bezpay/ledger/balances`).set('x-test-user', 'dev')).status).toBe(403);
            const { pi } = await paidIntent({ orderRef: 'X' });
            const other = await request(app).get(`/api/organizations/${orgB}/bezpay/payment-intents/${pi.id}/ledger`).set('x-test-user', 'bea');
            expect(other.status).toBe(404);
            const empty = await request(app).get(`/api/organizations/${orgB}/bezpay/ledger/balances`).set('x-test-user', 'bea');
            expect(empty.body.accounts).toEqual([]);
        });
    });

    describe('Fase 3: devoluciones con doble aprobación', () => {
        const refundsSvc = () => require('../../services/bezpay/refunds');
        const api = (path) => `/api/organizations/${orgA}/bezpay${path}`;
        const paid = async (over) => {
            const pi = await create(over);
            const [att] = await attemptOf(pi.id);
            fake.setStatus(att.provider_ref, 'succeeded');
            await intents.refreshIntent({ organizationId: orgA, intentId: pi.id });
            return pi;
        };
        const refundReq = (piId, body, user = 'fin', key = `dev-${Math.random().toString(36).slice(2)}`) =>
            request(app).post(api(`/payment-intents/${piId}/refunds`)).set('x-test-user', user).set('Idempotency-Key', key).send(body);
        const intentRow = async (id) => (await db.query('SELECT * FROM bezpay_payment_intents WHERE id = $1', [id])).rows[0];
        const bal = async () => Object.fromEntries((await require('../../services/bezpay/ledger').balances(db.query, orgA)).accounts.map((a) => [a.code, a.balanceMinor]));

        beforeEach(() => { process.env.BEZPAY_REFUND_APPROVAL_THRESHOLD_MINOR = '1000'; });
        afterAll(() => { delete process.env.BEZPAY_REFUND_APPROVAL_THRESHOLD_MINOR; });

        test('bajo el umbral: va directa al PSP; al confirmarse pasa a la intención y al libro', async () => {
            const pi = await paid();
            const r = await refundReq(pi.id, { amountMinor: 500, reason: 'talla' });
            expect(r.status).toBe(201);
            expect(r.body.refund).toMatchObject({ status: 'pending', amountMinor: 500 });
            expect(fake.calls.refundPayment).toBe(1);
            // El PSP la completa; el barrido lo detecta.
            const row = (await db.query('SELECT * FROM bezpay_refunds')).rows[0];
            expect(row.provider_idempotency_key).toBe(`bezpay_ref_${row.id}`);
            fake.setRefundStatus(row.provider_ref, 'succeeded');
            await db.query(`UPDATE bezpay_refunds SET updated_at = NOW() - INTERVAL '5 minutes'`);
            expect(await refundsSvc().sweepRefunds()).toEqual({ checked: 1, resolved: 1 });
            expect(await intentRow(pi.id)).toMatchObject({ status: 'partially_refunded', amount_refunded_minor: '500' });
            expect(await bal()).toMatchObject({ refunds: 500, psp_receivable: 2099 });
            const audit = (await db.query('SELECT event_type, actor FROM security_audit_log ORDER BY seq')).rows.map((x) => x.event_type);
            expect(audit).toEqual(['bezpay.refund.requested', 'bezpay.refund.pending', 'bezpay.refund.succeeded']);
        });

        test('sobre el umbral: espera aprobación; quien la pidió no puede aprobarla; otra persona sí', async () => {
            const pi = await paid();
            const r = await refundReq(pi.id, { amountMinor: 2000 }, 'fin');
            expect(r.status).toBe(202);
            const refundId = r.body.refund.id;
            expect(r.body.refund.status).toBe('pending_approval');
            expect(fake.calls.refundPayment).toBe(0);

            const self = await request(app).post(api(`/refunds/${refundId}/approve`)).set('x-test-user', 'fin');
            expect(self.status).toBe(403);
            expect(self.body.code).toBe('self_approval');
            expect((await request(app).post(api(`/refunds/${refundId}/approve`)).set('x-test-user', 'ope')).status).toBe(403); // rol sin permiso
            expect((await request(app).post(api(`/refunds/${refundId}/approve`)).set('x-test-user', 'bea')).status).toBe(403); // otra organización

            const ok = await request(app).post(api(`/refunds/${refundId}/approve`)).set('x-test-user', 'ana').send({ note: 'ok' });
            expect(ok.status).toBe(200);
            expect(ok.body.refund.status).toBe('pending');
            expect(fake.calls.refundPayment).toBe(1);
            const again = await request(app).post(api(`/refunds/${refundId}/approve`)).set('x-test-user', 'ana');
            expect(again.status).toBe(409);
            expect((await db.query('SELECT decided_by, decision FROM bezpay_approvals')).rows).toEqual([{ decided_by: 'ana', decision: 'approved' }]);
        });

        test('rechazada: no llega al PSP y libera el importe', async () => {
            const pi = await paid();
            const r = await refundReq(pi.id, { amountMinor: 2599 }, 'fin');
            const id = r.body.refund.id;
            expect((await refundReq(pi.id, { amountMinor: 100 }, 'fin')).body.code).toBe('amount_exceeds_refundable');
            const rej = await request(app).post(api(`/refunds/${id}/reject`)).set('x-test-user', 'ana');
            expect(rej.body.refund.status).toBe('rejected');
            expect(fake.calls.refundPayment).toBe(0);
            expect((await refundReq(pi.id, { amountMinor: 100 }, 'fin')).status).toBe(201);
        });

        test('no se devuelve más de lo cobrado, ni un pago no cobrado, ni sin rol', async () => {
            const pi = await paid();
            expect((await refundReq(pi.id, { amountMinor: 2600 })).body.code).toBe('amount_exceeds_refundable');
            const open = await create({ orderRef: 'abierto' });
            expect((await refundReq(open.id, { amountMinor: 100 })).body.code).toBe('not_refundable');
            expect((await refundReq(pi.id, { amountMinor: 100 }, 'ope')).status).toBe(403);
            expect((await refundReq(pi.id, { amountMinor: 100 }, 'bea')).status).toBe(403);
            expect((await request(app).post(api(`/payment-intents/${pi.id}/refunds`)).set('x-test-user', 'fin').send({ amountMinor: 100 })).status).toBe(400);
        });

        test('peticiones simultáneas no superan lo cobrado', async () => {
            const pi = await paid({ amountMinor: 1000 });
            process.env.BEZPAY_REFUND_APPROVAL_THRESHOLD_MINOR = '100000';
            const res = await Promise.all(Array.from({ length: 6 }, (_, k) => refundReq(pi.id, { amountMinor: 400 }, 'fin', `conc-${k}-xxxxxx`)));
            expect(res.filter((x) => x.status === 201)).toHaveLength(2);
            const total = (await db.query(`SELECT SUM(amount_minor)::int AS s FROM bezpay_refunds`)).rows[0].s;
            expect(total).toBe(800);
        });

        test('misma Idempotency-Key: una sola devolución', async () => {
            const pi = await paid();
            const a = await refundReq(pi.id, { amountMinor: 300 }, 'fin', 'misma-clave-123');
            const b = await refundReq(pi.id, { amountMinor: 300 }, 'fin', 'misma-clave-123');
            expect(b.headers['idempotent-replayed']).toBe('true');
            expect(b.body.refund.id).toBe(a.body.refund.id);
            expect(fake.calls.refundPayment).toBe(1);
        });

        test('PSP sin respuesta: unknown, y el barrido repite con la MISMA clave sin duplicar', async () => {
            const pi = await paid();
            fake.behaviour.refund = 'timeout_after';
            const r = await refundReq(pi.id, { amountMinor: 700 });
            expect(r.body.refund.status).toBe('unknown');
            fake.behaviour.refund = 'ok';
            await db.query(`UPDATE bezpay_refunds SET updated_at = NOW() - INTERVAL '5 minutes'`);
            await refundsSvc().sweepRefunds();
            expect((await db.query('SELECT status FROM bezpay_refunds')).rows[0].status).toBe('pending');
            expect(fake.refunds.size).toBe(1);
            expect(fake.calls.refundPayment).toBe(2);
        });

        test('línea de tiempo del pago: intentos, devoluciones; ajena → 404', async () => {
            const pi = await paid();
            await refundReq(pi.id, { amountMinor: 200 });
            const t = await request(app).get(api(`/payment-intents/${pi.id}/timeline`)).set('x-test-user', 'dev');
            expect(t.status).toBe(200);
            expect(t.body.attempts).toHaveLength(1);
            expect(t.body.refunds).toHaveLength(1);
            expect(t.body.paymentIntent.id).toBe(pi.id);
            const other = await request(app).get(`/api/organizations/${orgB}/bezpay/payment-intents/${pi.id}/timeline`).set('x-test-user', 'bea');
            expect(other.status).toBe(404);
        });
    });

    describe('Fase 3: enlaces de pago', () => {
        const api = (path) => `/api/organizations/${orgA}/bezpay${path}`;
        const newLink = (body, user = 'ana') => request(app).post(api('/payment-links')).set('x-test-user', user).send(body);
        const pub = (token, path = '') => `/api/bezpay/public/links/${token}${path}`;
        const checkout = (token, key = `k-${Math.random().toString(36).slice(2)}xx`) => request(app).post(pub(token, '/checkout')).set('Idempotency-Key', key);
        const tokenOf = (url) => url.split('/c/')[1];

        test('crear: la URL sólo se ve una vez y en la base queda el hash', async () => {
            const r = await newLink({ amountMinor: 1500, currency: 'eur', description: 'Clase de yoga', maxUses: 2 });
            expect(r.status).toBe(201);
            expect(r.body.url).toMatch(/\/c\/bzl_[A-Za-z0-9_-]{43}$/);
            const token = tokenOf(r.body.url);
            const row = (await db.query('SELECT * FROM bezpay_payment_links')).rows[0];
            expect(row.token_hash).toHaveLength(64);
            expect(JSON.stringify(row)).not.toContain(token);
            const list = await request(app).get(api('/payment-links')).set('x-test-user', 'dev');
            expect(list.body.data[0]).toMatchObject({ state: 'active', amountMinor: 1500, currency: 'EUR', paidCount: 0, maxUses: 2 });
            expect(JSON.stringify(list.body)).not.toContain(token);
            expect((await newLink({ amountMinor: 1500, currency: 'EUR' }, 'dev')).status).toBe(403);
        });

        test('pagar por el enlace: página pública, checkout idempotente, estado consultado al PSP', async () => {
            const { url } = (await newLink({ amountMinor: 1500, currency: 'EUR', description: 'Clase' })).body;
            const token = tokenOf(url);
            const info = await request(app).get(pub(token));
            expect(info.body.link).toEqual({ merchantName: 'Tienda A', state: 'active', amountMinor: 1500, currency: 'EUR', description: 'Clase', expiresAt: null });

            const a = await checkout(token, 'visita-0001');
            const b = await checkout(token, 'visita-0001');
            expect(a.status).toBe(201);
            expect(b.body.payment.paymentId).toBe(a.body.payment.paymentId);
            expect(a.body.payment.checkoutUrl).toContain('fake.test/pay');
            expect(fake.calls.createPayment).toBe(1);
            const pi = await intents.getIntent({ organizationId: orgA, intentId: a.body.payment.paymentId });
            expect(pi).toMatchObject({ amountMinor: 1500, paymentLinkId: expect.any(String) });
            const intent = (await db.query('SELECT return_url FROM bezpay_payment_intents WHERE id = $1', [pi.id])).rows[0];
            expect(intent.return_url).toBe(`${url}?pago=${pi.id}`);

            const [att] = await attemptOf(pi.id);
            fake.setStatus(att.provider_ref, 'succeeded');
            const st = await request(app).get(pub(token, `/payments/${pi.id}`));
            expect(st.body.payment.status).toBe('succeeded');
            // El id de un pago sólo vale con SU enlace.
            const { url: url2 } = (await newLink({ amountMinor: 900, currency: 'EUR' })).body;
            expect((await request(app).get(pub(tokenOf(url2), `/payments/${pi.id}`))).status).toBe(404);
        });

        test('un solo uso: dos visitas simultáneas no cobran dos veces; cancelado y caducado no aceptan pagos', async () => {
            const { url } = (await newLink({ amountMinor: 1500, currency: 'EUR', maxUses: 1 })).body;
            const token = tokenOf(url);
            const res = await Promise.all(Array.from({ length: 5 }, (_, k) => checkout(token, `simul-${k}-xxxx`)));
            expect(res.filter((r) => r.status === 201)).toHaveLength(1);
            expect(res.filter((r) => r.status === 409).every((r) => r.body.code === 'link_busy')).toBe(true);

            const pid = res.find((r) => r.status === 201).body.payment.paymentId;
            const [att] = await attemptOf(pid);
            fake.setStatus(att.provider_ref, 'succeeded');
            await intents.refreshIntent({ organizationId: orgA, intentId: pid });
            expect((await request(app).get(pub(token))).body.link.state).toBe('completed');
            expect((await checkout(token)).body.code).toBe('link_unavailable');

            const { url: u2, paymentLink } = (await newLink({ amountMinor: 1500, currency: 'EUR' })).body;
            expect((await request(app).post(api(`/payment-links/${paymentLink.id}/cancel`)).set('x-test-user', 'ope')).status).toBe(403);
            expect((await request(app).post(api(`/payment-links/${paymentLink.id}/cancel`)).set('x-test-user', 'ana')).body.paymentLink.state).toBe('cancelled');
            expect((await checkout(tokenOf(u2))).status).toBe(409);
            expect((await request(app).post(`/api/organizations/${orgB}/bezpay/payment-links/${paymentLink.id}/cancel`).set('x-test-user', 'bea')).status).toBe(404);

            const { url: u3 } = (await newLink({ amountMinor: 1500, currency: 'EUR', expiresInHours: 1 })).body;
            await db.query(`UPDATE bezpay_payment_links SET expires_at = NOW() - INTERVAL '1 minute' WHERE token_hash = $1`, [require('../../services/bezpay/paymentLinks').hashToken(tokenOf(u3))]);
            expect((await request(app).get(pub(tokenOf(u3)))).body.link.state).toBe('expired');
        });

        test('una sesión caducada sin pagar libera la plaza del enlace de un uso', async () => {
            const { url } = (await newLink({ amountMinor: 1500, currency: 'EUR', maxUses: 1 })).body;
            const token = tokenOf(url);
            expect((await checkout(token)).status).toBe(201);
            expect((await checkout(token)).body.code).toBe('link_busy');
            await db.query(`UPDATE bezpay_payment_intents SET expires_at = NOW() - INTERVAL '1 minute'`);
            expect((await checkout(token)).status).toBe(201);
        });

        test('tokens falsos o mal formados → 404; la página HTML sólo para tokens válidos', async () => {
            expect((await request(app).get(pub('bzl_' + 'A'.repeat(43)))).status).toBe(404);
            expect((await request(app).get(pub('../../x'))).status).toBe(404);
            expect((await request(app).post(pub('bzl_' + 'A'.repeat(43), '/checkout')).set('Idempotency-Key', 'abcdefgh1')).status).toBe(404);
            const { url } = (await newLink({ amountMinor: 1500, currency: 'EUR' })).body;
            const page = await request(app).get(`/c/${tokenOf(url)}`);
            expect(page.status).toBe(200);
            expect(page.headers['content-security-policy']).toMatch(/frame-ancestors 'none'/);
            expect(page.text).toContain('/api/bezpay/public/links/');
            expect((await request(app).get('/c/bzl_corto')).status).toBe(404);
        });

        test('sin cuenta de cobro activa no se crean enlaces', async () => {
            await db.query(`UPDATE bezpay_merchant_accounts SET charges_enabled = FALSE, status = 'restricted' WHERE organization_id = $1`, [orgA]);
            expect((await newLink({ amountMinor: 1500, currency: 'EUR' })).body.code).toBe('merchant_not_ready');
        });
    });
    describe('Fase 4: conciliación y liquidaciones', () => {
        const recon = () => require('../../services/bezpay/reconciliation');
        const api = (path) => `/api/organizations/${orgA}/bezpay${path}`;
        const paid = async (over) => {
            const pi = await create(over);
            const [att] = await attemptOf(pi.id);
            fake.setStatus(att.provider_ref, 'succeeded');
            await intents.refreshIntent({ organizationId: orgA, intentId: pi.id });
            return { pi, att };
        };
        const bal = async (org = orgA) => Object.fromEntries((await require('../../services/bezpay/ledger').balances(db.query, org)).accounts.map((a) => [a.code, a.balanceMinor]));
        const accountA = async () => (await db.query(`SELECT * FROM bezpay_merchant_accounts WHERE organization_id = $1`, [orgA])).rows[0];
        const items = async () => (await db.query('SELECT * FROM bezpay_reconciliation_items ORDER BY provider_ref')).rows;
        const runA = async (opts = {}) => recon().runAccount(await accountA(), { trigger: 'manual', ...opts });

        test('casa el cobro, apunta la comisión del PSP y es idempotente al repetir', async () => {
            const { pi, att } = await paid();
            fake.addBalanceTransaction({ providerRef: 'txn_1', sourceRef: 'ch_1', category: 'charge', providerPaymentRef: att.provider_payment_ref, amountMinor: 2599, feeMinor: 61, accountRef: 'acct_A' });
            const r1 = await runA();
            expect(r1).toMatchObject({ status: 'completed', itemsTotal: 1, itemsMatched: 1, itemsExceptions: 0 });
            const [it] = await items();
            expect(it).toMatchObject({ status: 'matched', payment_intent_id: pi.id, category: 'charge' });
            expect(await bal()).toMatchObject({ sales: -2599, psp_fees: 61, psp_receivable: 2599 - 61 });
            const r2 = await runA();
            expect(r2.status).toBe('completed');
            expect(await items()).toHaveLength(1);
            expect(await bal()).toMatchObject({ psp_fees: 61, psp_receivable: 2538 });
        });

        test('importe distinto, comisión BeZhas distinta y estado distinto quedan como excepción sin tocar el libro', async () => {
            const { att } = await paid();
            const open = await create();
            const [att2] = await attemptOf(open.id);
            fake.addBalanceTransaction({ providerRef: 'txn_a', category: 'charge', providerPaymentRef: att.provider_payment_ref, amountMinor: 2600, feeMinor: 10, accountRef: 'acct_A' });
            fake.addBalanceTransaction({ providerRef: 'txn_b', category: 'charge', providerPaymentRef: att2.provider_payment_ref, amountMinor: 2599, feeMinor: 10, accountRef: 'acct_A' });
            fake.addBalanceTransaction({ providerRef: 'txn_c', category: 'charge', providerPaymentRef: att.provider_payment_ref, amountMinor: 2599, applicationFeeMinor: 50, feeMinor: 10, accountRef: 'acct_A' });
            const run = await runA();
            expect(run).toMatchObject({ itemsTotal: 3, itemsExceptions: 3 });
            const byRef = Object.fromEntries((await items()).map((i) => [i.provider_ref, i]));
            expect(byRef.txn_a.exception_code).toBe('amount_mismatch');
            expect(byRef.txn_b.exception_code).toBe('state_mismatch');
            expect(byRef.txn_c.exception_code).toBe('application_fee_mismatch');
            expect((await bal()).psp_fees).toBeUndefined();
        });

        test('movimientos ajenos a BEZ-Pay quedan como external; nunca se casan con otra organización', async () => {
            const { att } = await paid();
            fake.addBalanceTransaction({ providerRef: 'txn_x', category: 'charge', providerPaymentRef: 'pi_de_fuera', amountMinor: 999, accountRef: 'acct_A' });
            // El PaymentIntent de A aparece en la cuenta de B: no es de B.
            fake.addBalanceTransaction({ providerRef: 'txn_y', category: 'charge', providerPaymentRef: att.provider_payment_ref, amountMinor: 2599, accountRef: 'acct_B' });
            await runA();
            const accB = (await db.query(`SELECT * FROM bezpay_merchant_accounts WHERE organization_id = $1`, [orgB])).rows[0];
            await recon().runAccount(accB, { trigger: 'manual' });
            const all = await items();
            expect(all.find((i) => i.provider_ref === 'txn_x')).toMatchObject({ status: 'external', payment_intent_id: null });
            expect(all.find((i) => i.provider_ref === 'txn_y')).toMatchObject({ status: 'external', organization_id: orgB, payment_intent_id: null });
        });

        test('liquidación pagada que cuadra: líneas, parte BEZ-Pay y asiento settled', async () => {
            const { att } = await paid();
            fake.addBalanceTransaction({ providerRef: 'txn_p1', category: 'charge', providerPaymentRef: att.provider_payment_ref, amountMinor: 2599, feeMinor: 61, payoutRef: 'po_1', accountRef: 'acct_A' });
            fake.addBalanceTransaction({ providerRef: 'txn_p2', category: 'charge', providerPaymentRef: 'pi_fuera', amountMinor: 1000, feeMinor: 0, payoutRef: 'po_1', accountRef: 'acct_A' });
            fake.addBalanceTransaction({ providerRef: 'txn_po', category: 'payout', amountMinor: -3538, payoutRef: 'po_1', occurredAt: new Date(Date.now() - 30 * 86400000), accountRef: 'acct_A' });
            fake.addPayout({ providerRef: 'po_1', amountMinor: 3538, status: 'paid', accountRef: 'acct_A' });
            const run = await runA();
            expect(run).toMatchObject({ status: 'completed', payoutsTotal: 1, itemsExceptions: 0 });
            const [batch] = (await db.query('SELECT * FROM bezpay_settlement_batches')).rows;
            expect(batch).toMatchObject({ status: 'paid', lines_count: 2 });
            expect(Number(batch.lines_net_minor)).toBe(3538);
            expect(Number(batch.bezpay_net_minor)).toBe(2538);
            expect(await bal()).toMatchObject({ settled: 2538, psp_receivable: 0, psp_fees: 61 });
            await runA();
            expect(await bal()).toMatchObject({ settled: 2538, psp_receivable: 0 });
            const res = await request(app).get(api(`/settlements/${batch.id}`)).set('x-test-user', 'fin');
            expect(res.status).toBe(200);
            expect(res.body.settlement.lines).toHaveLength(2);
        });

        test('liquidación descuadrada o fallida: excepción, alerta y sin asiento (o asiento revertido)', async () => {
            const { att } = await paid();
            fake.addBalanceTransaction({ providerRef: 'txn_q', category: 'charge', providerPaymentRef: att.provider_payment_ref, amountMinor: 2599, feeMinor: 61, payoutRef: 'po_2', accountRef: 'acct_A' });
            const po = fake.addPayout({ providerRef: 'po_2', amountMinor: 2600, status: 'paid', accountRef: 'acct_A' });
            await runA();
            expect((await items()).find((i) => i.provider_ref === 'po_2')).toMatchObject({ status: 'exception', exception_code: 'payout_total_mismatch' });
            expect((await bal()).settled).toBeUndefined();
            const alerts = (await request(app).get(api('/reconciliation/alerts')).set('x-test-user', 'ana')).body.data;
            expect(alerts.map((a) => a.code)).toEqual(expect.arrayContaining(['settlement_mismatch', 'reconciliation_exceptions']));

            // El PSP corrige el importe: se casa y se apunta. Luego el banco la devuelve: se revierte.
            po.amountMinor = 2538;
            await runA();
            expect((await items()).find((i) => i.provider_ref === 'po_2').status).toBe('matched');
            expect((await bal()).settled).toBe(2538);
            po.status = 'failed';
            po.failureCode = 'account_closed';
            await runA();
            expect((await items()).find((i) => i.provider_ref === 'po_2')).toMatchObject({ exception_code: 'payout_failed' });
            expect(await bal()).toMatchObject({ settled: 0, psp_receivable: 2538 });
        });

        test('un fallo del PSP deja la ejecución en failed y no bloquea la siguiente', async () => {
            fake.behaviour.list = 'timeout';
            const r = await runA();
            expect(r.status).toBe('failed');
            fake.behaviour.list = 'ok';
            expect((await runA()).status).toBe('completed');
            await db.query(`INSERT INTO bezpay_reconciliation_runs (organization_id, merchant_account_id, window_start, window_end)
                SELECT organization_id, id, NOW() - INTERVAL '1 day', NOW() FROM bezpay_merchant_accounts WHERE organization_id = $1`, [orgA]);
            await expect(runA()).rejects.toMatchObject({ code: 'reconciliation_running' });
        });

        test('ronda diaria: concilia cada cuenta una vez cada 20 h', async () => {
            const first = await recon().runDaily();
            expect(first.runs).toHaveLength(2);
            const second = await recon().runDaily();
            expect(second.runs).toHaveLength(0);
        });

        test('API: roles, conciliación a mano idempotente y resolución auditada con nota', async () => {
            const { att } = await paid();
            fake.addBalanceTransaction({ providerRef: 'txn_r', category: 'charge', providerPaymentRef: att.provider_payment_ref, amountMinor: 1, accountRef: 'acct_A' });
            expect((await request(app).get(api('/reconciliation/items')).set('x-test-user', 'ope')).status).toBe(403);
            expect((await request(app).post(api('/reconciliation/runs')).set('x-test-user', 'dev').set('Idempotency-Key', 'rec-dev-0001').send({})).status).toBe(403);
            const r1 = await request(app).post(api('/reconciliation/runs')).set('x-test-user', 'fin').set('Idempotency-Key', 'rec-fin-0001').send({ windowDays: 3 });
            expect(r1.status).toBe(201);
            expect(r1.body.run).toMatchObject({ status: 'completed', trigger: 'manual', itemsExceptions: 1 });
            const r2 = await request(app).post(api('/reconciliation/runs')).set('x-test-user', 'fin').set('Idempotency-Key', 'rec-fin-0001').send({ windowDays: 3 });
            expect(r2.headers['idempotent-replayed']).toBe('true');
            expect((await db.query('SELECT COUNT(*)::int AS n FROM bezpay_reconciliation_runs')).rows[0].n).toBe(1);
            expect((await request(app).post(api('/reconciliation/runs')).set('x-test-user', 'fin').set('Idempotency-Key', 'rec-fin-0002').send({ windowDays: 90 })).body.code).toBe('invalid_window');

            const list = await request(app).get(api('/reconciliation/items?filter=open')).set('x-test-user', 'ana');
            expect(list.body.data).toHaveLength(1);
            const itemId = list.body.data[0].id;
            expect((await request(app).post(api(`/reconciliation/items/${itemId}/resolve`)).set('x-test-user', 'fin').send({ note: '' })).body.code).toBe('note_required');
            const ok = await request(app).post(api(`/reconciliation/items/${itemId}/resolve`)).set('x-test-user', 'fin').send({ note: 'Ajuste del PSP verificado' });
            expect(ok.body.item).toMatchObject({ resolvedBy: 'fin', resolutionNote: 'Ajuste del PSP verificado' });
            expect((await request(app).post(api(`/reconciliation/items/${itemId}/resolve`)).set('x-test-user', 'fin').send({ note: 'otra vez' })).status).toBe(409);
            // Otra organización no lo ve.
            expect((await request(app).post(`/api/organizations/${orgB}/bezpay/reconciliation/items/${itemId}/resolve`).set('x-test-user', 'bea').send({ note: 'intruso' })).status).toBe(404);
            const audit = (await db.query(`SELECT event_type FROM security_audit_log WHERE event_type LIKE 'bezpay.reconciliation.%' ORDER BY seq`)).rows.map((r) => r.event_type);
            expect(audit).toEqual(['bezpay.reconciliation.manual_run', 'bezpay.reconciliation.resolved']);
            expect((await request(app).get(api('/reconciliation/items?filter=open')).set('x-test-user', 'ana')).body.data).toHaveLength(0);
        });

        test('alertas: pagos sin confirmar, webhooks muertos y firmas rechazadas', async () => {
            const pi = await create();
            await db.query(`UPDATE bezpay_payment_intents SET status = 'unknown', updated_at = NOW() - INTERVAL '2 hours' WHERE id = $1`, [pi.id]);
            await db.query(`INSERT INTO bezpay_provider_events (provider, provider_event_id, event_type, account_ref, status) VALUES ('stripe_connect', 'evt_dead', 'x', 'acct_A', 'dead')`);
            const a = (await recon().alerts(orgA)).data.map((x) => x.code);
            expect(a).toEqual(expect.arrayContaining(['payments_unknown', 'webhooks_unprocessed', 'reconciliation_stale']));
            expect((await recon().alerts(orgB)).data.map((x) => x.code)).not.toContain('payments_unknown');

            const bad = await request(app).post('/api/webhooks/bezpay/stripe-connect').set('content-type', 'application/json')
                .set('x-fake-signature', 'mala').send('{"id":"evt"}');
            expect(bad.status).toBe(400);
            await new Promise((r) => setTimeout(r, 50));
            expect((await db.query('SELECT provider, reason FROM bezpay_webhook_rejections')).rows).toEqual([{ provider: 'stripe_connect', reason: 'invalid_signature' }]);
            process.env.BEZPAY_ALERT_REJECTIONS_PER_HOUR = '1';
            try {
                expect((await recon().opsAlerts()).map((x) => x.code)).toEqual(expect.arrayContaining(['webhook_signature_failures', 'webhooks_dead', 'payments_unknown']));
            } finally {
                delete process.env.BEZPAY_ALERT_REJECTIONS_PER_HOUR;
            }
        });
    });
    describe('Fase 5: BEZ-Pay por MCP', () => {
        const ENT_A = '11111111-1111-4111-8111-111111111111';
        const appA = { id: '22222222-2222-4222-8222-222222222222', enterpriseId: ENT_A, scopes: ['bezpay.read', 'bezpay.prepare'] };
        const tool = (name) => require('../../config/mcp-tools').getTool(name);
        const run = (name, args, app = appA) => tool(name).handler({ args, app });
        const api = (path) => `/api/organizations/${orgA}/bezpay${path}`;
        const pub = (token, rest = '') => `/api/bezpay/public/links/${token}${rest}`;
        const paid = async () => {
            const pi = await create();
            const [att] = await attemptOf(pi.id);
            fake.setStatus(att.provider_ref, 'succeeded');
            await intents.refreshIntent({ organizationId: orgA, intentId: pi.id });
            return pi;
        };

        beforeEach(async () => {
            await db.query('UPDATE organizations SET legacy_enterprise_id = $1 WHERE id = $2', [ENT_A, orgA]);
        });

        test('la organización sale de la api-key: sin empresa, o con dos organizaciones, no se opera', async () => {
            await expect(run('bezpay_list_transactions', {}, { id: appA.id, enterpriseId: null })).rejects.toMatchObject({ code: 'organization_not_linked' });
            await expect(run('bezpay_list_transactions', {}, { id: appA.id, enterpriseId: '33333333-3333-4333-8333-333333333333' })).rejects.toMatchObject({ code: 'organization_not_linked' });
            await db.query('UPDATE organizations SET legacy_enterprise_id = $1 WHERE id = $2', [ENT_A, orgB]);
            await expect(run('bezpay_list_transactions', {})).rejects.toMatchObject({ code: 'organization_not_linked', status: 403 });
        });

        test('lecturas: sólo pagos de su organización, sin URLs de checkout', async () => {
            const pi = await paid();
            const otro = await intents.createIntent({ organizationId: orgB, userId: 'bea', input: input() });
            const list = await run('bezpay_list_transactions', { limite: 10 });
            expect(list.pagos.map((p) => p.id)).toEqual([pi.id]);
            expect(JSON.stringify(list)).not.toMatch(/fake_cs_|https:\/\/fake/);
            expect((await run('bezpay_get_payment_status', { id: pi.id })).pago).toMatchObject({ estado: 'succeeded', importeMinor: 2599 });
            await expect(run('bezpay_get_payment_status', { id: otro.id })).rejects.toMatchObject({ code: 'not_found' });
            const rec = await run('bezpay_get_reconciliation_status', {});
            expect(rec).toMatchObject({ alertas: expect.any(Array), ultimasEjecuciones: [], excepcionesAbiertas: [] });
            expect((await run('bezpay_list_settlements', {})).liquidaciones).toEqual([]);
        });

        test('el enlace que prepara un agente nace en borrador y sólo cobra cuando una persona lo activa', async () => {
            const out = await run('bezpay_draft_payment_link', { importe_minor: 4500, moneda: 'EUR', descripcion: 'Reserva' });
            expect(out.enlace.estado).toBe('draft');
            expect(out.siguientePaso).toMatch(/BORRADOR/);
            const token = out.url.split('/c/')[1];
            expect((await request(app).get(pub(token))).body.link.state).toBe('draft');
            expect((await request(app).post(pub(token, '/checkout')).set('Idempotency-Key', 'draft-chk-01')).body.code).toBe('link_unavailable');
            const row = (await db.query('SELECT * FROM bezpay_payment_links WHERE id = $1', [out.enlace.id])).rows[0];
            expect(row).toMatchObject({ created_by: `mcp:${appA.id}`, created_via: 'mcp', status: 'draft' });
            // La base no deja activar un borrador del agente sin decir quién lo activa.
            await expect(db.query(`UPDATE bezpay_payment_links SET status = 'active' WHERE id = $1`, [out.enlace.id])).rejects.toThrow(/draft_activation/);

            expect((await request(app).post(api(`/payment-links/${out.enlace.id}/activate`)).set('x-test-user', 'dev')).status).toBe(403);
            const ok = await request(app).post(api(`/payment-links/${out.enlace.id}/activate`)).set('x-test-user', 'ope');
            expect(ok.body.paymentLink).toMatchObject({ state: 'active', activatedBy: 'ope', createdVia: 'mcp' });
            expect((await request(app).post(api(`/payment-links/${out.enlace.id}/activate`)).set('x-test-user', 'ope')).body.code).toBe('not_draft');
            expect((await request(app).post(pub(token, '/checkout')).set('Idempotency-Key', 'draft-chk-02')).status).toBe(201);
        });

        test('la devolución que pide un agente espera SIEMPRE a una persona, es idempotente y queda auditada', async () => {
            process.env.BEZPAY_REFUND_APPROVAL_THRESHOLD_MINOR = '1000000';
            try {
                const pi = await paid();
                const args = { pago: pi.id, importe_minor: 100, motivo: 'Cliente devuelve el artículo', clave_idempotencia: 'agente-dev-0001' };
                const r1 = await run('bezpay_prepare_refund', args);
                expect(r1.devolucion).toMatchObject({ estado: 'pending_approval', importeMinor: 100, idempotente: false });
                expect(fake.calls.refundPayment).toBe(0);
                const r2 = await run('bezpay_prepare_refund', args);
                expect(r2.devolucion).toMatchObject({ id: r1.devolucion.id, idempotente: true });
                await expect(run('bezpay_prepare_refund', { ...args, importe_minor: 200 })).rejects.toMatchObject({ code: 'idempotency_key_reused' });
                expect((await db.query('SELECT COUNT(*)::int AS n FROM bezpay_refunds')).rows[0].n).toBe(1);

                const ap = await request(app).post(api(`/refunds/${r1.devolucion.id}/approve`)).set('x-test-user', 'fin').send({});
                expect(ap.status).toBe(200);
                expect(fake.calls.refundPayment).toBe(1);
                const audit = (await db.query(`SELECT actor, payload FROM security_audit_log WHERE event_type = 'bezpay.refund.requested'`)).rows[0];
                expect(audit.actor).toBe(`mcp:${appA.id}`);
                expect(audit.payload.forceApproval).toBe(true);

                const otro = await intents.createIntent({ organizationId: orgB, userId: 'bea', input: input() });
                await expect(run('bezpay_prepare_refund', { ...args, pago: otro.id, clave_idempotencia: 'agente-dev-0002' })).rejects.toMatchObject({ code: 'not_found' });
            } finally {
                delete process.env.BEZPAY_REFUND_APPROVAL_THRESHOLD_MINOR;
            }
        });

        test('catálogo: scopes propios, sólo se listan con ellos y ninguna herramienta ejecuta', () => {
            const { toolsParaScopes } = require('../../config/mcp-tools');
            const names = (scopes) => toolsParaScopes(scopes, 'business').map((t) => t.name).filter((n) => n.startsWith('bezpay_'));
            expect(names(['wallet'])).toEqual([]);
            expect(names(['bezpay.read'])).toEqual(['bezpay_get_payment_status', 'bezpay_list_transactions', 'bezpay_get_reconciliation_status', 'bezpay_list_settlements']);
            expect(names(['bezpay.read', 'bezpay.prepare'])).toHaveLength(6);
            expect(names(['bezpay.read', 'bezpay.prepare']).some((n) => /execute|approve/.test(n))).toBe(false);
        });
    });

    describe('Fase 6: proveedor demo y cuenta demo de desarrollo', () => {
        let demoApp; let orgC;
        const prev = {};
        beforeAll(() => {
            for (const k of ['BEZPAY_DEMO_ENABLED', 'K_SERVICE', 'BEZPAY_ALLOW_LIVE', 'BEZPAY_PUBLIC_URL']) prev[k] = process.env[k];
            process.env.BEZPAY_DEMO_ENABLED = 'true';
            delete process.env.K_SERVICE;
            delete process.env.BEZPAY_ALLOW_LIVE;
            process.env.BEZPAY_PUBLIC_URL = 'http://localhost:3017';
            const express = require('express');
            demoApp = express();
            demoApp.use('/api/bezpay/demo', require('../../routes/bezpay-demo'));
        });
        afterAll(() => {
            for (const [k, v] of Object.entries(prev)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
        });
        beforeEach(async () => {
            orgC = (await db.query(`INSERT INTO organizations (name) VALUES ('Demo Dev') RETURNING id`)).rows[0].id;
            await db.query(`INSERT INTO organization_members (organization_id, user_id, role) VALUES ($1, 'dev-demo', 'owner'), ($1, 'dev-fin', 'financial')`, [orgC]);
            const ma = require('../../services/bezpay/merchantAccounts');
            await ma.startOnboarding({ organizationId: orgC, provider: 'demo' });
            await ma.syncMerchantAccount(orgC);
        });

        const demo = () => adapters.getAdapter('demo');
        const createC = (over = {}) => intents.createIntent({ organizationId: orgC, userId: 'dev-demo',
            input: { amountMinor: 10000, currency: 'EUR', returnUrl: 'http://localhost:3017/c/vuelta', orderRef: 'D-1', ...over } });
        const checkout = (ref, outcome) => request(demoApp).post(`/api/bezpay/demo/checkout/${ref}`).type('form').send({ outcome });

        test('alta: la cuenta demo queda activa y getMerchantAccount la encuentra sin decir el proveedor', async () => {
            const ma = require('../../services/bezpay/merchantAccounts');
            const row = await ma.getMerchantAccount(orgC);
            expect(row).toMatchObject({ provider: 'demo', status: 'active', charges_enabled: true, livemode: false });
            // Un segundo alta reutiliza la misma cuenta, no crea una de Stripe.
            const again = await ma.startOnboarding({ organizationId: orgC });
            expect(again.account.provider).toBe('demo');
            expect((await db.query('SELECT COUNT(*)::int AS n FROM bezpay_merchant_accounts WHERE organization_id = $1', [orgC])).rows[0].n).toBe(1);
        });

        test('checkout demo: pagar → cobrado una vez, con comisión simulada y movimiento de saldo', async () => {
            const pi = await createC();
            expect(pi.checkoutUrl).toMatch(/\/api\/bezpay\/demo\/checkout\/demo_cs_[a-f0-9]{24}$/);
            const ref = pi.checkoutUrl.split('/').pop();
            const page = await request(demoApp).get(`/api/bezpay/demo/checkout/${ref}`);
            expect(page.status).toBe(200);
            expect(page.text).toContain('ENTORNO DE DEMOSTRACIÓN');
            expect(page.headers['content-security-policy']).toContain("frame-ancestors 'none'");

            const r = await checkout(ref, 'pay');
            expect(r.status).toBe(200);
            expect(r.text).toContain('Pago simulado completado');
            expect((await intents.getIntent({ organizationId: orgC, intentId: pi.id })).status).toBe('succeeded');
            // Repetir el POST no cobra otra vez.
            await checkout(ref, 'pay');
            const txns = (await demo().listBalanceTransactions({ accountRef: (await db.query("SELECT provider_account_ref r FROM bezpay_merchant_accounts WHERE organization_id = $1", [orgC])).rows[0].r })).data;
            expect(txns).toHaveLength(1);
            const { pspFee } = require('../../services/bezpay/adapters/demo');
            expect(txns[0]).toMatchObject({ category: 'charge', amountMinor: 10000, feeMinor: pspFee(10000), netMinor: 10000 - pspFee(10000) });
        });

        test('checkout demo: rechazar → fallido; sesión desconocida → 404', async () => {
            const pi = await createC();
            const ref = pi.checkoutUrl.split('/').pop();
            await checkout(ref, 'decline');
            expect((await intents.getIntent({ organizationId: orgC, intentId: pi.id })).status).toBe('failed');
            const nf = await request(demoApp).get(`/api/bezpay/demo/checkout/demo_cs_${'0'.repeat(24)}`);
            expect(nf.status).toBe(404);
        });

        test('createPayment es idempotente por clave, como Stripe', async () => {
            const input = { idempotencyKey: 'k-1', accountRef: 'demo_acct_x', amountMinor: 500, currency: 'EUR', applicationFeeMinor: 0 };
            const a = await demo().createPayment(input);
            const b = await demo().createPayment(input);
            expect(b.providerRef).toBe(a.providerRef);
        });

        test('devolución, liquidación y conciliación cuadran de punta a punta', async () => {
            const refunds = require('../../services/bezpay/refunds');
            const reconciliation = require('../../services/bezpay/reconciliation');
            const pi = await createC();
            await checkout(pi.checkoutUrl.split('/').pop(), 'pay');
            const rf = await refunds.requestRefund({ organizationId: orgC, userId: 'dev-fin', intentId: pi.id, input: { amountMinor: 2500, reason: 'parcial' } });
            expect((await db.query('SELECT status FROM bezpay_refunds WHERE id = $1', [rf.id])).rows[0].status).toBe('succeeded');
            expect((await intents.getIntent({ organizationId: orgC, intentId: pi.id })).status).toBe('partially_refunded');

            const acct = (await db.query('SELECT provider_account_ref r FROM bezpay_merchant_accounts WHERE organization_id = $1', [orgC])).rows[0].r;
            const po = await demo().createPayout(acct);
            const { pspFee } = require('../../services/bezpay/adapters/demo');
            expect(po.amountMinor).toBe(10000 - pspFee(10000) - 2500);

            const run = await reconciliation.runManual({ organizationId: orgC, userId: 'dev-fin', windowDays: 2 });
            expect(run).toMatchObject({ status: 'completed', itemsExceptions: 0 });
            const s = (await reconciliation.listSettlements({ organizationId: orgC })).data[0];
            expect(s).toMatchObject({ amountMinor: po.amountMinor, linesNetMinor: po.amountMinor, bezpayNetMinor: po.amountMinor });
        });

        test('sin BEZPAY_DEMO_ENABLED (o en Cloud Run) el proveedor demo no existe y la ronda diaria lo salta', async () => {
            const reconciliation = require('../../services/bezpay/reconciliation');
            process.env.K_SERVICE = 'bezhas-api';
            try {
                expect(adapters.isAvailable('demo')).toBe(false);
                expect(() => adapters.getAdapter('demo')).toThrow(/no disponible/);
                reconciliation._resetScheduleForTests();
                const out = await reconciliation.runDaily();
                expect(out.runs.every((r) => r.organizationId !== orgC)).toBe(true);
                expect((await db.query('SELECT COUNT(*)::int AS n FROM bezpay_reconciliation_runs WHERE organization_id = $1', [orgC])).rows[0].n).toBe(0);
            } finally {
                delete process.env.K_SERVICE;
            }
        });
    });

    describe('Fase 7: eventos y webhooks salientes', () => {
        const crypto = require('crypto');
        const ENT_A = '44444444-4444-4444-8444-444444444444';
        const ENT_B = '55555555-5555-4555-8555-555555555555';
        let events; let paymentWebhooks; let appIdA; let appIdB;
        const api = (p) => `/api/organizations/${orgA}/bezpay${p}`;
        const outbox = async () => (await db.query('SELECT * FROM bezpay_event_outbox ORDER BY id')).rows;
        const paid = async (over) => {
            const pi = await create(over);
            const [att] = await attemptOf(pi.id);
            fake.setStatus(att.provider_ref, 'succeeded');
            await intents.refreshIntent({ organizationId: orgA, intentId: pi.id });
            return pi;
        };
        const hook = async (appId, url, evs) => (await db.query(
            'INSERT INTO payment_webhooks (app_id, url, secret, events) VALUES ($1, $2, $3, $4::jsonb) RETURNING *',
            [appId, url, `whsec_${url.length}`, JSON.stringify(evs)])).rows[0];

        beforeAll(() => {
            events = require('../../services/bezpay/events');
            paymentWebhooks = require('../../services/paymentWebhooks');
        });
        beforeEach(async () => {
            await db.query('UPDATE organizations SET legacy_enterprise_id = $1 WHERE id = $2', [ENT_A, orgA]);
            await db.query('UPDATE organizations SET legacy_enterprise_id = $1 WHERE id = $2', [ENT_B, orgB]);
            appIdA = (await db.query("INSERT INTO app_registry (app_name, enterprise_id) VALUES ('tienda-a', $1) RETURNING id", [ENT_A])).rows[0].id;
            appIdB = (await db.query("INSERT INTO app_registry (app_name, enterprise_id) VALUES ('tienda-b', $1) RETURNING id", [ENT_B])).rows[0].id;
        });

        test('un pago cobrado deja UN evento aunque el estado se relea varias veces', async () => {
            const pi = await paid();
            await intents.refreshIntent({ organizationId: orgA, intentId: pi.id });
            await intents.sweepOpenIntents();
            const rows = (await outbox()).filter((e) => e.event_name === 'bezpay.payment.succeeded');
            expect(rows).toHaveLength(1);
            expect(rows[0]).toMatchObject({ organization_id: orgA, event_key: `payment:${pi.id}:succeeded`, dispatched_at: null });
            expect(rows[0].data.payment).toMatchObject({ id: pi.id, status: 'succeeded', amountMinor: 2599, currency: 'EUR', orderRef: 'ORD-1' });
            expect(JSON.stringify(rows[0].data)).not.toMatch(/checkout|fake_cs_|https?:/);
        });

        test('reparto: sólo a webhooks activos de la organización suscritos al evento; firma verificable', async () => {
            const all = await hook(appIdA, 'https://tienda-a.test/bz', ['bezpay.*']);
            await hook(appIdA, 'https://tienda-a.test/otros', ['payment.settled']);
            const off = await hook(appIdA, 'https://tienda-a.test/off', ['*']);
            await db.query('UPDATE payment_webhooks SET is_active = FALSE WHERE id = $1', [off.id]);
            await hook(appIdB, 'https://tienda-b.test/bz', ['bezpay.*']);
            const pi = await paid();

            const out = await events.dispatchPending();
            expect(out).toEqual({ dispatched: 1, deliveries: 1 });
            expect(await events.dispatchPending()).toEqual({ dispatched: 0, deliveries: 0 });
            const dels = (await db.query('SELECT * FROM payment_webhook_deliveries')).rows;
            expect(dels).toHaveLength(1);
            expect(dels[0]).toMatchObject({ webhook_id: all.id, event_name: 'bezpay.payment.succeeded' });

            const sent = [];
            const fetchImpl = async (url, opts) => { sent.push({ url, ...opts }); return { ok: true, status: 200 }; };
            expect(await paymentWebhooks.processQueue(fetchImpl)).toMatchObject({ delivered: 1 });
            expect(sent[0].url).toBe('https://tienda-a.test/bz');
            const body = JSON.parse(sent[0].body);
            expect(body).toMatchObject({ event: 'bezpay.payment.succeeded', data: { organizationId: orgA, livemode: false, payment: { id: pi.id } } });
            expect(body.data.eventId).toMatch(/^bzev_\d+$/);
            const expected = `sha256=${crypto.createHmac('sha256', all.secret).update(sent[0].body).digest('hex')}`;
            expect(sent[0].headers['X-BeZhas-Signature']).toBe(expected);
        });

        test('devoluciones: pendiente de aprobación, rechazada, hecha; cada parcial es un evento propio', async () => {
            const refunds = require('../../services/bezpay/refunds');
            process.env.BEZPAY_REFUND_APPROVAL_THRESHOLD_MINOR = '1000';
            try {
                const pi = await paid();
                const big = await refunds.requestRefund({ organizationId: orgA, userId: 'fin', intentId: pi.id, input: { amountMinor: 1500 } });
                await refunds.rejectRefund({ organizationId: orgA, userId: 'ana', refundId: big.id, note: 'no' });
                await refunds.requestRefund({ organizationId: orgA, userId: 'fin', intentId: pi.id, input: { amountMinor: 100 } });
                await refunds.requestRefund({ organizationId: orgA, userId: 'fin', intentId: pi.id, input: { amountMinor: 200 } });
                const pending = (await db.query("SELECT id, provider_ref FROM bezpay_refunds WHERE status <> 'rejected'")).rows;
                for (const r of pending) fake.setRefundStatus(r.provider_ref, 'succeeded');
                await db.query(`UPDATE bezpay_refunds SET updated_at = NOW() - INTERVAL '5 minutes'`);
                await refunds.sweepRefunds();
                const names = (await outbox()).map((e) => e.event_name);
                expect(names.filter((n) => n === 'bezpay.refund.pending_approval')).toHaveLength(1);
                expect(names.filter((n) => n === 'bezpay.refund.rejected')).toHaveLength(1);
                expect(names.filter((n) => n === 'bezpay.refund.succeeded')).toHaveLength(2);
                const refunded = (await outbox()).filter((e) => e.event_name === 'bezpay.payment.refunded');
                expect(refunded.map((e) => e.data.payment.amountRefundedMinor).sort((a, b) => a - b)).toEqual([100, 300]);
            } finally {
                delete process.env.BEZPAY_REFUND_APPROVAL_THRESHOLD_MINOR;
            }
        });

        test('conciliación: excepción nueva y liquidación pagada son eventos, una sola vez', async () => {
            const reconciliation = require('../../services/bezpay/reconciliation');
            const pi = await paid();
            const [att] = await attemptOf(pi.id);
            fake.addBalanceTransaction({ accountRef: 'acct_A', providerPaymentRef: att.provider_payment_ref, amountMinor: 9999, feeMinor: 10, payoutRef: 'po_1' });
            fake.addPayout({ providerRef: 'po_1', accountRef: 'acct_A', amountMinor: 9989 });
            await reconciliation.runManual({ organizationId: orgA, userId: 'fin', windowDays: 2 });
            await reconciliation.runManual({ organizationId: orgA, userId: 'fin', windowDays: 2 });
            const names = (await outbox()).map((e) => e.event_name);
            expect(names.filter((n) => n === 'bezpay.reconciliation.exception')).toHaveLength(1);
            expect(names.filter((n) => n === 'bezpay.settlement.paid')).toHaveLength(1);
            const ex = (await outbox()).find((e) => e.event_name === 'bezpay.reconciliation.exception');
            expect(ex.data.item).toMatchObject({ exceptionCode: 'amount_mismatch', paymentId: pi.id });
        });

        test('panel: alta con secreto una sola vez, validación, roles, prueba, eventos y reenvío', async () => {
            // Roles: el operador no gestiona webhooks; la desarrolladora sí.
            const denied = await request(app).post(api('/webhooks')).set('x-test-user', 'ope').send({ url: 'https://tienda-a.test/h' });
            expect(denied.status).toBe(403);
            for (const bad of [{ url: 'http://tienda-a.test/h' }, { url: 'https://localhost/h' }, { url: 'https://tienda-a.test/h', events: ['payment.settled'] }]) {
                const r = await request(app).post(api('/webhooks')).set('x-test-user', 'dev').send(bad);
                expect(r.status).toBe(422);
            }
            const created = await request(app).post(api('/webhooks')).set('x-test-user', 'dev').send({ url: 'https://tienda-a.test/h' });
            expect(created.status).toBe(201);
            expect(created.body.secret).toMatch(/^whsec_/);
            expect(created.body.endpoint).toMatchObject({ appId: appIdA, events: ['bezpay.*'], active: true });
            expect(created.headers['cache-control']).toBe('no-store');
            const list = await request(app).get(api('/webhooks')).set('x-test-user', 'fin');
            expect(list.body.data).toHaveLength(1);
            expect(JSON.stringify(list.body)).not.toContain(created.body.secret);

            // Un webhook de otra organización no se ve ni se toca.
            const foreign = await hook(appIdB, 'https://tienda-b.test/x', ['bezpay.*']);
            expect((await request(app).post(api(`/webhooks/${foreign.id}/disable`)).set('x-test-user', 'dev')).status).toBe(404);

            const t = await request(app).post(api(`/webhooks/${created.body.endpoint.id}/test`)).set('x-test-user', 'dev');
            expect(t.status).toBe(202);
            const dels = (await db.query('SELECT * FROM payment_webhook_deliveries')).rows;
            expect(dels).toHaveLength(1);
            expect(dels[0]).toMatchObject({ event_name: 'bezpay.test', webhook_id: created.body.endpoint.id });

            // El envío falla hasta agotar intentos → dead → se reenvía desde el panel.
            await db.query("UPDATE payment_webhook_deliveries SET status = 'dead', attempts = 8");
            const evs = await request(app).get(api('/events')).set('x-test-user', 'fin');
            expect(evs.body.data[0]).toMatchObject({ name: 'bezpay.test', deliveries: { total: 1, dead: 1 } });
            const re = await request(app).post(api(`/events/${evs.body.data[0].id}/redeliver`)).set('x-test-user', 'dev');
            expect(re.body).toMatchObject({ requeued: 1 });
            expect((await db.query('SELECT status, attempts FROM payment_webhook_deliveries')).rows[0]).toEqual({ status: 'pending', attempts: 0 });
            expect((await request(app).post(`/api/organizations/${orgB}/bezpay/events/${evs.body.data[0].id}/redeliver`).set('x-test-user', 'bea')).status).toBe(404);

            const off = await request(app).post(api(`/webhooks/${created.body.endpoint.id}/disable`)).set('x-test-user', 'dev');
            expect(off.body.endpoint.active).toBe(false);
            const audit = (await db.query("SELECT event_type FROM security_audit_log WHERE event_type LIKE 'bezpay.webhook.%' ORDER BY seq")).rows;
            expect(audit.map((a) => a.event_type)).toEqual(['bezpay.webhook.created', 'bezpay.webhook.disabled']);
        });
    });
});
