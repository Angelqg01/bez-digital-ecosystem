'use strict';

/**
 * gasTank/fiatReconciliation — cuadra lo cobrado en euros (Stripe) con el gas patrocinado en cadena.
 *
 *   EUR cobrado (recargas Stripe) → créditos acreditados → créditos consumidos (cargos)
 *                                                       → POL realmente gastado por el EntryPoint
 *
 * informe({ desde, hasta, orgId })  cifras del periodo y anomalías del libro (solo base de datos)
 * contrastarCadena({ provider, … }) compara cada cargo con su UserOperationEvent en cadena
 *
 * Las cifras se calculan con BigInt (wei) y céntimos enteros; los euros se redondean al final.
 * Un cargo anterior a la migración 089 no tiene wei ni precio: se cuenta aparte como «sin datos».
 */

const { ethers } = require('ethers');
const db = require('../../db/pool');
const cfg = require('../../config/gas-tank');

const WEI = 10n ** 18n;
const EP_IFACE = new ethers.Interface([
    'event UserOperationEvent(bytes32 indexed userOpHash, address indexed sender, address indexed paymaster, uint256 nonce, bool success, uint256 actualGasCost, uint256 actualGasUsed)',
]);

const eur = (n) => Math.round(n * 100) / 100;

/** Coste en euros de `wei` a un precio de POL dado (número), sin pasar el wei por Number. */
function weiAEur(wei, polEur) {
    const micros = BigInt(Math.round(Number(polEur) * 1e6));
    return Number((BigInt(wei) * micros) / WEI) / 1e6;
}

function rango({ desde, hasta }) {
    const d = desde ? new Date(desde) : new Date(Date.now() - 30 * 86400000);
    const h = hasta ? new Date(hasta) : new Date();
    if (Number.isNaN(d.getTime()) || Number.isNaN(h.getTime()) || d >= h) throw Object.assign(new Error('Rango de fechas no válido'), { code: 'RANGO' });
    return { d, h };
}

/**
 * Agrega las filas del libro del periodo. Función pura: recibe filas, devuelve el informe.
 * filas: { kind, credits, amount_eur_cents, gas_cost_wei, pol_eur, fee_credits, tx_hash }
 */
function agregar(filas) {
    const r = {
        recargas: { n: 0, eurCobrado: 0, creditos: 0, sinImporte: 0 },
        otrosAbonos: { bonus: 0, adjustment: 0, refund: 0 },
        cargos: { n: 0, creditos: 0, creditosComision: 0, gasWei: 0n, costeGasEur: 0, ingresosGasEur: 0, sinDatosCadena: 0, sinTx: 0 },
    };
    let centimos = 0;
    for (const f of filas) {
        const c = Number(f.credits);
        if (f.kind === 'recharge') {
            r.recargas.n += 1;
            r.recargas.creditos += c;
            if (f.amount_eur_cents == null) r.recargas.sinImporte += 1;
            else centimos += Number(f.amount_eur_cents);
        } else if (f.kind === 'charge') {
            const cobrado = -c;
            const comision = Number(f.fee_credits || 0);
            r.cargos.n += 1;
            r.cargos.creditos += cobrado;
            r.cargos.creditosComision += comision;
            if (!f.tx_hash) r.cargos.sinTx += 1;
            if (f.gas_cost_wei == null || f.pol_eur == null) {
                r.cargos.sinDatosCadena += 1;
                continue;
            }
            r.cargos.gasWei += BigInt(f.gas_cost_wei);
            r.cargos.costeGasEur += weiAEur(f.gas_cost_wei, f.pol_eur);
            r.cargos.ingresosGasEur += (cobrado - comision) * cfg.EUR_PER_CREDIT;
        } else if (f.kind in r.otrosAbonos) {
            r.otrosAbonos[f.kind] += c;
        }
    }
    r.recargas.eurCobrado = centimos / 100;
    // Créditos sin euros detrás (bonos de paquete): crédito que BeZhas regala.
    r.recargas.creditosSinRespaldo = Math.max(0, r.recargas.creditos - Math.round(r.recargas.eurCobrado / cfg.EUR_PER_CREDIT));
    r.cargos.costeGasEur = eur(r.cargos.costeGasEur);
    r.cargos.ingresosGasEur = eur(r.cargos.ingresosGasEur);
    r.cargos.margenGasEur = eur(r.cargos.ingresosGasEur - r.cargos.costeGasEur);
    r.cargos.gasPol = ethers.formatEther(r.cargos.gasWei);
    r.cargos.gasWei = r.cargos.gasWei.toString();
    return r;
}

