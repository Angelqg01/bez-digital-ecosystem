// Formato e importes del panel del comercio de BEZ-Pay. Sin React: lo prueban los .test.mjs.
//
// La API trabaja SIEMPRE en unidades menores enteras (céntimos). Aquí se convierte
// lo que escribe la persona («25,99») a 2599 sin pasar por float.

export const CURRENCIES = ['EUR', 'USD', 'GBP', 'CHF', 'SEK', 'DKK', 'NOK', 'PLN'];

export function formatMinor(amountMinor, currency = 'EUR') {
  const n = Number(amountMinor);
  if (!Number.isFinite(n)) return '—';
  try {
    return new Intl.NumberFormat('es-ES', { style: 'currency', currency }).format(n / 100);
  } catch {
    return `${(n / 100).toFixed(2)} ${currency}`;
  }
}

/**
 * «25,99», «25.99», «1.234,5», «25» → unidades menores (2 decimales). null si no es válido.
 * El último separador con 1-2 dígitos detrás es el decimal; los demás son de miles.
 */
export function parseToMinor(text) {
  const s = String(text ?? '').trim().replace(/\s/g, '');
  if (!/^\d[\d.,]*$/.test(s)) return null;
  const m = s.match(/^(.*?)(?:[.,](\d{1,2}))?$/);
  const intPart = m[1].replace(/[.,]/g, '');
  if (!/^\d+$/.test(intPart)) return null;
  // Separadores de miles mal colocados («1,2,3») o más de 2 decimales: inválido.
  if (/[.,]/.test(m[1]) && !/^\d{1,3}([.,]\d{3})+$/.test(m[1])) return null;
  const dec = (m[2] || '').padEnd(2, '0');
  const minor = Number(intPart) * 100 + Number(dec);
  return Number.isSafeInteger(minor) && minor > 0 ? minor : null;
}

export const STATUS_LABELS = {
  created: 'Creado',
  requires_action: 'Pendiente de pago',
  processing: 'En proceso',
  authorized: 'Autorizado',
  succeeded: 'Cobrado',
  failed: 'Fallido',
  cancelled: 'Cancelado',
  expired: 'Caducado',
  partially_refunded: 'Devuelto en parte',
  refunded: 'Devuelto',
  disputed: 'En disputa',
  unknown: 'Sin confirmar',
};

export const REFUND_LABELS = {
  pending_approval: 'Esperando aprobación',
  rejected: 'Rechazada',
  requested: 'Enviando',
  pending: 'En curso',
  succeeded: 'Devuelta',
  failed: 'Fallida',
  cancelled: 'Cancelada',
  unknown: 'Sin confirmar',
};

export const LINK_LABELS = { draft: 'Borrador', active: 'Activo', cancelled: 'Desactivado', expired: 'Caducado', completed: 'Completado' };

export const ACCOUNT_LABELS = {
  psp_receivable: 'Cobrado pendiente de liquidar',
  sales: 'Ventas',
  platform_fee: 'Comisión BeZhas',
  psp_fees: 'Comisiones del proveedor',
  refunds: 'Devoluciones',
  disputes: 'Retenido por disputas',
  settled: 'Liquidado al banco',
};

/** Tono del estado de un enlace: un borrador no cobra hasta que alguien lo activa. */
export function linkTone(state) {
  if (state === 'active') return 'succeeded';
  if (state === 'draft') return 'pending_approval';
  return 'cancelled';
}

export const RECON_LABELS = { matched: 'Cuadra', exception: 'Excepción', external: 'Fuera de BEZ-Pay' };

export const EXCEPTION_LABELS = {
  amount_mismatch: 'Importe distinto',
  application_fee_mismatch: 'Comisión BeZhas distinta',
  currency_mismatch: 'Moneda distinta',
  state_mismatch: 'Estado distinto',
  payout_total_mismatch: 'Liquidación descuadrada',
  payout_failed: 'Liquidación fallida',
};

export const CATEGORY_LABELS = {
  charge: 'Cobro', refund: 'Devolución', dispute: 'Disputa', dispute_reversal: 'Disputa ganada',
  payout: 'Liquidación', fee: 'Comisión', other: 'Otro',
};

export const PAYOUT_LABELS = { pending: 'Pendiente', in_transit: 'En camino', paid: 'Pagada', failed: 'Fallida', canceled: 'Cancelada' };

export const RUN_LABELS = { running: 'En marcha', completed: 'Completada', failed: 'Fallida' };

/** Orden de las alertas en el panel: primero lo grave. */
export function sortAlerts(alerts = []) {
  const rank = { high: 0, medium: 1, low: 2 };
  return [...alerts].sort((a, b) => (rank[a.severity] ?? 3) - (rank[b.severity] ?? 3));
}

