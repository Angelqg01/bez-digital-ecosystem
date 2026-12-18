// Compra de BEZ y área de cliente de Pay: cálculo del presupuesto, estados del pedido, KYC y cliente
// de la API. Sin React: lo prueban los .test.mjs con node --test.

export const GATEWAY = '/api/gateway/v1';
/** Comisión de plataforma del Gateway (config/tokenomics.js): 2,5 % sobre el neto. */
export const PLATFORM_FEE = 0.025;

/**
 * Presupuesto de una compra: lo que se paga y los BEZ que se reciben, en la moneda del pedido.
 * `precioUsd` es el precio del BEZ en USD (oráculo); `cambio` es USD por 1 EUR (BCE).
 * Sin precio no se inventa la cantidad de BEZ: `recibes` es null.
 */
export function presupuesto({ importe, moneda = 'USD', precioUsd = null, cambio = null }) {
  const neto = parseFloat(importe);
  const valido = Number.isFinite(neto) && neto >= 1;
  const comision = valido ? Math.round(neto * PLATFORM_FEE * 100) / 100 : 0;
  const precioMoneda = moneda === 'EUR' ? (precioUsd && cambio ? precioUsd / cambio : null) : precioUsd;
  return {
    valido,
    neto: valido ? neto : 0,
    comision,
    total: valido ? Math.round((neto + comision) * 100) / 100 : 0,
    precioMoneda,
    recibes: valido && precioMoneda ? neto / precioMoneda : null,
    // El límite KYC se lleva en USD: un pedido en EUR se convierte con el cambio del BCE.
    totalUsd: !valido ? 0 : moneda === 'EUR' ? (cambio ? (neto + comision) * cambio : null) : neto + comision,
  };
}

export function mensajeError(e) {
  if (!e) return '';
  if (e.code === 'KYC_REQUIRED') {
    return 'Has alcanzado el límite de compra sin verificación de identidad (KYC). Completa el KYC para seguir comprando.';
  }
  if (e.code === 'USER_SESSION_REQUIRED') return 'Inicia sesión para ver tus pedidos.';
  if (e.status === 401 || (e.status === 403 && !e.code)) return 'Tu sesión ha caducado: vuelve a iniciar sesión.';
  if (e.status === 404) return 'No encontramos ese pedido en tu cuenta.';
  return e.message || 'No se pudo crear el pedido.';
}

/**
 * Etapa visible de un pedido de compra de BEZ.
 * La API guarda pending | completed | failed | expired | refunded; «completed» sin transacción es
 * «pagado, entrega en curso» y con transacción es «BEZ entregados».
 */
export function etapaPedido(o) {
  if (!o) return 'unknown';
  if (o.status === 'completed') return o.txHash ? 'delivered' : 'paid';
  if (['pending', 'failed', 'expired', 'refunded'].includes(o.status)) return o.status;
  return 'unknown';
}

export const ETAPA_LABELS = {
  pending: 'Pendiente de pago',
  paid: 'Pagado · entregando BEZ',
  delivered: 'BEZ entregados',
  failed: 'Fallido',
  expired: 'Caducado',
  refunded: 'Reembolsado',
  unknown: 'Sin confirmar',
};

export const ETAPA_TONO = {
  pending: 'warn', paid: 'warn', delivered: 'ok', failed: 'bad', expired: 'dim', refunded: 'dim', unknown: 'dim',
};

/** Pasos de la línea de tiempo del detalle: cuáles están hechos según la etapa. */
export function pasosPedido(etapa) {
  const orden = ['pending', 'paid', 'delivered'];
  const i = orden.indexOf(etapa);
  return [
    { id: 'pending', label: 'Pedido creado', hecho: true },
    { id: 'paid', label: 'Pago recibido', hecho: i >= 1 },
    { id: 'delivered', label: 'BEZ entregados en tu wallet', hecho: i >= 2 },
  ];
}

/** Se deja de consultar cuando ya no va a cambiar solo. */
export const esFinal = (etapa) => ['delivered', 'failed', 'expired', 'refunded'].includes(etapa);

export function polygonscanTx(hash) {
  return /^0x[0-9a-fA-F]{64}$/.test(String(hash || '')) ? `https://polygonscan.com/tx/${hash}` : null;
}

/** Importe del pedido en su moneda: los SEPA en EUR traen amountEUR. */
export function importePedido(o) {
  if (o?.amountEUR != null) return { valor: Number(o.amountEUR), moneda: 'EUR' };
  return { valor: Number(o?.amountUSD || 0), moneda: 'USD' };
}

/**
 * Aviso de KYC antes de pagar. `kyc` es la respuesta de /kyc/status/me.
 * excede: el pedido supera lo que queda sin verificar (la API lo rechazaría con KYC_REQUIRED).
 */
export function avisoKyc(kyc, totalUsd) {
  if (!kyc) return null;
  if (kyc.limitUSD == null) return { nivel: kyc.level, sinLimite: true, excede: false, quedaUsd: null };
  const quedaUsd = Math.max(Number(kyc.remainingUSD ?? 0), 0);
  return {
    nivel: kyc.level,
    sinLimite: false,
    limiteUsd: Number(kyc.limitUSD),
    quedaUsd,
    excede: typeof totalUsd === 'number' && totalUsd > quedaUsd,
  };
}

/**
 * Cliente del área de cliente. `authHeaders` da la sesión (JWT) de la persona.
 * @param {{ apiBase: string, authHeaders: () => object, fetchImpl?: typeof fetch }} cfg
 */
export function createPedidosApi({ apiBase = '', authHeaders = () => ({}), fetchImpl = globalThis.fetch }) {
  async function call(path) {
    const res = await fetchImpl(`${apiBase}${GATEWAY}${path}`, { headers: { ...authHeaders() } });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const err = new Error(data.error || data.message || `Error ${res.status}`);
      err.code = data.code;
      err.status = res.status;
      throw err;
    }
    return data;
  }
  return {
    mios: ({ status, before, limit } = {}) => {
      const q = new URLSearchParams();
      if (status) q.set('status', status);
      if (before) q.set('before', String(before));
      if (limit) q.set('limit', String(limit));
      const s = q.toString();
      return call(`/payments/mine${s ? `?${s}` : ''}`);
    },
    pedido: (id) => {
      if (!/^[1-9]\d{0,15}$/.test(String(id ?? ''))) {
        const err = new Error('Pedido no válido');
        err.status = 404;
        return Promise.reject(err);
      }
      return call(`/payments/${id}`).then((d) => d.payment);
    },
    kyc: () => call('/kyc/status/me'),
  };
}
