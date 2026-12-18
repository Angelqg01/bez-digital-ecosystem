/**
 * routes/bezpay-link-page.js — página alojada de los enlaces de pago de BEZ-Pay
 * (pay.bezhas.com/c/bzl_<token>). Se monta en /c junto a routes/checkout.js.
 *
 * Server-rendered, sin build ni recursos externos. Al pulsar «Pagar» pide al
 * servidor una sesión del PSP y redirige a ella; al volver (?pago=<id>) pregunta
 * el estado AL SERVIDOR, que lo consulta al PSP. Nunca se da un pago por bueno
 * porque el navegador haya vuelto a la página.
 */
const { Router } = require('express');
const { cspConNonce } = require('../utils/hostedPageCsp');

const router = Router();

function pageHtml(token, nonce) {
    // token validado por la expresión de la ruta: seguro de interpolar.
    return `<!doctype html>
<html lang="es">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<meta name="referrer" content="no-referrer">
<title>BEZ-Pay — Pago</title>
<style>
  :root { --teal:#00D4AA; --gold:#FFD700; --pink:#FF6B9D; --bg:#0b0f14; --card:#121821; --line:#1e2732; --txt:#e8edf2; --dim:#8b98a5; }
  * { box-sizing:border-box; margin:0; }
  body { background:var(--bg); color:var(--txt); font:15px/1.5 system-ui,-apple-system,"Segoe UI",sans-serif;
         min-height:100vh; display:flex; align-items:center; justify-content:center; padding:20px; }
  .card { background:var(--card); border:1px solid var(--line); border-radius:18px; padding:28px; width:100%; max-width:420px; }
  .brand { display:flex; align-items:center; gap:10px; margin-bottom:18px; color:var(--dim); font-size:13px; }
  .dot { width:14px; height:14px; border-radius:50%; background:linear-gradient(135deg,var(--teal),var(--pink)); }
  h1 { font-size:17px; margin-bottom:4px; word-break:break-word; }
  .amount { font-size:34px; font-weight:700; margin:12px 0 4px; }
  .dim { color:var(--dim); font-size:13px; }
  button.pay { width:100%; border:0; background:var(--teal); color:#06251e; font-weight:700; font-size:16px;
               padding:14px; border-radius:12px; margin-top:20px; cursor:pointer; }
  button.pay[disabled] { opacity:.5; cursor:wait; }
  .status { display:flex; align-items:center; gap:9px; margin-top:18px; padding:12px 14px; border-radius:12px;
            background:#0e131a; border:1px solid var(--line); font-size:14px; }
  .spinner { width:14px; height:14px; border:2px solid var(--line); border-top-color:var(--teal);
             border-radius:50%; animation:spin 1s linear infinite; flex:none; }
  @keyframes spin { to { transform:rotate(360deg); } }
  .ok { color:var(--teal); } .bad { color:var(--pink); } .warn { color:var(--gold); }
  .foot { margin-top:18px; font-size:11px; color:var(--dim); text-align:center; }
  [hidden] { display:none !important; }
</style>
</head>
<body>
<div class="card">
  <div class="brand"><span class="dot"></span><b>BEZ-Pay</b></div>
  <div id="loading" class="status"><span class="spinner"></span><span>Cargando…</span></div>
  <div id="main" hidden>
    <div class="dim" id="merchant"></div>
    <h1 id="desc"></h1>
    <div class="amount" id="amount"></div>
    <button class="pay" id="pay" type="button">Pagar</button>
    <div class="status" id="state" hidden><span class="spinner" id="spin"></span><span id="state-text"></span></div>
  </div>
  <div class="foot">El pago lo procesa Stripe en nombre del comercio. BeZhas no recibe ni guarda tus datos de tarjeta.</div>
</div>
<script nonce="${nonce}">
(function () {
  var TOKEN = ${JSON.stringify(token)};
  var API = '/api/bezpay/public/links/' + TOKEN;
  var params = new URLSearchParams(location.search);
  var paymentId = params.get('pago');
  var timer = null;
  var link = null;

  function el(id) { return document.getElementById(id); }
  function money(minor, cur) {
    try { return new Intl.NumberFormat('es-ES', { style: 'currency', currency: cur }).format(minor / 100); }
    catch (e) { return (minor / 100).toFixed(2) + ' ' + cur; }
  }
  function state(text, cls, spinning) {
    el('state').hidden = false;
    el('state-text').textContent = text;
    el('state-text').className = cls || '';
    el('spin').hidden = !spinning;
  }
  function key() {
    var k = sessionStorage.getItem('bzl-key-' + TOKEN);
    if (!k) {
      var a = new Uint8Array(16); crypto.getRandomValues(a);
      k = 'lnk-' + Array.prototype.map.call(a, function (b) { return b.toString(16).padStart(2, '0'); }).join('');
      sessionStorage.setItem('bzl-key-' + TOKEN, k);
    }
    return k;
  }
  var LABEL = {
    succeeded: ['Pago completado. Gracias.', 'ok', false],
    partially_refunded: ['Pago completado (devuelto en parte).', 'ok', false],
    refunded: ['Pago devuelto.', 'warn', false],
    disputed: ['Pago en disputa.', 'warn', false],
    processing: ['Pago en proceso: lo confirmará tu banco.', '', true],
    authorized: ['Pago autorizado, confirmando…', '', true],
    unknown: ['Comprobando el estado del pago…', '', true],
    requires_action: ['El pago no se ha completado todavía.', 'warn', false],
    created: ['El pago no se ha completado todavía.', 'warn', false],
    failed: ['El pago no se ha podido completar.', 'bad', false],
    cancelled: ['Pago cancelado.', 'bad', false],
    expired: ['La sesión de pago caducó.', 'bad', false]
  };
  var FINAL = ['succeeded', 'partially_refunded', 'refunded', 'disputed', 'failed', 'cancelled', 'expired'];

  function poll() {
    fetch(API + '/payments/' + encodeURIComponent(paymentId), { cache: 'no-store' })
      .then(function (r) { return r.json().then(function (d) { return { ok: r.ok, d: d }; }); })
      .then(function (res) {
        if (!res.ok) { state('No encontramos ese pago.', 'bad', false); return; }
        var p = res.d.payment; var l = LABEL[p.status] || [p.status, '', false];
        state(l[0], l[1], l[2]);
        var retry = ['failed', 'cancelled', 'expired', 'requires_action', 'created'].indexOf(p.status) >= 0;
        el('pay').hidden = !(retry && link && link.state === 'active');
        el('pay').disabled = false;
        if (FINAL.indexOf(p.status) >= 0 || p.status === 'requires_action' || p.status === 'created') {
          clearInterval(timer); timer = null;
          if (FINAL.indexOf(p.status) >= 0) sessionStorage.removeItem('bzl-key-' + TOKEN);
        }
      })
      .catch(function () { /* red: el siguiente intento */ });
  }

  el('pay').addEventListener('click', function () {
    el('pay').disabled = true;
    state('Preparando el pago seguro…', '', true);
    fetch(API + '/checkout', { method: 'POST', headers: { 'Idempotency-Key': key() } })
      .then(function (r) { return r.json().then(function (d) { return { ok: r.ok, d: d }; }); })
      .then(function (res) {
        if (!res.ok) { el('pay').disabled = false; state(res.d.message || 'No se pudo iniciar el pago.', 'bad', false); return; }
        var p = res.d.payment;
        if (p.checkoutUrl) { location.assign(p.checkoutUrl); return; }
        paymentId = p.paymentId;
        history.replaceState(null, '', location.pathname + '?pago=' + encodeURIComponent(paymentId));
        state('Comprobando con el proveedor…', '', true);
        timer = setInterval(poll, 4000);
      })
      .catch(function () { el('pay').disabled = false; state('Sin conexión. Inténtalo de nuevo.', 'bad', false); });
  });

  fetch(API, { cache: 'no-store' })
    .then(function (r) { return r.json().then(function (d) { return { ok: r.ok, d: d }; }); })
    .then(function (res) {
      el('loading').hidden = true;
      el('main').hidden = false;
      if (!res.ok) { el('pay').hidden = true; state('Este enlace de pago no existe.', 'bad', false); return; }
      link = res.d.link;
      el('merchant').textContent = link.merchantName;
      el('desc').textContent = link.description || 'Pago';
      el('amount').textContent = money(link.amountMinor, link.currency);
      if (paymentId) { el('pay').hidden = true; poll(); timer = setInterval(poll, 4000); return; }
      if (link.state !== 'active') {
        el('pay').hidden = true;
        state({ draft: 'Este enlace aún no está activo: el comercio tiene que activarlo.', cancelled: 'El comercio ha desactivado este enlace.', expired: 'Este enlace ha caducado.', completed: 'Este enlace ya se ha pagado.' }[link.state] || 'Este enlace no admite pagos.', 'warn', false);
      }
    })
    .catch(function () { el('loading').hidden = true; el('main').hidden = false; el('pay').hidden = true; state('Sin conexión.', 'bad', false); });
})();
</script>
</body>
</html>`;
}

router.get('/:token(bzl_[A-Za-z0-9_-]{43})', (req, res) => {
    res.set('Cache-Control', 'no-store');
    res.type('html').send(pageHtml(encodeURIComponent(req.params.token), cspConNonce(res)));
});

module.exports = router;
module.exports.pageHtml = pageHtml;
