import { useCallback, useEffect, useMemo, useState } from 'react';
import { Loader2, RefreshCw, Link2, Copy, X, Check, Undo2, ChevronLeft, AlertTriangle, Scale, Webhook, Send } from 'lucide-react';
import { useAuth, OrganizationBar } from '../../../_shared/BezhasAuthProvider.jsx';
import { createMerchantApi, errorMessage, idempotencyKey } from './api.js';
import {
  ACCOUNT_LABELS, CATEGORY_LABELS, CURRENCIES, EXCEPTION_LABELS, LINK_LABELS, PAYOUT_LABELS, RECON_LABELS,
  REFUND_LABELS, RUN_LABELS, STATUS_LABELS,
  DELIVERY_LABELS, EVENT_LABELS, deliveryState, deliveryTone, selectedEvents,
  canDecideRefund, formatMinor, linkTone, groupBalances, parseToMinor, refundableMinor, settlementBalanced, sortAlerts, statusTone,
} from './format.js';
import './merchant.css';

// Panel del comercio de BEZ-Pay: cobros por Stripe Connect sobre la cuenta del comercio.
// El dinero está en la cuenta conectada de Stripe del comercio; aquí sólo se ve y se gestiona.

const TABS = [
  ['resumen', 'Resumen'],
  ['pagos', 'Pagos'],
  ['enlaces', 'Enlaces de pago'],
  ['devoluciones', 'Devoluciones'],
  ['conciliacion', 'Conciliación'],
  ['webhooks', 'Webhooks'],
];
const fecha = (d) => (d ? new Date(d).toLocaleString('es-ES', { dateStyle: 'short', timeStyle: 'short' }) : '—');

function Badge({ status, labels = STATUS_LABELS }) {
  return <span className={`m-badge m-${statusTone(status)}`}>{labels[status] || status}</span>;
}

function ErrorBox({ error }) {
  if (!error) return null;
  return <div className="m-error" role="alert">{errorMessage(error)}</div>;
}

/** Carga asíncrona con recarga manual. El setState sólo ocurre al resolver la promesa. */
function useLoad(fn, deps) {
  const [state, setState] = useState({ loading: true, data: null, error: null });
  const [tick, setTick] = useState(0);
  useEffect(() => {
    let alive = true;
    fn().then(
      (data) => { if (alive) setState({ loading: false, data, error: null }); },
      (error) => { if (alive) setState({ loading: false, data: null, error }); },
    );
    return () => { alive = false; };
  }, [...deps, tick]); // eslint-disable-line react-hooks/exhaustive-deps
  const reload = useCallback(() => {
    setState((s) => ({ ...s, loading: true, error: null }));
    setTick((t) => t + 1);
  }, []);
  return [state, reload];
}

function Resumen({ api, canAdmin }) {
  const [account, reloadAccount] = useLoad(() => api.merchantAccount(), [api]);
  const [balances] = useLoad(() => api.balances(), [api]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);

  const onboard = async () => {
    setBusy(true);
    setError(null);
    try {
      const r = await api.startOnboarding();
      window.location.assign(r.onboardingUrl);
    } catch (e) {
      setError(e);
      setBusy(false);
    }
  };

  const acc = account.data?.account;
  return (
    <div className="m-grid">
      <section className="m-card">
        <h3>Cuenta de cobro</h3>
        {account.loading ? <Loader2 className="spin" size={18} /> : (
          <>
            <ErrorBox error={account.error} />
            {!acc && !account.error && <p className="m-dim">Aún no hay cuenta de cobro. Se crea en Stripe a nombre de tu empresa: Stripe te paga directamente.</p>}
            {acc && (
              <dl className="m-dl">
                <dt>Estado</dt><dd><Badge status={acc.status === 'active' ? 'succeeded' : 'unknown'} labels={{ succeeded: 'Activa', unknown: acc.status }} /></dd>
                <dt>Cobros</dt><dd>{acc.chargesEnabled ? 'Habilitados' : 'No habilitados'}</dd>
                <dt>Pagos al banco</dt><dd>{acc.payoutsEnabled ? 'Habilitados' : 'No habilitados'}</dd>
                <dt>Modo</dt><dd>{acc.livemode ? 'Real' : 'Pruebas'}</dd>
              </dl>
            )}
            {canAdmin && (!acc || acc.status !== 'active') && (
              <button type="button" className="m-btn" onClick={onboard} disabled={busy}>
                {busy ? <Loader2 className="spin" size={16} /> : null} {acc ? 'Continuar el alta en Stripe' : 'Activar cobros con Stripe'}
              </button>
            )}
            <ErrorBox error={error} />
            <button type="button" className="m-link" onClick={reloadAccount}><RefreshCw size={14} /> Actualizar</button>
          </>
        )}
      </section>

      <section className="m-card">
        <h3>Registro contable</h3>
        <p className="m-note">Resumen de lo que el proveedor ha cobrado, devuelto o retenido en tu cuenta. <b>No es un saldo disponible</b>: el dinero está en tu cuenta de Stripe y Stripe lo liquida a tu banco.</p>
        {balances.loading ? <Loader2 className="spin" size={18} /> : <ErrorBox error={balances.error} />}
        {balances.data && groupBalances(balances.data.accounts).map((g) => (
          <table className="m-table" key={g.currency}>
            <thead><tr><th>{g.currency}</th><th className="m-num">Importe</th></tr></thead>
            <tbody>
              {g.accounts.map((a) => (
                <tr key={a.code}><td>{ACCOUNT_LABELS[a.code] || a.code}</td><td className="m-num">{formatMinor(Math.abs(a.balanceMinor), g.currency)}</td></tr>
              ))}
            </tbody>
          </table>
        ))}
        {balances.data && balances.data.accounts.length === 0 && <p className="m-dim">Sin movimientos todavía.</p>}
      </section>
    </div>
  );
}