/** Saldo guardado frente a lo que dice el libro: saldo = Σ libro − Σ reservas abiertas. */
async function descuadresDeSaldo(orgId = null) {
    const { rows } = await db.query(
        `SELECT a.organization_id,
                a.balance_credits::bigint AS saldo,
                COALESCE((SELECT SUM(l.credits) FROM gas_tank_ledger l WHERE l.organization_id = a.organization_id), 0)::bigint AS libro,
                COALESCE((SELECT SUM(r.max_cost_credits) FROM gas_tank_reservations r
                           WHERE r.organization_id = a.organization_id AND r.status = 'reserved'), 0)::bigint AS reservado
           FROM gas_tank_accounts a
          WHERE ($1::uuid IS NULL OR a.organization_id = $1)`,
        [orgId],
    );
    return rows
        .map((r) => ({ orgId: r.organization_id, saldo: Number(r.saldo), esperado: Number(r.libro) - Number(r.reservado) }))
        .filter((r) => r.saldo !== r.esperado)
        .map((r) => ({ ...r, diferencia: r.saldo - r.esperado }));
}

async function informe({ desde, hasta, orgId = null } = {}) {
    const { d, h } = rango({ desde, hasta });
    const [{ rows: filas }, { rows: vencidas }, descuadres] = await Promise.all([
        db.query(
            `SELECT kind, credits, amount_eur_cents, gas_cost_wei, pol_eur, fee_credits, tx_hash
               FROM gas_tank_ledger
              WHERE created_at >= $1 AND created_at < $2 AND ($3::uuid IS NULL OR organization_id = $3)`,
            [d, h, orgId],
        ),
        db.query(
            `SELECT op_hash, organization_id, max_cost_credits, valid_until FROM gas_tank_reservations
              WHERE status = 'reserved' AND valid_until < NOW() - INTERVAL '1 hour'
                AND ($1::uuid IS NULL OR organization_id = $1)
              ORDER BY valid_until LIMIT 100`,
            [orgId],
        ),
        descuadresDeSaldo(orgId),
    ]);
    const cifras = agregar(filas);
    const anomalias = [];
    if (descuadres.length) anomalias.push({ code: 'saldo_descuadrado', n: descuadres.length, detalle: descuadres.slice(0, 20) });
    if (vencidas.length) anomalias.push({ code: 'reservas_vencidas_abiertas', n: vencidas.length });
    if (cifras.cargos.sinTx) anomalias.push({ code: 'cargos_sin_transaccion', n: cifras.cargos.sinTx });
    if (cifras.cargos.sinDatosCadena) anomalias.push({ code: 'cargos_sin_coste_real', n: cifras.cargos.sinDatosCadena });
    if (cifras.recargas.sinImporte) anomalias.push({ code: 'recargas_sin_importe_eur', n: cifras.recargas.sinImporte });
    if (cifras.cargos.n && cifras.cargos.margenGasEur < 0) anomalias.push({ code: 'margen_gas_negativo', eur: cifras.cargos.margenGasEur });
    return {
        periodo: { desde: d.toISOString(), hasta: h.toISOString() },
        orgId,
        eurPorCredito: cfg.EUR_PER_CREDIT,
        ...cifras,
        cuadra: anomalias.length === 0,
        anomalias,
    };
}

/**
 * Contraste con la cadena: para cada cargo del periodo con transacción, busca su
 * UserOperationEvent y compara el coste real con el anotado. Solo lectura.
 */
async function contrastarCadena({ provider, entryPoint, paymaster, desde, hasta, orgId = null, limite = 200 }) {
    const { d, h } = rango({ desde, hasta });
    const { rows } = await db.query(
        `SELECT op_hash, tx_hash, gas_cost_wei FROM gas_tank_ledger
          WHERE kind = 'charge' AND tx_hash IS NOT NULL AND created_at >= $1 AND created_at < $2
            AND ($3::uuid IS NULL OR organization_id = $3)
          ORDER BY created_at LIMIT $4`,
        [d, h, orgId, Math.min(Number(limite) || 200, 1000)],
    );
    const ep = String(entryPoint).toLowerCase();
    const pm = String(paymaster).toLowerCase();
    const diferencias = [];
    const recibos = new Map();
    for (const f of rows) {
        if (!recibos.has(f.tx_hash)) recibos.set(f.tx_hash, await provider.getTransactionReceipt(f.tx_hash));
        const recibo = recibos.get(f.tx_hash);
        if (!recibo) { diferencias.push({ opHash: f.op_hash, txHash: f.tx_hash, motivo: 'tx_no_encontrada' }); continue; }
        const eventos = (recibo.logs || [])
            .filter((l) => String(l.address).toLowerCase() === ep)
            .map((l) => { try { return EP_IFACE.parseLog(l); } catch { return null; } })
            .filter((e) => e && e.name === 'UserOperationEvent' && String(e.args.paymaster).toLowerCase() === pm);
        const costes = eventos.map((e) => e.args.actualGasCost.toString());
        if (!costes.length) diferencias.push({ opHash: f.op_hash, txHash: f.tx_hash, motivo: 'sin_evento_del_paymaster' });
        else if (f.gas_cost_wei != null && !costes.includes(String(f.gas_cost_wei))) {
            diferencias.push({ opHash: f.op_hash, txHash: f.tx_hash, motivo: 'coste_distinto', anotado: String(f.gas_cost_wei), enCadena: costes });
        }
    }
    return { revisados: rows.length, cuadra: diferencias.length === 0, diferencias };
}

module.exports = { informe, agregar, weiAEur, descuadresDeSaldo, contrastarCadena };
