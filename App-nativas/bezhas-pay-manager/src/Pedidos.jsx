import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { Loader2, RefreshCw, ExternalLink, ChevronLeft, CheckCircle, Circle, Printer } from 'lucide-react';
import { useAuth } from '../../_shared/BezhasAuthProvider.jsx';
import './pedidos.css';
import {
  createPedidosApi, etapaPedido, ETAPA_LABELS, ETAPA_TONO, esFinal, importePedido, mensajeError, pasosPedido, polygonscanTx,
} from './orders.js';

// Área de cliente de Pay: pedidos de compra de BEZ de la persona con sesión.
// Los pedidos van a la Safe de la persona, así que la API los resuelve por la sesión (/payments/mine).

const dinero = (v, moneda) => new Intl.NumberFormat('es-ES', { style: 'currency', currency: moneda }).format(v);
const bez = (v) => new Intl.NumberFormat('es-ES', { maximumFractionDigits: 2 }).format(Number(v));
const fecha = (d) => (d ? new Date(d).toLocaleString('es-ES', { dateStyle: 'medium', timeStyle: 'short' }) : '—');
const METODO = { card: 'Tarjeta', bank: 'Transferencia SEPA', crypto: 'BEZ on-chain', qr: 'QR' };
const FILTROS = [['', 'Todos'], ['pending', 'Pendientes'], ['completed', 'Pagados'], ['failed', 'Fallidos'], ['expired', 'Caducados']];
const POLL_MS = 5000;

function usePedidosApi() {
  const { apiBase, authHeaders } = useAuth();
  return useMemo(() => createPedidosApi({ apiBase, authHeaders }), [apiBase, authHeaders]);
}

function Etapa({ pedido }) {
  const e = etapaPedido(pedido);
  return <span className={`p-badge p-${ETAPA_TONO[e]}`}>{ETAPA_LABELS[e]}</span>;
}

function SinSesion({ texto }) {
  const { openLoginModal } = useAuth();
  return (
    <div className="pay-container animate-in">
      <h2>{texto}</h2>
      <p className="pay-subtitle">Inicia sesión con la cuenta con la que compraste.</p>
      <button type="button" className="btn-primary mt-4" onClick={openLoginModal}>Iniciar sesión</button>
    </div>
  );
}

export function MisPedidos() {
  const { token, isLoading } = useAuth();
  const api = usePedidosApi();
  const [filtro, setFiltro] = useState('');
  const [pedidos, setPedidos] = useState([]);
  const [siguiente, setSiguiente] = useState(null);
  const [cargando, setCargando] = useState(true);
  const [error, setError] = useState(null);

  const [vuelta, setVuelta] = useState(0); // «Actualizar» y cambio de filtro: vuelve a pedir la primera página

  // Primera página: el estado se fija cuando llega la respuesta, nunca dentro del efecto.
  useEffect(() => {
    if (!token) return undefined;
    let vivo = true;
    api.mios({ status: filtro || undefined, limit: 20 }).then(
      (d) => { if (vivo) { setPedidos(d.orders); setSiguiente(d.nextBefore); setError(null); setCargando(false); } },
      (e) => { if (vivo) { setError(e); setCargando(false); } },
    );
    return () => { vivo = false; };
  }, [api, filtro, token, vuelta]);

  const recargar = (nuevoFiltro = filtro) => {
    setCargando(true);
    setError(null);
    setFiltro(nuevoFiltro);
    setVuelta((v) => v + 1);
  };

  const masAntiguos = useCallback(async () => {
    setCargando(true);
    try {
      const d = await api.mios({ status: filtro || undefined, before: siguiente, limit: 20 });
      setPedidos((p) => [...p, ...d.orders]);
      setSiguiente(d.nextBefore);
    } catch (e) { setError(e); }
    setCargando(false);
  }, [api, filtro, siguiente]);

  if (isLoading) return <div className="pay-container"><Loader2 className="spin" /></div>;
  if (!token) return <SinSesion texto="Mis pedidos" />;

  return (
    <div className="pay-container animate-in">
      <div className="p-row">
        <h2>Mis pedidos</h2>
        <button type="button" className="p-link" onClick={() => recargar()} aria-label="Actualizar"><RefreshCw size={14} /> Actualizar</button>
      </div>
      <div className="p-filtros" role="tablist" aria-label="Filtrar por estado">
        {FILTROS.map(([v, label]) => (
          <button key={v || 'todos'} type="button" role="tab" aria-selected={filtro === v} className={filtro === v ? 'on' : ''} onClick={() => recargar(v)}>{label}</button>
        ))}
      </div>
      {error && <p role="alert" className="p-error">{mensajeError(error)}</p>}
      <ul className="p-lista">
        {pedidos.map((o) => {
          const { valor, moneda } = importePedido(o);
          return (
            <li key={o.paymentId}>
              <Link to={`/pedido/${o.paymentId}`} className="p-item">
                <div>
                  <strong>#{o.paymentId}</strong> · {METODO[o.paymentMethod] || o.paymentMethod}
                  <div className="pay-subtitle">{fecha(o.createdAt)}</div>
                </div>
                <div className="p-derecha">
                  <strong>{dinero(valor, moneda)}</strong>
                  <Etapa pedido={o} />
                </div>
              </Link>
            </li>
          );
        })}
      </ul>
      {cargando && <Loader2 className="spin" />}
      {!cargando && pedidos.length === 0 && !error && (
        <p className="pay-subtitle">Todavía no hay pedidos{filtro ? ' con ese estado' : ''}. <Link to="/">Comprar BEZ</Link></p>
      )}
      {siguiente && !cargando && <button type="button" className="btn-secondary mt-4 w-full" onClick={masAntiguos}>Ver más</button>}
    </div>
  );
}

