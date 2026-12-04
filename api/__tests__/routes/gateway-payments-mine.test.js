// El saldo prepago tiene sus propios tests (apiCredits.test.js).
jest.mock('../../services/apiCredits', () => ({
    puedeGastar: jest.fn(async () => ({ prepaid: false, ok: true, balanceCredits: 0 })),
    cobrar: jest.fn(async () => ({ prepaid: false })),
    reservar: jest.fn(), liquidar: jest.fn(), liberar: jest.fn(),
}));

/**
 * Área de cliente de Pay: «mis pedidos», detalle de un pedido de la propia Safe y KYC antes de pagar.
 * Las compras con sesión van a la Safe de la persona, que no está en el JWT: se resuelve en la base.
 */
const request = require('supertest');
const express = require('express');
const { mockQuery, makeToken } = require('../helpers');

const gatewayRoutes = require('../../routes/gateway');

const app = express();
app.use(express.json());
app.use('/api/gateway/v1', gatewayRoutes);

const EOA = '0x' + 'f'.repeat(40); // la del JWT
const SAFE = '0x' + 'A'.repeat(40); // la de las compras con sesión
const AJENA = '0x' + '1'.repeat(40);
const TOKEN = '0123456789abcdef0123456789abcdef';

const orden = (over = {}) => ({
    id: 42, wallet_address: SAFE, amount_usd: '102.50', amount_bez: null, platform_fee_usd: '2.50',
    payment_method: 'card', type: 'buy', status: 'pending', note: null, tx_hash: null, app_id: null,
    expires_at: '2026-12-05T00:00:00Z', created_at: '2026-12-04T00:00:00Z', updated_at: '2026-12-04T00:00:00Z',
    checkout_token: TOKEN, ...over,
});

/** Responde según el SQL, no según el orden: las rutas hacen consultas de autenticación antes. */
function db({ orders = [], user = { wallet_address: EOA, primary_wallet_address: EOA, primary_smart_wallet_address: SAFE }, smart = [], kyc = null, volume = '0' } = {}) {
    const seen = [];
    mockQuery.mockImplementation(async (sql, params) => {
        const s = String(sql);
        seen.push({ sql: s, params });
        if (/FROM users u WHERE u\.id/.test(s)) return { rows: user ? [{ ...user, smart: smart[0] || null }] : [] };
        if (/FROM users WHERE id/.test(s)) return { rows: user ? [user] : [] };
        if (/FROM smart_wallets WHERE user_id/.test(s)) return { rows: smart.map((w) => ({ wallet_address: w })) };
        if (/FROM kyc_status/.test(s)) return { rows: kyc ? [kyc] : [] };
        if (/SUM\(amount_usd\)/.test(s)) return { rows: [{ total: volume }] };
        if (/FROM payment_transactions WHERE id = \$1/.test(s)) return { rows: orders.filter((o) => o.id === params[0]) };
        if (/FROM payment_transactions WHERE LOWER\(wallet_address\) = ANY/.test(s)) {
            let out = orders.filter((o) => params[0].includes(o.wallet_address.toLowerCase()));
            if (/status = \$3/.test(s)) out = out.filter((o) => o.status === params[2]);
            return { rows: out.sort((a, b) => b.id - a.id).slice(0, params[1]) };
        }
        return { rows: [], rowCount: 0 };
    });
    return seen;
}

const jwt = (over = {}) => `Bearer ${makeToken({ address: EOA, userId: 5, ...over })}`;

