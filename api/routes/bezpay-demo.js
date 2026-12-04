/**
 * routes/bezpay-demo.js — «checkout» del proveedor DEMO de BEZ-Pay (Fase 6).
 *
 *   GET  /api/bezpay/demo/checkout/:ref   página con «Pagar (simulado)» y «Rechazar tarjeta»
 *   POST /api/bezpay/demo/checkout/:ref   outcome=pay|decline
 *
 * Sustituye a la página de pago de Stripe para la cuenta demo de desarrollo. No pide
 * datos de tarjeta. Tras decidir, BEZ-Pay consulta el estado al proveedor (como haría
 * con Stripe) y el pago queda cobrado o fallido en el panel.
 *
 * Sólo se monta con BEZPAY_DEMO_ENABLED=true y nunca en Cloud Run (index.js).
 */
const { Router, urlencoded } = require('express');
const db = require('../db/pool');
const logger = require('../utils/logger');
const { cspConNonce } = require('../utils/hostedPageCsp');
const { getAdapter } = require('../services/bezpay/adapters');
const intents = require('../services/bezpay/intents');

const router = Router();
const REF = ':ref(demo_cs_[a-f0-9]{24})';

const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const money = (minor, currency) => {
    try { return new Intl.NumberFormat('es-ES', { style: 'currency', currency }).format(minor / 100); } catch { return `${minor / 100} ${currency}`; }
};
const STATUS_TEXT = {
    succeeded: 'Pago simulado completado',
    failed: 'Tarjeta rechazada (simulado)',
    expired: 'La sesión de pago ha caducado',
};

function page({ title, body }) {
    return `<!doctype html>
<html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex"><meta name="referrer" content="no-referrer"><title>${esc(title)}</title>
<style>
  :root { --teal:#00D4AA; --gold:#FFD700; --pink:#FF6B9D; --bg:#0b0f14; --card:#121821; --line:#1e2732; --txt:#e8edf2; --dim:#8b98a5; }
  * { box-sizing:border-box; margin:0; }
  body { background:var(--bg); color:var(--txt); font:15px/1.5 system-ui,-apple-system,"Segoe UI",sans-serif;
         min-height:100vh; display:flex; align-items:center; justify-content:center; padding:20px; }
  .card { background:var(--card); border:1px solid var(--line); border-radius:18px; padding:28px; width:100%; max-width:420px; }
  .tag { display:inline-block; font-size:12px; font-weight:700; color:#2a2100; background:var(--gold); border-radius:999px; padding:2px 10px; margin-bottom:14px; }
  h1 { font-size:17px; margin-bottom:4px; word-break:break-word; }
  .amount { font-size:34px; font-weight:700; margin:12px 0 4px; }
  .dim { color:var(--dim); font-size:13px; }
  form { margin-top:18px; display:grid; gap:10px; }
  button { width:100%; border:0; font-weight:700; font-size:15px; padding:13px; border-radius:12px; cursor:pointer; }
  .pay { background:var(--teal); color:#06251e; }
  .decline { background:transparent; color:var(--pink); border:1px solid var(--pink); }
  a { color:var(--teal); }
</style></head><body><main class="card"><span class="tag">ENTORNO DE DEMOSTRACIÓN</span>${body}</main></body></html>`;
}

async function loadPayment(ref) {
    return getAdapter('demo').findPaymentByRef(ref);
}

router.get(`/checkout/${REF}`, async (req, res) => {
    cspConNonce(res);
    res.set('Cache-Control', 'no-store');
    const p = await loadPayment(req.params.ref).catch(() => null);
    if (!p) return res.status(404).type('html').send(page({ title: 'BEZ-Pay demo', body: '<h1>Sesión de pago no encontrada</h1>' }));
    const head = `<h1>${esc(p.description || 'Pago')}</h1><div class="amount">${esc(money(p.amountMinor, p.currency))}</div>`;
    if (p.status !== 'requires_action') {
        return res.type('html').send(page({ title: 'BEZ-Pay demo', body: `${head}<p class="dim">${esc(STATUS_TEXT[p.status] || p.status)}.</p>` }));
    }
    return res.type('html').send(page({
        title: 'BEZ-Pay demo — Pago',
        body: `${head}<p class="dim">Proveedor simulado: no se cobra nada ni se piden datos de tarjeta.</p>
<form method="post" action="/api/bezpay/demo/checkout/${esc(p.providerRef)}">
  <button class="pay" name="outcome" value="pay">Pagar (simulado)</button>
  <button class="decline" name="outcome" value="decline">Rechazar tarjeta</button>
</form>`,
    }));
});

router.post(`/checkout/${REF}`, urlencoded({ extended: false, limit: '2kb' }), async (req, res) => {
    cspConNonce(res);
    res.set('Cache-Control', 'no-store');
    const outcome = req.body && req.body.outcome === 'decline' ? 'decline' : 'pay';
    let result;
    try {
        result = await getAdapter('demo').completeCheckout(req.params.ref, outcome);
    } catch (err) {
        return res.status(404).type('html').send(page({ title: 'BEZ-Pay demo', body: '<h1>Sesión de pago no encontrada</h1>' }));
    }
    // Como con un webhook: BEZ-Pay pregunta al proveedor y aplica el estado.
    try {
        const { rows } = await db.query(
            `SELECT a.*, i.id AS i_id FROM bezpay_payment_attempts a JOIN bezpay_payment_intents i ON i.id = a.payment_intent_id
             WHERE a.provider = 'demo' AND a.provider_ref = $1`,
            [req.params.ref]
        );
        if (rows[0]) {
            const intent = (await db.query('SELECT * FROM bezpay_payment_intents WHERE id = $1', [rows[0].i_id])).rows[0];
            await intents.refreshAttempt(intent, rows[0]);
        }
    } catch (err) {
        logger.warn({ err: err.message }, '[bezpay-demo] no se pudo aplicar el resultado; lo hará el barrido');
    }
    const back = result.returnUrl ? `<p style="margin-top:18px"><a href="${esc(result.returnUrl)}">Volver al comercio</a></p>` : '';
    return res.type('html').send(page({
        title: 'BEZ-Pay demo',
        body: `<h1>${esc(STATUS_TEXT[result.status] || result.status)}</h1><p class="dim">Puedes cerrar esta pestaña.</p>${back}`,
    }));
});

module.exports = router;
