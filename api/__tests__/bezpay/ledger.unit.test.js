/**
 * Libro de BEZ-Pay: propiedades de planEntries sin base de datos (corre en el CI).
 *
 * Propiedad de salida de la Fase 2: tras CUALQUIER secuencia de eventos del
 * proveedor (estados válidos o no, devoluciones acumuladas, disputas abiertas y
 * resueltas, repeticiones), cada asiento suma cero y los saldos cuadran con la
 * intención: ventas = −importe, devoluciones = devuelto, pendiente en PSP =
 * importe − comisión − devuelto − retenido por disputas.
 */
const ledger = require('../../services/bezpay/ledger');
const sm = require('../../services/bezpay/stateMachine');

function rng(seed) {
    let s = seed >>> 0;
    return () => {
        s = (s * 1664525 + 1013904223) >>> 0;
        return s / 2 ** 32;
    };
}

/** Réplica en memoria de applyIntentStatus + recordTransition + unicidad de source_ref. */
function simulate(seed, steps = 40) {
    const r = rng(seed);
    const amount = 50 + Math.floor(r() * 500000);
    const fee = r() < 0.5 ? 0 : Math.floor(r() * amount * 0.1);
    let intent = { id: `pi_${seed}`, organization_id: 'org', currency: 'EUR', status: 'created', amount_minor: amount, application_fee_minor: fee, amount_refunded_minor: 0 };
    const seen = new Set();
    const bal = {};
    let disputesOpened = 0;
    for (let k = 0; k < steps; k += 1) {
        const to = sm.STATES[Math.floor(r() * sm.STATES.length)];
        let refunded = Number(intent.amount_refunded_minor);
        if (r() < 0.3) refunded = Math.min(amount, Math.max(refunded, Math.floor(r() * amount * 1.2)));
        const decision = sm.decide(intent.status, to);
        if (decision === 'reject' && refunded === Number(intent.amount_refunded_minor)) continue;
        const after = { ...intent, status: decision === 'apply' ? to : intent.status, amount_refunded_minor: refunded };
        const ctx = {};
        if (intent.status !== 'disputed' && after.status === 'disputed') {
            ctx.disputeSeq = disputesOpened;
            if (r() < 0.5) ctx.disputeAmountMinor = Math.floor(r() * amount);
        }
        if (intent.status === 'disputed' && after.status !== 'disputed') {
            ctx.disputeOutstandingMinor = bal.disputes || 0;
            ctx.disputeSeq = Math.max(disputesOpened - 1, 0);
        }
        for (const e of ledger.planEntries(intent, after, ctx)) {
            expect(e.lines.reduce((s, l) => s + l.amountMinor, 0)).toBe(0);
            expect(e.lines.length).toBeGreaterThanOrEqual(2);
            for (const l of e.lines) {
                expect(Number.isSafeInteger(l.amountMinor)).toBe(true);
                expect(l.amountMinor).not.toBe(0);
                expect(ledger.ACCOUNT_CODES).toContain(l.code);
            }
            if (seen.has(e.sourceRef)) continue; // ON CONFLICT DO NOTHING
            seen.add(e.sourceRef);
            if (e.type === 'dispute_opened') disputesOpened += 1;
            for (const l of e.lines) bal[l.code] = (bal[l.code] || 0) + l.amountMinor;
        }
        intent = after;
    }
    return { intent, bal, amount, fee };
}

describe('BEZ-Pay libro: propiedades', () => {
    test.each(Array.from({ length: 300 }, (_, i) => i + 1))('secuencia aleatoria %i cuadra', (seed) => {
        const { intent, bal, amount, fee } = simulate(seed);
        const total = Object.values(bal).reduce((s, v) => s + v, 0);
        expect(total).toBe(0);
        const paid = sm.PAID.includes(intent.status);
        const held = bal.disputes || 0;
        expect(held).toBeGreaterThanOrEqual(0);
        expect(bal.sales || 0).toBe(paid ? -amount : 0);
        expect(bal.refunds || 0).toBe(paid ? Number(intent.amount_refunded_minor) : 0);
        expect(bal.platform_fee || 0).toBe(paid ? fee : 0);
        expect(bal.psp_receivable || 0).toBe(paid ? amount - fee - Number(intent.amount_refunded_minor) - held : 0);
    });

    const base = { id: 'pi', organization_id: 'o', currency: 'EUR', amount_minor: 1000, application_fee_minor: 30, amount_refunded_minor: 0 };

    test('cobro: ventas al haber, pendiente en PSP y comisión al debe', () => {
        const [e] = ledger.planEntries({ ...base, status: 'requires_action' }, { ...base, status: 'succeeded' });
        expect(e).toMatchObject({ type: 'payment_captured', sourceRef: 'payment:pi' });
        expect(e.lines).toEqual([
            { code: 'sales', amountMinor: -1000 },
            { code: 'psp_receivable', amountMinor: 970 },
            { code: 'platform_fee', amountMinor: 30 },
        ]);
    });

    test('un estado repetido o no pagado no genera asientos', () => {
        expect(ledger.planEntries({ ...base, status: 'succeeded' }, { ...base, status: 'succeeded' })).toEqual([]);
        expect(ledger.planEntries({ ...base, status: 'created' }, { ...base, status: 'failed' })).toEqual([]);
    });

    test('devolución: sólo la diferencia sobre el acumulado', () => {
        const [e] = ledger.planEntries(
            { ...base, status: 'partially_refunded', amount_refunded_minor: 300 },
            { ...base, status: 'refunded', amount_refunded_minor: 1000 }
        );
        expect(e).toMatchObject({ type: 'refund', sourceRef: 'refund:pi:1000' });
        expect(e.lines).toEqual([{ code: 'refunds', amountMinor: 700 }, { code: 'psp_receivable', amountMinor: -700 }]);
    });

    test('disputa abierta y ganada se compensan', () => {
        const [open] = ledger.planEntries({ ...base, status: 'succeeded' }, { ...base, status: 'disputed' }, { disputeRef: 'dp_1', disputeAmountMinor: 600 });
        expect(open).toMatchObject({ type: 'dispute_opened', sourceRef: 'dispute:dp_1' });
        const [won] = ledger.planEntries({ ...base, status: 'disputed' }, { ...base, status: 'succeeded' }, { disputeRef: 'dp_1', disputeOutstandingMinor: 600 });
        expect(won).toMatchObject({ type: 'dispute_won', sourceRef: 'dispute_won:dp_1' });
        expect(won.lines).toEqual([{ code: 'psp_receivable', amountMinor: 600 }, { code: 'disputes', amountMinor: -600 }]);
    });

    test('disputa perdida (pasa a refunded) no libera lo retenido', () => {
        const out = ledger.planEntries({ ...base, status: 'disputed' }, { ...base, status: 'refunded', amount_refunded_minor: 0 }, { disputeOutstandingMinor: 600 });
        expect(out.filter((e) => e.type === 'dispute_won')).toEqual([]);
    });
});