function RefundForm({ api, intent, refunds, onDone }) {
  const max = refundableMinor(intent, refunds);
  const [amount, setAmount] = useState('');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [key] = useState(() => idempotencyKey('ref'));
  if (max <= 0) return null;
  const minor = parseToMinor(amount);
  const submit = async (e) => {
    e.preventDefault();
    if (!minor || minor > max) return;
    setBusy(true);
    setError(null);
    try {
      const r = await api.requestRefund(intent.id, { amountMinor: minor, reason: reason || undefined }, key);
      onDone(r.refund);
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  };
  return (
    <form className="m-form" onSubmit={submit}>
      <h4>Devolver</h4>
      <label>Importe ({intent.currency}), máximo {formatMinor(max, intent.currency)}
        <input inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="0,00" />
      </label>
      <label>Motivo (opcional)
        <input value={reason} maxLength={300} onChange={(e) => setReason(e.target.value)} />
      </label>
      {amount && (!minor || minor > max) && <div className="m-error">Importe no válido.</div>}
      <ErrorBox error={error} />
      <button type="submit" className="m-btn" disabled={busy || !minor || minor > max}>
        {busy ? <Loader2 className="spin" size={16} /> : <Undo2 size={16} />} Pedir devolución
      </button>
      <p className="m-dim">Por encima del umbral de tu organización, la devolución necesita la aprobación de otra persona.</p>
    </form>
  );
}

function Detalle({ api, intentId, canRefund, onBack }) {
  const [tl, reload] = useLoad(() => api.timeline(intentId), [api, intentId]);
  const [ledger] = useLoad(() => api.ledgerOf(intentId).catch(() => null), [api, intentId]);
  const [refreshing, setRefreshing] = useState(false);
  const refresh = async () => {
    setRefreshing(true);
    try { await api.refresh(intentId); } catch { /* el estado se ve igual */ }
    await reload();
    setRefreshing(false);
  };
  if (tl.loading && !tl.data) return <Loader2 className="spin" size={20} />;
  if (tl.error) return <ErrorBox error={tl.error} />;
  const { paymentIntent: pi, attempts, events, refunds, disputes } = tl.data;
  return (
    <div>
      <button type="button" className="m-link" onClick={onBack}><ChevronLeft size={14} /> Volver a pagos</button>
      <div className="m-card">
        <div className="m-row">
          <h3>{formatMinor(pi.amountMinor, pi.currency)}</h3>
          <Badge status={pi.status} />
        </div>
        <dl className="m-dl">
          <dt>Referencia</dt><dd>{pi.orderRef || '—'}</dd>
          <dt>Descripción</dt><dd>{pi.description || '—'}</dd>
          <dt>Devuelto</dt><dd>{formatMinor(pi.amountRefundedMinor, pi.currency)}</dd>
          <dt>Creado</dt><dd>{fecha(pi.createdAt)}</dd>
          <dt>Id</dt><dd className="m-mono">{pi.id}</dd>
        </dl>
        <button type="button" className="m-link" onClick={refresh} disabled={refreshing}><RefreshCw size={14} className={refreshing ? 'spin' : ''} /> Consultar al proveedor</button>
      </div>

      <div className="m-grid">
        <section className="m-card">
          <h4>Línea de tiempo</h4>
          <ul className="m-timeline">
            {attempts.map((a) => <li key={a.id}><span>{fecha(a.createdAt)}</span> Intento en {a.provider}: <Badge status={a.status} />{a.failureCode ? ` (${a.failureCode})` : ''}</li>)}
            {events.map((e, i) => <li key={`e${i}`}><span>{fecha(e.receivedAt)}</span> Aviso del proveedor <code>{e.type}</code> ({e.processing})</li>)}
            {refunds.map((r) => <li key={r.id}><span>{fecha(r.createdAt)}</span> Devolución {formatMinor(r.amountMinor, r.currency)}: <Badge status={r.status} labels={REFUND_LABELS} /></li>)}
            {disputes.map((d, i) => <li key={`d${i}`}><span>{fecha(d.createdAt)}</span> Disputa {d.amountMinor !== null ? formatMinor(d.amountMinor, d.currency) : ''}: {d.status}</li>)}
          </ul>
        </section>
        <section className="m-card">
          <h4>Asientos contables</h4>
          {!ledger.data && <p className="m-dim">Sin acceso o sin asientos.</p>}
          {ledger.data?.entries?.map((e) => (
            <div key={e.id} className="m-entry">
              <div className="m-dim">{fecha(e.occurredAt)} · {e.description}</div>
              {e.lines.map((l, i) => (
                <div key={i} className="m-row m-small"><span>{ACCOUNT_LABELS[l.account] || l.account}</span><span className="m-num">{l.amountMinor > 0 ? 'Debe' : 'Haber'} {formatMinor(Math.abs(l.amountMinor), l.currency)}</span></div>
              ))}
            </div>
          ))}
        </section>
      </div>
      {canRefund && <RefundForm api={api} intent={pi} refunds={refunds} onDone={() => reload()} />}
    </div>
  );
}

function Pagos({ api, canRefund }) {
  const [status, setStatus] = useState('');
  const [selected, setSelected] = useState(null);
  const [first, reload] = useLoad(() => api.transactions({ limit: 25, status: status || undefined }), [api, status]);
  const [more, setMore] = useState({ rows: [], cursor: undefined, loading: false, error: null });
  // Al cambiar el filtro o recargar, las páginas extra se descartan.
  const [moreKey, setMoreKey] = useState(first.data);
  if (moreKey !== first.data) {
    setMoreKey(first.data);
    setMore({ rows: [], cursor: undefined, loading: false, error: null });
  }
  const rows = [...(first.data?.data || []), ...more.rows];
  const cursor = more.cursor === undefined ? first.data?.nextCursor : more.cursor;
  const loading = first.loading || more.loading;
  const error = first.error || more.error;

  const loadMore = async () => {
    setMore((m) => ({ ...m, loading: true, error: null }));
    try {
      const r = await api.transactions({ limit: 25, cursor, status: status || undefined });
      setMore((m) => ({ rows: [...m.rows, ...r.data], cursor: r.nextCursor, loading: false, error: null }));
    } catch (e) {
      setMore((m) => ({ ...m, loading: false, error: e }));
    }
  };

  if (selected) return <Detalle api={api} intentId={selected} canRefund={canRefund} onBack={() => { setSelected(null); reload(); }} />;
  return (
    <section className="m-card">
      <div className="m-row">
        <h3>Pagos</h3>
        <select value={status} onChange={(e) => setStatus(e.target.value)} aria-label="Filtrar por estado">
          <option value="">Todos</option>
          {Object.entries(STATUS_LABELS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
        </select>
      </div>
      <ErrorBox error={error} />
      <table className="m-table">
        <thead><tr><th>Fecha</th><th>Referencia</th><th>Estado</th><th className="m-num">Importe</th></tr></thead>
        <tbody>
          {rows.map((p) => (
            <tr key={p.id} className="m-click" onClick={() => setSelected(p.id)}>
              <td>{fecha(p.createdAt)}</td><td>{p.orderRef || p.description || '—'}</td><td><Badge status={p.status} /></td>
              <td className="m-num">{formatMinor(p.amountMinor, p.currency)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {!loading && rows.length === 0 && !error && <p className="m-dim">No hay pagos.</p>}
      {loading && <Loader2 className="spin" size={18} />}
      {cursor && !loading && <button type="button" className="m-link" onClick={loadMore}>Cargar más</button>}
    </section>
  );
}

function Enlaces({ api, canCreate, canCancel }) {
  const [list, reload] = useLoad(() => api.links({ limit: 50 }), [api]);
  const [form, setForm] = useState({ amount: '', currency: 'EUR', description: '', maxUses: '', expiresInHours: '' });
  const [created, setCreated] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [copied, setCopied] = useState(false);
  const minor = parseToMinor(form.amount);
  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.value }));

  const submit = async (e) => {
    e.preventDefault();
    if (!minor) return;
    setBusy(true);
    setError(null);
    try {
      const r = await api.createLink({
        amountMinor: minor,
        currency: form.currency,
        description: form.description || undefined,
        maxUses: form.maxUses ? Number(form.maxUses) : undefined,
        expiresInHours: form.expiresInHours ? Number(form.expiresInHours) : undefined,
      });
      setCreated(r.url);
      setCopied(false);
      setForm((f) => ({ ...f, amount: '', description: '' }));
      reload();
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  };
  const cancel = async (id) => {
    try { await api.cancelLink(id); } catch (err) { setError(err); }
    reload();
  };
  const activate = async (id) => {
    setError(null);
    try { await api.activateLink(id); } catch (err) { setError(err); }
    reload();
  };
  const copy = async () => {
    try { await navigator.clipboard.writeText(created); setCopied(true); } catch { /* sin portapapeles */ }
  };

  return (
    <div className="m-grid">
      {canCreate && (
        <form className="m-card m-form" onSubmit={submit}>
          <h3>Nuevo enlace de pago</h3>
          <div className="m-row">
            <label>Importe<input inputMode="decimal" value={form.amount} onChange={set('amount')} placeholder="25,00" /></label>
            <label>Moneda<select value={form.currency} onChange={set('currency')}>{CURRENCIES.map((c) => <option key={c}>{c}</option>)}</select></label>
          </div>
          <label>Concepto<input value={form.description} maxLength={300} onChange={set('description')} /></label>
          <div className="m-row">
            <label>Usos máximos<input type="number" min="1" value={form.maxUses} onChange={set('maxUses')} placeholder="Sin límite" /></label>
            <label>Caduca en (horas)<input type="number" min="1" value={form.expiresInHours} onChange={set('expiresInHours')} placeholder="Nunca" /></label>
          </div>
          <ErrorBox error={error} />
          <button type="submit" className="m-btn" disabled={busy || !minor}>{busy ? <Loader2 className="spin" size={16} /> : <Link2 size={16} />} Crear enlace</button>
          {created && (
            <div className="m-created">
              <p><b>Copia el enlace ahora:</b> por seguridad no se puede volver a mostrar.</p>
              <div className="m-row"><code className="m-mono">{created}</code><button type="button" className="m-link" onClick={copy}>{copied ? <Check size={14} /> : <Copy size={14} />}</button></div>
            </div>
          )}
        </form>
      )}
      <section className="m-card">
        <h3>Enlaces</h3>
        <ErrorBox error={list.error} />
        <table className="m-table">
          <thead><tr><th>Concepto</th><th>Estado</th><th className="m-num">Importe</th><th className="m-num">Pagos</th><th /></tr></thead>
          <tbody>
            {list.data?.data.map((l) => (
              <tr key={l.id}>
                <td>{l.description || '—'} <span className="m-dim m-mono">…{l.tokenHint}</span></td>
                <td>
                  <Badge status={linkTone(l.state)} labels={{ [linkTone(l.state)]: LINK_LABELS[l.state] || l.state }} />
                  {l.createdVia === 'mcp' && <span className="m-dim m-small"> · preparado por un agente</span>}
                </td>
                <td className="m-num">{formatMinor(l.amountMinor, l.currency)}</td>
                <td className="m-num">{l.paidCount}{l.maxUses ? ` / ${l.maxUses}` : ''}</td>
                <td>
                  <span className="m-actions">
                    {canCreate && l.state === 'draft' && <button type="button" className="m-btn m-small" onClick={() => activate(l.id)}><Check size={14} /> Activar</button>}
                    {canCancel && ['active', 'draft'].includes(l.state) && <button type="button" className="m-link" onClick={() => cancel(l.id)} title="Desactivar"><X size={14} /></button>}
                  </span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {list.loading && <Loader2 className="spin" size={18} />}
      </section>
    </div>
  );
}

function Devoluciones({ api, userId, role }) {
  const [status, setStatus] = useState('pending_approval');
  const [list, reload] = useLoad(() => api.refunds({ status: status || undefined }), [api, status]);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(null);
  const act = async (fn, id) => {
    setBusy(id);
    setError(null);
    try { await fn(id); } catch (e) { setError(e); }
    setBusy(null);
    reload();
  };
  return (
    <section className="m-card">
      <div className="m-row">
        <h3>Devoluciones</h3>
        <select value={status} onChange={(e) => setStatus(e.target.value)} aria-label="Filtrar devoluciones">
          <option value="">Todas</option>
          {Object.entries(REFUND_LABELS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
        </select>
      </div>
      <ErrorBox error={error || list.error} />
      <table className="m-table">
        <thead><tr><th>Fecha</th><th>Motivo</th><th>Pedida por</th><th>Estado</th><th className="m-num">Importe</th><th /></tr></thead>
        <tbody>
          {list.data?.data.map((r) => (
            <tr key={r.id}>
              <td>{fecha(r.createdAt)}</td><td>{r.reason || '—'}</td><td className="m-mono">{r.requestedBy}</td>
              <td><Badge status={r.status} labels={REFUND_LABELS} /></td>
              <td className="m-num">{formatMinor(r.amountMinor, r.currency)}</td>
              <td>
                {canDecideRefund(r, userId, role) && (
                  <span className="m-actions">
                    <button type="button" className="m-btn m-small" disabled={busy === r.id} onClick={() => act((id) => api.approveRefund(id), r.id)}><Check size={14} /> Aprobar</button>
                    <button type="button" className="m-link" disabled={busy === r.id} onClick={() => act((id) => api.rejectRefund(id), r.id)}><X size={14} /> Rechazar</button>
                  </span>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {list.data && list.data.data.length === 0 && <p className="m-dim">Nada que mostrar.</p>}
    </section>
  );
}

function ResolveForm({ api, item, onDone }) {
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const submit = async (e) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api.resolveItem(item.id, note);
      onDone();
    } catch (err) {
      setError(err);
      setBusy(false);
    }
  };
  return (
    <form className="m-form m-inline" onSubmit={submit}>
      <input value={note} onChange={(e) => setNote(e.target.value)} placeholder="Cómo se ha resuelto" aria-label="Nota de resolución" maxLength={500} required minLength={3} />
      <button type="submit" className="m-btn m-small" disabled={busy || note.trim().length < 3}><Check size={14} /> Revisada</button>
      <ErrorBox error={error} />
    </form>
  );
}

function Liquidacion({ api, settlementId, onBack }) {
  const [s] = useLoad(() => api.settlement(settlementId), [api, settlementId]);
  const st = s.data?.settlement;
  return (
    <section className="m-card">
      <button type="button" className="m-link" onClick={onBack}><ChevronLeft size={14} /> Volver</button>
      <ErrorBox error={s.error} />
      {s.loading && <Loader2 className="spin" size={18} />}
      {st && (
        <>
          <div className="m-row">
            <h3 className="m-mono">{st.providerRef}</h3>
            <Badge status={st.status} labels={PAYOUT_LABELS} />
          </div>
          <dl className="m-dl">
            <dt>Enviado al banco</dt><dd>{formatMinor(st.amountMinor, st.currency)}</dd>
            <dt>Suma de movimientos</dt><dd>{st.linesNetMinor === null ? '—' : formatMinor(st.linesNetMinor, st.currency)}</dd>
            <dt>De pagos BEZ-Pay</dt><dd>{st.bezpayNetMinor === null ? '—' : formatMinor(st.bezpayNetMinor, st.currency)}</dd>
            <dt>Llegada</dt><dd>{fecha(st.arrivalDate)}</dd>
          </dl>
          <table className="m-table">
            <thead><tr><th>Movimiento</th><th>Tipo</th><th>Pago</th><th className="m-num">Neto</th></tr></thead>
            <tbody>
              {st.lines.map((l) => (
                <tr key={l.providerRef}>
                  <td className="m-mono">{l.providerRef}</td>
                  <td>{CATEGORY_LABELS[l.category] || l.category}</td>
                  <td className="m-mono">{l.paymentIntentId ? l.paymentIntentId.slice(0, 8) : 'fuera de BEZ-Pay'}</td>
                  <td className="m-num">{formatMinor(l.netMinor, st.currency)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}
    </section>
  );
}

function Conciliacion({ api, canRun }) {
  const [alerts, reloadAlerts] = useLoad(() => api.reconAlerts(), [api]);
  const [runs, reloadRuns] = useLoad(() => api.reconRuns({ limit: 5 }), [api]);
  const [filter, setFilter] = useState('open');
  const [items, reloadItems] = useLoad(() => api.reconItems({ filter, limit: 50 }), [api, filter]);
  const [settlements] = useLoad(() => api.settlements({ limit: 25 }), [api]);
  const [resolving, setResolving] = useState(null);
  const [open, setOpen] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);

  const reloadAll = () => { reloadAlerts(); reloadRuns(); reloadItems(); };
  const run = async () => {
    setBusy(true);
    setError(null);
    try { await api.runReconciliation({ windowDays: 7 }); } catch (e) { setError(e); }
    setBusy(false);
    reloadAll();
  };

  if (open) return <Liquidacion api={api} settlementId={open} onBack={() => setOpen(null)} />;
  const last = runs.data?.data[0];
  return (
    <>
      <section className="m-card">
        <div className="m-row">
          <h3><Scale size={16} /> Conciliación con Stripe</h3>
          {canRun && (
            <button type="button" className="m-btn m-small" disabled={busy} onClick={run}>
              {busy ? <Loader2 className="spin" size={14} /> : <RefreshCw size={14} />} Conciliar últimos 7 días
            </button>
          )}
        </div>
        <p className="m-dim">Cada día se comparan los movimientos de tu cuenta de Stripe con los pagos de BEZ-Pay. Sólo se lee: la conciliación no mueve dinero.</p>
        <ErrorBox error={error || alerts.error || runs.error} />
        {alerts.data && alerts.data.data.length === 0 && <p className="m-ok m-small">Sin alertas.</p>}
        {alerts.data && sortAlerts(alerts.data.data).map((a) => (
          <div key={a.code} className={`m-alert m-alert-${a.severity}`}><AlertTriangle size={14} /> {a.message}</div>
        ))}
        {last && (
          <p className="m-small">
            Última: <Badge status={last.status} labels={RUN_LABELS} /> {fecha(last.startedAt)} · {last.itemsTotal} movimientos,
            {' '}{last.itemsExceptions} excepciones, {last.payoutsTotal} liquidaciones{last.error ? ` · ${last.error}` : ''}
          </p>
        )}
      </section>

      <section className="m-card">
        <div className="m-row">
          <h3>Movimientos</h3>
          <select value={filter} onChange={(e) => setFilter(e.target.value)} aria-label="Filtrar movimientos">
            <option value="open">Excepciones por revisar</option>
            <option value="exception">Todas las excepciones</option>
            <option value="matched">Cuadran</option>
            <option value="external">Fuera de BEZ-Pay</option>
          </select>
        </div>
        <ErrorBox error={items.error} />
        <table className="m-table">
          <thead><tr><th>Fecha</th><th>Tipo</th><th>Estado</th><th>Motivo</th><th className="m-num">Neto</th><th /></tr></thead>
          <tbody>
            {items.data?.data.map((it) => (
              <tr key={it.id}>
                <td>{fecha(it.occurredAt)}</td>
                <td>{CATEGORY_LABELS[it.category] || it.category}</td>
                <td><Badge status={it.status} labels={RECON_LABELS} /></td>
                <td>
                  {it.exceptionCode ? <><b>{EXCEPTION_LABELS[it.exceptionCode] || it.exceptionCode}</b><br /><span className="m-dim">{it.exceptionDetail}</span></> : '—'}
                  {it.resolvedAt && <><br /><span className="m-dim">Revisada: {it.resolutionNote}</span></>}
                </td>
                <td className="m-num">{formatMinor(it.netMinor, it.currency)}</td>
                <td>
                  {canRun && it.status === 'exception' && !it.resolvedAt && (resolving === it.id
                    ? <ResolveForm api={api} item={it} onDone={() => { setResolving(null); reloadAll(); }} />
                    : <button type="button" className="m-link" onClick={() => setResolving(it.id)}>Marcar revisada</button>)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {items.data && items.data.data.length === 0 && <p className="m-dim">Nada que mostrar.</p>}
      </section>

      <section className="m-card">
        <h3>Liquidaciones al banco</h3>
        <ErrorBox error={settlements.error} />
        <table className="m-table">
          <thead><tr><th>Llegada</th><th>Estado</th><th>Cuadra</th><th className="m-num">Importe</th></tr></thead>
          <tbody>
            {settlements.data?.data.map((st) => {
              const ok = settlementBalanced(st);
              return (
                <tr key={st.id} className="m-click" onClick={() => setOpen(st.id)}>
                  <td>{fecha(st.arrivalDate)}</td>
                  <td><Badge status={st.status} labels={PAYOUT_LABELS} /></td>
                  <td>{ok === null ? '—' : ok ? <span className="m-ok">Sí</span> : <span className="m-bad">No</span>}</td>
                  <td className="m-num">{formatMinor(st.amountMinor, st.currency)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
        {settlements.data && settlements.data.data.length === 0 && <p className="m-dim">Aún no hay liquidaciones conciliadas.</p>}
      </section>
    </>
  );
}

function NuevoWebhook({ api, apps, events, onCreated }) {
  const [url, setUrl] = useState('');
  const [picked, setPicked] = useState(['bezpay.*']);
  const [appId, setAppId] = useState(apps[0]?.id || '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const all = picked.includes('bezpay.*');
  const toggle = (e) => setPicked((p) => (p.includes(e) ? p.filter((x) => x !== e) : [...p, e]));

  const submit = async (ev) => {
    ev.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const res = await api.createWebhook({ url: url.trim(), events: selectedEvents(events, picked), appId: appId || undefined });
      setUrl('');
      onCreated(res);
    } catch (e) { setError(e); }
    setBusy(false);
  };

  return (
    <form className="m-form" onSubmit={submit}>
      <label>URL (https)
        <input type="url" required placeholder="https://tu-tienda.example/webhooks/bezpay" value={url} onChange={(e) => setUrl(e.target.value)} />
      </label>
      {apps.length > 1 && (
        <label>App (api-key) que lo recibe
          <select value={appId} onChange={(e) => setAppId(e.target.value)}>
            {apps.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
          </select>
        </label>
      )}
      <fieldset className="m-events">
        <legend className="m-dim">Eventos</legend>
        <label className="m-check"><input type="checkbox" checked={all} onChange={() => toggle('bezpay.*')} /> {EVENT_LABELS['bezpay.*']}</label>
        {!all && events.filter((e) => e !== 'bezpay.*').map((e) => (
          <label key={e} className="m-check"><input type="checkbox" checked={picked.includes(e)} onChange={() => toggle(e)} /> {EVENT_LABELS[e] || e} <span className="m-mono">{e}</span></label>
        ))}
      </fieldset>
      <ErrorBox error={error} />
      <button type="submit" className="m-btn" disabled={busy || !url.trim() || picked.length === 0}>
        {busy ? <Loader2 className="spin" size={14} /> : <Webhook size={14} />} Añadir webhook
      </button>
    </form>
  );
}

function Webhooks({ api, canAdmin }) {
  const [hooks, reloadHooks] = useLoad(() => api.webhooks(), [api]);
  const [evs, reloadEvents] = useLoad(() => api.events({ limit: 50 }), [api]);
  const [created, setCreated] = useState(null);
  const [copied, setCopied] = useState(false);
  const [openEv, setOpenEv] = useState(null);
  const [busy, setBusy] = useState(null);
  const [error, setError] = useState(null);
  const [notice, setNotice] = useState('');

  const reloadAll = () => { reloadHooks(); reloadEvents(); };
  const act = async (key, fn, okMsg) => {
    setBusy(key);
    setError(null);
    setNotice('');
    try { await fn(); if (okMsg) setNotice(okMsg); } catch (e) { setError(e); }
    setBusy(null);
    reloadAll();
  };
  const copySecret = async () => {
    try { await navigator.clipboard.writeText(created.secret); setCopied(true); } catch { setCopied(false); }
  };

  const data = hooks.data;
  return (
    <>
      <section className="m-card">
        <h3><Webhook size={16} /> Webhooks</h3>
        <p className="m-dim">
          BEZ-Pay avisa a tu sistema cuando se cobra, falla o se devuelve un pago, cuando se liquida al banco y cuando la conciliación encuentra algo raro.
          Cada envío va firmado con <span className="m-mono">X-BeZhas-Signature</span> (HMAC-SHA256 del cuerpo con el secreto del webhook) y se reintenta si tu servidor no responde 2xx.
        </p>
        {data && !data.deliveryEnabled && (
          <div className="m-alert m-alert-medium"><AlertTriangle size={14} /> El envío de webhooks está desactivado en este entorno: los eventos se guardan pero no salen.</div>
        )}
        <ErrorBox error={error || hooks.error} />
        {notice && <p className="m-ok m-small">{notice}</p>}
        {created && (
          <div className="m-created" role="status">
            <b>Webhook guardado.</b> Copia el secreto ahora: no se vuelve a mostrar (darlo de alta otra vez lo cambia).
            <div className="m-row">
              <span className="m-mono">{created.secret}</span>
              <span className="m-actions">
                <button type="button" className="m-link" onClick={copySecret}>{copied ? <Check size={14} /> : <Copy size={14} />} {copied ? 'Copiado' : 'Copiar'}</button>
                <button type="button" className="m-link" onClick={() => { setCreated(null); setCopied(false); }}><X size={14} /> Cerrar</button>
              </span>
            </div>
          </div>
        )}
        <table className="m-table">
          <thead><tr><th>URL</th><th>Eventos</th><th>Últimos 7 días</th><th>Estado</th><th /></tr></thead>
          <tbody>
            {data?.data.map((h) => (
              <tr key={h.id}>
                <td className="m-url"><span className="m-mono">{h.url}</span>{data.apps.length > 1 && <><br /><span className="m-dim">{h.appName}</span></>}</td>
                <td className="m-small">{h.events.map((e) => EVENT_LABELS[e] || e).join(', ')}</td>
                <td className="m-small">
                  {h.last7d ? <>{h.last7d.delivered} entregados{h.last7d.pending ? `, ${h.last7d.pending} enviando` : ''}{h.last7d.dead ? <span className="m-bad">, {h.last7d.dead} fallidos</span> : ''}</> : '—'}
                  {h.lastHttpStatus ? <><br /><span className="m-dim">Última respuesta: HTTP {h.lastHttpStatus}</span></> : null}
                </td>
                <td>{h.active ? <span className="m-ok">Activo</span> : <span className="m-dim">Desactivado</span>}</td>
                <td>
                  {canAdmin && h.active && (
                    <span className="m-actions">
                      <button type="button" className="m-link" disabled={busy === `t${h.id}`} onClick={() => act(`t${h.id}`, () => api.testWebhook(h.id), 'Prueba encolada: llegará como evento bezpay.test.')}>
                        <Send size={14} /> Probar
                      </button>
                      <button type="button" className="m-link" disabled={busy === `d${h.id}`} onClick={() => act(`d${h.id}`, () => api.disableWebhook(h.id), 'Webhook desactivado.')}>
                        <X size={14} /> Desactivar
                      </button>
                    </span>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {data && data.data.length === 0 && <p className="m-dim">Aún no hay webhooks.</p>}
        {canAdmin && data && (data.apps.length === 0
          ? <p className="m-note">Para recibir webhooks la organización necesita una api-key de BeZhas (pestaña Desarrolladores de la plataforma).</p>
          : <NuevoWebhook api={api} apps={data.apps} events={data.events} onCreated={(res) => { setCreated(res); reloadAll(); }} />)}
        {!canAdmin && <p className="m-dim">Sólo quien tiene rol de propietario, administrador o desarrollador puede cambiar los webhooks.</p>}
      </section>

      <section className="m-card">
        <div className="m-row">
          <h3>Eventos recientes</h3>
          <button type="button" className="m-link" onClick={reloadEvents}><RefreshCw size={14} /> Actualizar</button>
        </div>
        <ErrorBox error={evs.error} />
        <table className="m-table">
          <thead><tr><th>Fecha</th><th>Evento</th><th>Entrega</th><th /></tr></thead>
          <tbody>
            {evs.data?.data.map((ev) => {
              const st = deliveryState(ev);
              return (
                <tr key={ev.id}>
                  <td>{fecha(ev.createdAt)}</td>
                  <td>
                    <button type="button" className="m-link" onClick={() => setOpenEv(openEv === ev.id ? null : ev.id)}>{EVENT_LABELS[ev.name] || ev.name}</button>
                    {openEv === ev.id && <pre className="m-mono m-pre">{JSON.stringify({ id: ev.id, event: ev.name, data: ev.data }, null, 2)}</pre>}
                  </td>
                  <td><span className={`m-badge m-${deliveryTone(st)}`}>{DELIVERY_LABELS[st]}</span>{ev.deliveries.total > 1 ? <span className="m-dim"> ×{ev.deliveries.total}</span> : null}</td>
                  <td>
                    {canAdmin && st === 'dead' && (
                      <button type="button" className="m-link" disabled={busy === ev.id} onClick={() => act(ev.id, () => api.redeliverEvent(ev.id), 'Reenvío encolado.')}>
                        <RefreshCw size={14} /> Reenviar
                      </button>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        {evs.data && evs.data.data.length === 0 && <p className="m-dim">Todavía no hay eventos.</p>}
      </section>
    </>
  );
}

export default function Comercio() {
  const { isAuthenticated, isLoading, apiBase, authHeaders, activeOrganization, openLoginModal, user } = useAuth();
  const [tab, setTab] = useState('resumen');
  const orgId = activeOrganization?.id;
  const role = activeOrganization?.my_role;
  const userId = user?.userId ?? user?.id;
  const api = useMemo(() => (orgId ? createMerchantApi({ apiBase, orgId, authHeaders }) : null), [apiBase, orgId, authHeaders]);

  if (isLoading) return <div className="m-wrap"><Loader2 className="spin" size={24} /></div>;
  if (!isAuthenticated) {
    return (
      <div className="m-wrap m-card">
        <h2>Cobros de tu empresa</h2>
        <p className="m-dim">Inicia sesión para gestionar los cobros de tu organización con BEZ-Pay.</p>
        <button type="button" className="m-btn" onClick={openLoginModal}>Iniciar sesión</button>
      </div>
    );
  }
  return (
    <div className="m-wrap">
      <div className="m-row m-head">
        <h2>Cobros de tu empresa</h2>
        <OrganizationBar />
      </div>
      {!api ? <p className="m-dim">Crea o elige una organización para empezar.</p> : (
        <>
          <nav className="m-tabs" role="tablist">
            {TABS.map(([k, label]) => (
              <button key={k} type="button" role="tab" aria-selected={tab === k} className={tab === k ? 'on' : ''} onClick={() => setTab(k)}>{label}</button>
            ))}
          </nav>
          {tab === 'resumen' && <Resumen api={api} canAdmin={['owner', 'admin'].includes(role)} />}
          {tab === 'pagos' && <Pagos api={api} canRefund={['owner', 'admin', 'financial'].includes(role)} />}
          {tab === 'enlaces' && <Enlaces api={api} canCreate={['owner', 'admin', 'financial', 'operator'].includes(role)} canCancel={['owner', 'admin', 'financial'].includes(role)} />}
          {tab === 'devoluciones' && <Devoluciones api={api} userId={userId} role={role} />}
          {tab === 'conciliacion' && (['owner', 'admin', 'financial', 'auditor'].includes(role)
            ? <Conciliacion api={api} canRun={['owner', 'admin', 'financial'].includes(role)} />
            : <p className="m-dim">Tu rol en esta organización no da acceso a la conciliación.</p>)}
          {tab === 'webhooks' && (['owner', 'admin', 'developer', 'financial', 'auditor'].includes(role)
            ? <Webhooks api={api} canAdmin={['owner', 'admin', 'developer'].includes(role)} />
            : <p className="m-dim">Tu rol en esta organización no da acceso a los webhooks.</p>)}
        </>
      )}
    </div>
  );
}
