import { useEffect, useMemo, useState } from 'react';
import { Routes, Route, Navigate, useParams, useLocation, Link } from 'react-router-dom';
import { CreditCard, Landmark, ShieldCheck, ArrowRight, Loader2, AlertCircle, CheckCircle, ExternalLink } from 'lucide-react';
import { HeaderAuthButton, useAuth } from '../../_shared/BezhasAuthProvider.jsx';
import { fetchBezPrice, monedaPedido } from './price.js';
import AIWorkspaceBar from '../../_shared/ai-chat/AIWorkspaceBar.jsx';
import Comercio from './merchant/Comercio.jsx';
import { MisPedidos, DetallePedido } from './Pedidos.jsx';
import { GATEWAY, avisoKyc, createPedidosApi, mensajeError, presupuesto } from './orders.js';

// Compra de BEZ-Coin con fiat contra el Gateway (/payments/buy).
//
// Antes esto era una maqueta: 142.509,32 BEZ fijos, un «Processing» de 4 s con
// setTimeout y un «Payment Successful» con un hash inventado, sin llamar a nada.
// Desplegada en pay.bezhas.com habría confirmado pagos que nunca existieron.

const METODOS = [
  { id: 'card', titulo: 'Tarjeta (Stripe)', desc: 'Pago con tarjeta en la página segura de Stripe', icon: CreditCard },
  { id: 'bank', titulo: 'Transferencia SEPA', desc: 'IBAN y referencia para conciliar el pedido', icon: Landmark },
];

// La transferencia SEPA va en EUR si la API lo admite (ver monedaPedido en price.js); la tarjeta, en USD.
const dinero = (v, moneda = 'USD') => new Intl.NumberFormat('es-ES', { style: 'currency', currency: moneda }).format(v);
// El precio semilla es 0,0075 USD: con 2 decimales salía «0,01 US$».
const precioEn = (v, moneda = 'USD') => new Intl.NumberFormat('es-ES', { style: 'currency', currency: moneda, maximumFractionDigits: 6 }).format(v);
const bez = (v) => new Intl.NumberFormat('es-ES', { maximumFractionDigits: 2 }).format(v);

function idempotencyKey() {
  const r = globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  return `pay-${r.replace(/[^A-Za-z0-9_-]/g, '')}`.slice(0, 80);
}

async function gateway(apiBase, path, { headers, ...init } = {}) {
  const res = await fetch(`${apiBase}${GATEWAY}${path}`, {
    ...init,
    headers: { 'Content-Type': 'application/json', ...headers },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data.error || data.message || `Error ${res.status}`);
    err.code = data.code;
    err.status = res.status;
    throw err;
  }
  return data;
}

