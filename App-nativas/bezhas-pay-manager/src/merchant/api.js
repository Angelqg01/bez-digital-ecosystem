// Cliente de la API de BEZ-Pay para comercios (/api/organizations/:orgId/bezpay/…).
// Sin React: recibe fetch y las cabeceras de sesión, así se prueba con node --test.

export class BezPayApiError extends Error {
  constructor(message, { status, code, retryable, correlationId } = {}) {
    super(message);
    this.name = 'BezPayApiError';
    this.status = status;
    this.code = code;
    this.retryable = Boolean(retryable);
    this.correlationId = correlationId;
  }
}

export function idempotencyKey(prefix = 'pm') {
  const r = globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  return `${prefix}-${r.replace(/[^A-Za-z0-9_-]/g, '')}`.slice(0, 100);
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function qs(params = {}) {
  const u = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null && v !== '') u.set(k, String(v));
  const s = u.toString();
  return s ? `?${s}` : '';
}

/**
 * @param {{ apiBase: string, orgId: string, authHeaders: () => object, fetchImpl?: typeof fetch }} cfg
 */
export function createMerchantApi({ apiBase = '', orgId, authHeaders = () => ({}), fetchImpl = globalThis.fetch }) {
  if (!UUID_RE.test(String(orgId || ''))) throw new Error('organización inválida');
  const root = `${apiBase}/api/organizations/${orgId}/bezpay`;

  async function call(path, { method = 'GET', body, headers } = {}) {
    const res = await fetchImpl(`${root}${path}`, {
      method,
      headers: { ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...authHeaders(), ...headers },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new BezPayApiError(data.message || data.error || `Error ${res.status}`, {
        status: res.status, code: data.code, retryable: data.retryable, correlationId: data.correlation_id,
      });
    }
    return { ...data, httpStatus: res.status };
  }

  const id = (v) => {
    if (!UUID_RE.test(String(v || ''))) throw new BezPayApiError('Identificador inválido', { status: 400, code: 'invalid_id' });
    return encodeURIComponent(v);
  };

  const hookId = (v) => {
    if (!/^[1-9]\d{0,17}$/.test(String(v ?? ''))) throw new BezPayApiError('Identificador inválido', { status: 400, code: 'invalid_id' });
    return String(v);
  };
  const eventRef = (v) => {
    if (!/^bzev_[1-9]\d{0,17}$/.test(String(v ?? ''))) throw new BezPayApiError('Identificador inválido', { status: 400, code: 'invalid_id' });
    return String(v);
  };

  return {
    merchantAccount: async () => call('/merchant-account'),
    startOnboarding: async () => call('/merchant-account/onboarding', { method: 'POST' }),
    balances: async () => call('/ledger/balances'),
    transactions: async ({ limit, cursor, status } = {}) => call(`/transactions${qs({ limit, cursor, status })}`),
    timeline: async (intentId) => call(`/payment-intents/${id(intentId)}/timeline`),
    ledgerOf: async (intentId) => call(`/payment-intents/${id(intentId)}/ledger`),
    refresh: async (intentId) => call(`/payment-intents/${id(intentId)}/refresh`, { method: 'POST' }),
    requestRefund: async (intentId, { amountMinor, reason }, key = idempotencyKey('ref')) =>
      call(`/payment-intents/${id(intentId)}/refunds`, { method: 'POST', body: { amountMinor, reason }, headers: { 'Idempotency-Key': key } }),
    refunds: async ({ status, paymentIntentId } = {}) => call(`/refunds${qs({ status, paymentIntentId })}`),
    approveRefund: async (refundId, note) => call(`/refunds/${id(refundId)}/approve`, { method: 'POST', body: { note } }),
    rejectRefund: async (refundId, note) => call(`/refunds/${id(refundId)}/reject`, { method: 'POST', body: { note } }),
    links: async ({ limit, cursor } = {}) => call(`/payment-links${qs({ limit, cursor })}`),
    createLink: async (input) => call('/payment-links', { method: 'POST', body: input }),
    cancelLink: async (linkId) => call(`/payment-links/${id(linkId)}/cancel`, { method: 'POST' }),
    activateLink: async (linkId) => call(`/payment-links/${id(linkId)}/activate`, { method: 'POST' }),
    reconAlerts: async () => call('/reconciliation/alerts'),
    reconRuns: async ({ limit } = {}) => call(`/reconciliation/runs${qs({ limit })}`),
    runReconciliation: async ({ windowDays } = {}, key = idempotencyKey('rec')) =>
      call('/reconciliation/runs', { method: 'POST', body: { windowDays }, headers: { 'Idempotency-Key': key } }),
    reconItems: async ({ filter, limit, cursor } = {}) => call(`/reconciliation/items${qs({ filter, limit, cursor })}`),
    resolveItem: async (itemId, note) => call(`/reconciliation/items/${id(itemId)}/resolve`, { method: 'POST', body: { note } }),
    settlements: async ({ limit, cursor } = {}) => call(`/settlements${qs({ limit, cursor })}`),
    settlement: async (settlementId) => call(`/settlements/${id(settlementId)}`),
    // Webhooks salientes (Fase 7). Los ids de webhook son enteros y los de evento «bzev_<n>».
    webhooks: async () => call('/webhooks'),
    createWebhook: async ({ url, events, appId }) => call('/webhooks', { method: 'POST', body: { url, events, appId } }),
    disableWebhook: async (webhookId) => call(`/webhooks/${hookId(webhookId)}/disable`, { method: 'POST' }),
    testWebhook: async (webhookId) => call(`/webhooks/${hookId(webhookId)}/test`, { method: 'POST' }),
    events: async ({ limit, name } = {}) => call(`/events${qs({ limit, name })}`),
    redeliverEvent: async (eventId) => call(`/events/${eventRef(eventId)}/redeliver`, { method: 'POST' }),
  };
}

export function errorMessage(e) {
  if (!e) return '';
  if (e.status === 401) return 'Tu sesión ha caducado: vuelve a iniciar sesión.';
  if (e.status === 403 && e.code === 'self_approval') return 'La devolución la tiene que aprobar otra persona, no quien la pidió.';
  if (e.status === 403) return 'Tu rol en esta organización no permite esta acción.';
  if (e.code === 'merchant_not_ready') return 'Primero hay que activar la cuenta de cobro (pestaña Resumen).';
  if (e.code === 'not_draft') return 'El enlace ya no es un borrador.';
  if (e.code === 'reconciliation_running') return 'Ya hay una conciliación en marcha; espera a que termine.';
  if (e.code === 'destination_not_allowed') return 'La URL no es válida: tiene que ser una dirección pública (no localhost ni redes privadas).';
  if (e.code === 'invalid_url') return 'La URL del webhook tiene que empezar por https://';
  if (e.code === 'no_app') return 'La organización no tiene ninguna api-key: créala en BeZhas para poder recibir webhooks.';
  if (e.code === 'webhook_disabled') return 'El webhook está desactivado.';
  if (e.code === 'kyb_required') return 'La organización tiene que completar la verificación de empresa (KYB) en BeZhas.';
  return e.message || 'Error inesperado.';
}