/** Una liquidación cuadra si lo que el PSP envía al banco es la suma de sus movimientos. */
export function settlementBalanced(s) {
  if (!s || s.linesNetMinor === null || s.linesNetMinor === undefined) return null;
  return Number(s.linesNetMinor) === Number(s.amountMinor);
}

export function statusTone(status) {
  if (['succeeded', 'partially_refunded', 'matched', 'paid', 'completed'].includes(status)) return 'ok';
  if (['failed', 'cancelled', 'canceled', 'expired', 'disputed', 'rejected', 'exception'].includes(status)) return 'bad';
  if (['refunded', 'unknown', 'pending_approval', 'running'].includes(status)) return 'warn';
  return 'dim';
}

/**
 * Lo que aún se puede devolver de un pago: cobrado − devuelto − devoluciones en curso.
 * Es orientativo; la API vuelve a comprobarlo con el pago bloqueado.
 */
export function refundableMinor(intent, refunds = []) {
  if (!intent || !['succeeded', 'partially_refunded'].includes(intent.status)) return 0;
  const busy = refunds
    .filter((r) => ['pending_approval', 'requested', 'pending', 'unknown'].includes(r.status))
    .reduce((s, r) => s + Number(r.amountMinor || 0), 0);
  return Math.max(Number(intent.amountMinor) - Number(intent.amountRefundedMinor || 0) - busy, 0);
}

/** ¿Puede este usuario decidir esta devolución? Nunca quien la pidió. */
export function canDecideRefund(refund, userId, role) {
  return refund?.status === 'pending_approval'
    && ['owner', 'admin', 'financial'].includes(role)
    && String(refund.requestedBy) !== String(userId);
}

/**
 * Saldos contables agrupados por moneda, en el orden del plan de cuentas.
 * Es un REGISTRO CONTABLE: el panel nunca lo presenta como saldo disponible.
 */
export function groupBalances(accounts = []) {
  const order = Object.keys(ACCOUNT_LABELS);
  const byCur = {};
  for (const a of accounts) (byCur[a.currency] ||= []).push(a);
  return Object.entries(byCur)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([currency, list]) => ({
      currency,
      accounts: list.slice().sort((x, y) => order.indexOf(x.code) - order.indexOf(y.code)),
    }));
}

// --- Webhooks salientes (Fase 7) ---------------------------------------------------------

export const EVENT_LABELS = {
  'bezpay.*': 'Todos los eventos de BEZ-Pay',
  'bezpay.payment.*': 'Todos los de pagos',
  'bezpay.refund.*': 'Todos los de devoluciones',
  'bezpay.settlement.*': 'Todos los de liquidaciones',
  'bezpay.payment.succeeded': 'Pago cobrado',
  'bezpay.payment.failed': 'Pago fallido',
  'bezpay.payment.expired': 'Pago caducado',
  'bezpay.payment.cancelled': 'Pago cancelado',
  'bezpay.payment.refunded': 'Pago devuelto (total o en parte)',
  'bezpay.payment.disputed': 'Pago en disputa',
  'bezpay.refund.pending_approval': 'Devolución esperando aprobación',
  'bezpay.refund.succeeded': 'Devolución hecha',
  'bezpay.refund.failed': 'Devolución fallida',
  'bezpay.refund.rejected': 'Devolución rechazada',
  'bezpay.settlement.paid': 'Liquidación pagada',
  'bezpay.settlement.failed': 'Liquidación fallida',
  'bezpay.reconciliation.exception': 'Excepción de conciliación',
  'bezpay.test': 'Prueba',
};

/** Estado de entrega de un evento a partir de sus contadores. */
export function deliveryState(ev) {
  const d = ev?.deliveries || {};
  if (!ev?.dispatchedAt) return 'queued';
  if (!d.total) return 'no_hooks';
  if (d.dead > 0) return 'dead';
  if (d.pending > 0) return 'pending';
  return 'delivered';
}

export const DELIVERY_LABELS = {
  queued: 'En cola',
  no_hooks: 'Sin webhooks',
  dead: 'Fallido',
  pending: 'Enviando',
  delivered: 'Entregado',
};

export function deliveryTone(state) {
  if (state === 'delivered') return 'ok';
  if (state === 'dead') return 'bad';
  if (state === 'pending' || state === 'queued') return 'warn';
  return 'dim';
}

/** Lo que se envía al crear: comodín solo si está marcado, si no la lista concreta (vacía = todos). */
export function selectedEvents(all, picked) {
  if (picked.includes('bezpay.*')) return ['bezpay.*'];
  return all.filter((e) => picked.includes(e));
}