describe('GET /payments/mine', () => {
    beforeEach(() => mockQuery.mockReset());

    it('lista los pedidos de la Safe de la persona, con la página de pago sólo si está pendiente', async () => {
        db({
            orders: [
                orden(),
                orden({ id: 41, status: 'completed', tx_hash: '0x' + 'b'.repeat(64), amount_bez: '13666.6' }),
                orden({ id: 40, wallet_address: AJENA }),
            ],
        });
        const res = await request(app).get('/api/gateway/v1/payments/mine').set('Authorization', jwt());
        expect(res.status).toBe(200);
        expect(res.headers['cache-control']).toBe('no-store');
        expect(res.body.orders.map((o) => o.paymentId)).toEqual([42, 41]);
        expect(res.body.orders[0].checkoutPath).toBe(`/c/${TOKEN}`);
        expect(res.body.orders[1].checkoutPath).toBeUndefined();
        expect(res.body.orders[1].txHash).toMatch(/^0x/);
        expect(res.body.nextBefore).toBeNull();
    });

    it('filtra por estado y valida el filtro', async () => {
        db({ orders: [orden(), orden({ id: 41, status: 'completed' })] });
        const ok = await request(app).get('/api/gateway/v1/payments/mine?status=completed').set('Authorization', jwt());
        expect(ok.body.orders.map((o) => o.paymentId)).toEqual([41]);
        const bad = await request(app).get('/api/gateway/v1/payments/mine?status=hack').set('Authorization', jwt());
        expect(bad.status).toBe(400);
    });

    it('pagina con nextBefore', async () => {
        db({ orders: [orden({ id: 3 }), orden({ id: 2 }), orden({ id: 1 })] });
        const res = await request(app).get('/api/gateway/v1/payments/mine?limit=2').set('Authorization', jwt());
        expect(res.body.orders.map((o) => o.paymentId)).toEqual([3, 2]);
        expect(res.body.nextBefore).toBe(2);
    });

    it('sin wallets no hay pedidos (ni consulta a payment_transactions)', async () => {
        const seen = db({ user: null, orders: [orden()] });
        const res = await request(app).get('/api/gateway/v1/payments/mine').set('Authorization', jwt());
        expect(res.status).toBe(200);
        expect(res.body.orders).toEqual([]);
        expect(seen.some(({ sql }) => /ANY\(\$1\)/.test(sql))).toBe(false);
    });

    it('sin sesión de persona, 401', async () => {
        db();
        const res = await request(app).get('/api/gateway/v1/payments/mine');
        expect(res.status).toBe(401);
    });
});

describe('GET /payments/:id con sesión', () => {
    beforeEach(() => mockQuery.mockReset());

    it('la persona ve el pedido de su Safe aunque el JWT lleve otra dirección', async () => {
        db({ orders: [orden()] });
        const res = await request(app).get('/api/gateway/v1/payments/42').set('Authorization', jwt());
        expect(res.status).toBe(200);
        expect(res.body.payment.walletAddress).toBe(SAFE);
        expect(res.body.payment.checkoutPath).toBe(`/c/${TOKEN}`);
    });

    it('un pedido de otra wallet sigue siendo 404', async () => {
        db({ orders: [orden({ wallet_address: AJENA })] });
        const res = await request(app).get('/api/gateway/v1/payments/42').set('Authorization', jwt());
        expect(res.status).toBe(404);
    });
});

describe('GET /kyc/status/me', () => {
    beforeEach(() => mockQuery.mockReset());

    it('nivel y límite de la wallet de compra (la Safe), con lo ya usado', async () => {
        db({ volume: '100' });
        const res = await request(app).get('/api/gateway/v1/kyc/status/me').set('Authorization', jwt());
        expect(res.status).toBe(200);
        expect(res.body).toMatchObject({ walletAddress: SAFE, level: 0, limitUSD: 150, usedUSD: 100, remainingUSD: 50 });
    });

    it('nivel 2 no tiene límite', async () => {
        db({ kyc: { level: 2, provider: 'didit', verified_at: '2026-11-01T00:00:00Z' } });
        const res = await request(app).get('/api/gateway/v1/kyc/status/me').set('Authorization', jwt());
        expect(res.body).toMatchObject({ level: 2, limitUSD: null, remainingUSD: null, provider: 'didit' });
    });

    it('sin wallet todavía: nivel 0 con el límite entero', async () => {
        db({ user: { wallet_address: null, primary_wallet_address: null, primary_smart_wallet_address: null } });
        const res = await request(app).get('/api/gateway/v1/kyc/status/me').set('Authorization', jwt());
        expect(res.body).toMatchObject({ walletAddress: null, level: 0, limitUSD: 150, usedUSD: 0, remainingUSD: 150 });
    });

    it('sin sesión de persona, 401 (no lo confunde con una dirección)', async () => {
        db();
        const res = await request(app).get('/api/gateway/v1/kyc/status/me');
        expect(res.status).toBe(401);
    });
});