function Comprar() {
  const { token, apiBase, authHeaders, openLoginModal } = useAuth();
  const [importe, setImporte] = useState('');
  const [metodo, setMetodo] = useState('card');
  const [precio, setPrecio] = useState(null);
  const [eurUsd, setEurUsd] = useState(null);
  const [enviando, setEnviando] = useState(false);
  const [error, setError] = useState('');
  const [pedido, setPedido] = useState(null);
  const [kyc, setKyc] = useState(null);

  // Precio de BEZ: oráculo público, así que se ve sin iniciar sesión (ver src/price.js).
  useEffect(() => {
    const ctrl = new AbortController();
    fetchBezPrice(apiBase, fetch, { signal: ctrl.signal }).then((p) => setPrecio(p ? p.priceUSD : null));
    return () => ctrl.abort();
  }, [apiBase]);

  // El cambio EUR→USD sí exige sesión (scope wallet): solo hace falta para los pedidos SEPA en EUR.
  useEffect(() => {
    if (!token) return undefined;
    let vivo = true;
    // Cambio de referencia del BCE con el que la API cotiza los pedidos SEPA en EUR.
    gateway(apiBase, '/payments/fx', { headers: authHeaders() })
      .then((d) => { if (vivo && d.rate > 0) setEurUsd(d.rate); })
      .catch(() => { if (vivo) setEurUsd(null); });
    return () => { vivo = false; };
  }, [token, apiBase, authHeaders]);

  // Nivel KYC y lo que queda sin verificar, para avisar ANTES de pagar (no sólo cuando la API lo rechaza).
  const pedidosApi = useMemo(() => createPedidosApi({ apiBase, authHeaders }), [apiBase, authHeaders]);
  useEffect(() => {
    if (!token) return undefined;
    let vivo = true;
    pedidosApi.kyc().then((k) => { if (vivo) setKyc(k); }).catch(() => { if (vivo) setKyc(null); });
    return () => { vivo = false; };
  }, [token, pedidosApi, pedido]);

  const cambio = token ? eurUsd : null; // sin sesión no hay cambio del BCE aunque quedara uno de una sesión anterior
  const moneda = monedaPedido(metodo, cambio != null);
  // Cálculo en src/orders.js (con tests): comisión del 2,5 % sobre el neto y BEZ al precio del oráculo.
  const { valido, neto, comision, total, precioMoneda, recibes, totalUsd } = presupuesto({ importe, moneda, precioUsd: precio, cambio });
  const aviso = avisoKyc(token ? kyc : null, totalUsd); // sin sesión no se enseña el de una sesión anterior

  async function comprar() {
    if (!token) { openLoginModal(); return; }
    if (!valido) return;
    setEnviando(true);
    setError('');
    setPedido(null);
    try {
      const orden = await gateway(apiBase, '/payments/buy', {
        method: 'POST',
        headers: { ...authHeaders(), 'Idempotency-Key': idempotencyKey() },
        body: JSON.stringify(moneda === 'EUR'
          ? { amountEUR: neto, paymentMethod: metodo }
          : { amountUSD: neto, paymentMethod: metodo }),
      });
      if (metodo === 'card' && orden.checkoutUrl) {
        window.location.href = orden.checkoutUrl;
        return;
      }
      setPedido(orden);
      setImporte('');
    } catch (e) {
      setError(mensajeError(e));
    } finally {
      setEnviando(false);
    }
  }

  const estadoUrl = pedido?.hostedCheckoutUrl
    ? (pedido.hostedCheckoutUrl.startsWith('/') ? `${apiBase}${pedido.hostedCheckoutUrl}` : pedido.hostedCheckoutUrl)
    : null;

  return (
    <div className="pay-container animate-in">
      <div className="pay-header">
        <div className="logo-badge">BZ</div>
        <h2>BeZhas Pay</h2>
        <p className="pay-subtitle">Compra BEZ-Coin con tarjeta o transferencia</p>
      </div>

      <label className="pay-subtitle" htmlFor="importe" style={{ display: 'block', marginBottom: 6 }}>Importe ({moneda})</label>
      <input
        id="importe"
        type="number"
        min="1"
        step="0.01"
        inputMode="decimal"
        placeholder="100"
        value={importe}
        onChange={(e) => setImporte(e.target.value)}
        style={{
          width: '100%', padding: '14px 16px', borderRadius: 12, fontSize: 22, fontWeight: 700,
          background: 'rgba(255,255,255,0.03)', border: '1px solid rgba(255,255,255,0.1)', color: '#fff',
        }}
      />

      <div className="payment-details" style={{ marginTop: 16 }}>
        <div className="detail-row">
          <span>Recibes</span>
          <strong>{recibes != null ? `≈ ${bez(recibes)} BEZ` : '—'}</strong>
        </div>
        <div className="detail-row">
          <span>Precio</span>
          <strong>{precioMoneda
            ? `1 BEZ = ${precioEn(precioMoneda, moneda)}`
            // Pedido en EUR sin sesión: aún no hay cambio del BCE, pero el precio en USD sí se puede enseñar.
            : (precio ? `1 BEZ = ${precioEn(precio, 'USD')}` : '—')}</strong>
        </div>
        <div className="detail-row">
          <span>Comisión (2,5 %)</span>
          <strong>{valido ? dinero(comision, moneda) : '—'}</strong>
        </div>
        <div className="detail-row">
          <span>Total a pagar</span>
          <strong>{valido ? dinero(total, moneda) : '—'}</strong>
        </div>
        {moneda === 'EUR' && cambio && (
          <div className="detail-row">
            <span>Cambio (BCE)</span>
            <strong>1 EUR = {cambio.toFixed(4)} USD</strong>
          </div>
        )}
        <div className="detail-row">
          <span>Red</span>
          <strong>Polygon (BEZ-Coin)</strong>
        </div>
      </div>

      {aviso && (
        <div className={`p-kyc${aviso.excede ? ' p-kyc-excede' : ''}`} role={aviso.excede ? 'alert' : 'status'}>
          {aviso.sinLimite
            ? <>Identidad verificada (nivel {aviso.nivel}): sin límite de compra.</>
            : <>
                Nivel KYC {aviso.nivel}: te quedan <strong>{dinero(aviso.quedaUsd, 'USD')}</strong> de {dinero(aviso.limiteUsd, 'USD')} en 12 meses.
                {aviso.excede && <> Este pedido lo supera: verifica tu identidad o compra menos.</>}
              </>}
        </div>
      )}

      <div className="payment-methods">
        <h3>Método de pago</h3>
        {METODOS.map(({ id, titulo, desc, icon: Icon }) => (
          <button
            key={id}
            type="button"
            className={`method-btn${metodo === id ? ' active' : ''}`}
            onClick={() => setMetodo(id)}
            aria-pressed={metodo === id}
          >
            <div className="method-icon"><Icon /></div>
            <div className="method-info">
              <span className="method-title">{titulo}</span>
              <span className="method-desc">{desc}</span>
            </div>
            <div className={`method-radio${metodo === id ? '' : ' empty'}`}></div>
          </button>
        ))}
      </div>

      {error && (
        <div role="alert" style={{ display: 'flex', gap: 8, alignItems: 'flex-start', color: '#FF6B9D', fontSize: 13, marginTop: 12 }}>
          <AlertCircle size={16} style={{ flex: 'none', marginTop: 2 }} /> {error}
        </div>
      )}

      <button className="btn-primary mt-4" onClick={comprar} disabled={enviando || (token && !valido)}>
        {enviando ? <><Loader2 size={18} className="spin" /> Creando pedido…</>
          : token ? <>Comprar BEZ <ArrowRight size={18} /></>
          : <>Inicia sesión para comprar <ArrowRight size={18} /></>}
      </button>

      {pedido && (
        <div className="receipt-card mt-6" style={{ border: '1px solid rgba(0,212,170,0.3)', borderRadius: 14, padding: 16 }}>
          <div className="detail-row"><span><CheckCircle size={14} className="inline-icon" /> Pedido</span><strong>#{pedido.paymentId} · pendiente de pago</strong></div>
          <div className="detail-row"><span>Total</span><strong>{pedido.amountEUR != null ? dinero(pedido.amountEUR, 'EUR') : dinero(pedido.amountUSD)}</strong></div>
          {pedido.bankTransfer && (
            <>
              <div className="detail-row"><span>Beneficiario</span><strong>{pedido.bankTransfer.beneficiaryAlias}</strong></div>
              <div className="detail-row"><span>IBAN</span><strong style={{ fontFamily: 'monospace' }}>{pedido.bankTransfer.iban}</strong></div>
              <div className="detail-row"><span>BIC</span><strong style={{ fontFamily: 'monospace' }}>{pedido.bankTransfer.bic}</strong></div>
              <div className="detail-row"><span>Referencia</span><strong style={{ fontFamily: 'monospace' }}>{pedido.bankTransfer.reference}</strong></div>
              <p className="pay-subtitle" style={{ marginTop: 8 }}>Usa la referencia exacta: así se concilia la transferencia con tu pedido.</p>
            </>
          )}
          <Link className="btn-secondary mt-4 w-full" to={`/pedido/${pedido.paymentId}`}
                style={{ display: 'flex', justifyContent: 'center', alignItems: 'center', gap: 8, textDecoration: 'none' }}>
            Seguir el pedido <ArrowRight size={16} />
          </Link>
          {estadoUrl && (
            <a className="btn-secondary mt-4 w-full" href={estadoUrl} target="_blank" rel="noopener noreferrer"
               style={{ display: 'flex', justifyContent: 'center', alignItems: 'center', gap: 8, textDecoration: 'none' }}>
              Ver estado del pago <ExternalLink size={16} />
            </a>
          )}
        </div>
      )}

      <div className="security-footer">
        <ShieldCheck size={16} /> Pedidos registrados en el Gateway de BeZhas · KYC según MiCA
      </div>
    </div>
  );
}