export function DetallePedido() {
  const { id } = useParams();
  const { token, isLoading, apiBase } = useAuth();
  const api = usePedidosApi();
  const [pedido, setPedido] = useState(null);
  const [error, setError] = useState(null);

  useEffect(() => {
    if (!token) return undefined;
    let vivo = true;
    let timer = null;
    const consultar = async () => {
      try {
        const p = await api.pedido(id);
        if (!vivo) return;
        setPedido(p);
        setError(null);
        // Sondeo mientras pueda cambiar solo: pendiente de pago o pagado sin entregar.
        if (!esFinal(etapaPedido(p))) timer = setTimeout(consultar, POLL_MS);
      } catch (e) {
        if (!vivo) return;
        setError(e);
        if (e.status !== 404 && e.status !== 401) timer = setTimeout(consultar, POLL_MS * 2);
      }
    };
    consultar();
    return () => { vivo = false; clearTimeout(timer); };
  }, [api, id, token]);

  if (isLoading) return <div className="pay-container"><Loader2 className="spin" /></div>;
  if (!token) return <SinSesion texto={`Pedido #${id}`} />;

  const etapa = etapaPedido(pedido);
  const { valor, moneda } = importePedido(pedido);
  const tx = polygonscanTx(pedido?.txHash);
  const checkout = pedido?.checkoutPath ? `${apiBase}${pedido.checkoutPath}` : null;
  const amountBez = pedido?.amountBEZ ?? pedido?.settlement?.amountBEZ;

  return (
    <div className="pay-container animate-in p-detalle">
      <Link to="/pedidos" className="p-link p-noprint"><ChevronLeft size={14} /> Mis pedidos</Link>
      <div className="p-row">
        <h2>Pedido #{id}</h2>
        {pedido && <Etapa pedido={pedido} />}
      </div>
      {error && !pedido && <p role="alert" className="p-error">{mensajeError(error)}</p>}
      {!pedido && !error && <Loader2 className="spin" />}
      {pedido && (
        <>
          {!['failed', 'expired', 'refunded'].includes(etapa) && (
            <ol className="p-pasos" aria-label="Progreso del pedido">
              {pasosPedido(etapa).map((p) => (
                <li key={p.id} className={p.hecho ? 'hecho' : ''}>
                  {p.hecho ? <CheckCircle size={16} /> : <Circle size={16} />} {p.label}
                </li>
              ))}
            </ol>
          )}
          <div className="receipt-card mt-4">
            <div className="detail-row"><span>Total</span><strong>{dinero(valor, moneda)}</strong></div>
            {pedido.platformFeeEUR != null
              ? <div className="detail-row"><span>Comisión</span><strong>{dinero(pedido.platformFeeEUR, 'EUR')}</strong></div>
              : <div className="detail-row"><span>Comisión</span><strong>{dinero(pedido.platformFeeUSD, 'USD')}</strong></div>}
            {amountBez && <div className="detail-row"><span>BEZ</span><strong>{bez(amountBez)} BEZ</strong></div>}
            <div className="detail-row"><span>Método</span><strong>{METODO[pedido.paymentMethod] || pedido.paymentMethod}</strong></div>
            <div className="detail-row"><span>Wallet</span><strong className="p-mono">{pedido.walletAddress}</strong></div>
            <div className="detail-row"><span>Creado</span><strong>{fecha(pedido.createdAt)}</strong></div>
            {etapa === 'pending' && pedido.expiresAt && <div className="detail-row"><span>Caduca</span><strong>{fecha(pedido.expiresAt)}</strong></div>}
            {pedido.settlement?.settledAt && <div className="detail-row"><span>Pagado</span><strong>{fecha(pedido.settlement.settledAt)}</strong></div>}
            {tx && (
              <div className="detail-row"><span>Transacción</span>
                <a href={tx} target="_blank" rel="noopener noreferrer" className="p-link">Ver en Polygonscan <ExternalLink size={14} /></a>
              </div>
            )}
          </div>
          {etapa === 'pending' && (
            <p className="pay-subtitle mt-4">
              {pedido.paymentMethod === 'bank'
                ? 'Esperando tu transferencia. Esta página se actualiza sola en cuanto la conciliemos.'
                : 'Esperando el pago. Esta página se actualiza sola.'}
            </p>
          )}
          {etapa === 'paid' && <p className="pay-subtitle mt-4">Pago recibido. Estamos enviando los BEZ a tu wallet; esta página se actualiza sola.</p>}
          <div className="p-acciones p-noprint">
            {checkout && (
              <a className="btn-secondary w-full" href={checkout} target="_blank" rel="noopener noreferrer">
                {pedido.paymentMethod === 'bank' ? 'Ver instrucciones de la transferencia' : 'Ir a pagar'} <ExternalLink size={16} />
              </a>
            )}
            {['paid', 'delivered'].includes(etapa) && (
              <button type="button" className="btn-secondary w-full" onClick={() => window.print()}><Printer size={16} /> Imprimir o guardar el recibo</button>
            )}
          </div>
        </>
      )}
    </div>
  );
}