/**
 * Enlaces de cobro pay.bezhas.com/c/<token>: la página real la sirve la API.
 * Dos formatos: pedidos de BEZ (32 hex) y enlaces de pago de comercios (bzl_…).
 * Se conserva la query (?pago=<id>): es la vuelta desde Stripe.
 */
function CheckoutRedirect() {
  const { token } = useParams();
  const { search } = useLocation();
  const { apiBase } = useAuth();
  const valido = /^[0-9a-f]{32}$/.test(token || '') || /^bzl_[A-Za-z0-9_-]{43}$/.test(token || '');
  useEffect(() => {
    if (valido) window.location.replace(`${apiBase}/c/${token}${search || ''}`);
  }, [valido, apiBase, token, search]);
  if (!valido) return <Navigate to="/" replace />;
  return (
    <div className="pay-container text-center animate-in">
      <Loader2 size={32} className="spin" />
      <p className="pay-subtitle">Abriendo el pago…</p>
    </div>
  );
}

export default function App() {
  const { pathname } = useLocation();
  const comercio = pathname.startsWith('/comercio');
  return (
    // padding inferior: la barra del chat es fija y no puede tapar el botón de pago.
    <div className="pay-app-wrapper" style={{ paddingBottom: 120, maxWidth: comercio ? 1012 : undefined }}>
      <header style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, padding: '12px 16px', maxWidth: comercio ? 980 : 520, margin: '0 auto' }}>
        <Link to="/" style={{ fontWeight: 800, fontSize: 14, color: '#FFD700', letterSpacing: '.02em', textDecoration: 'none' }}>BeZhas Pay</Link>
        <nav style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
          {!comercio && <Link to="/pedidos" style={{ fontSize: 13, color: '#9CA3AF', textDecoration: 'none' }}>Mis pedidos</Link>}
          <Link to={comercio ? '/' : '/comercio'} style={{ fontSize: 13, color: '#9CA3AF', textDecoration: 'none' }}>{comercio ? 'Comprar BEZ' : 'Cobros de empresa'}</Link>
          <HeaderAuthButton compact />
        </nav>
      </header>
      <Routes>
        <Route path="/" element={<Comprar />} />
        <Route path="/c/:token" element={<CheckoutRedirect />} />
        <Route path="/pedidos" element={<MisPedidos />} />
        <Route path="/pedido/:id" element={<DetallePedido />} />
        <Route path="/comercio" element={<Comercio />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
      {/* Chat de la plataforma (el mismo de www.bezhas.com), con la sesión de esta app */}
      <AIWorkspaceBar hideAppId="app_pay" bottomOffset={12} suggestions={['¿Cómo compro BEZ?', '¿Cuándo recibo mis BEZ?', '¿Qué límite tengo sin KYC?']} />
    </div>
  );
}
