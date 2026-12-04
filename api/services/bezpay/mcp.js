'use strict';

/**
 * BEZ-Pay para agentes por MCP (Fase 5).
 *
 * LA ORGANIZACIÓN SALE SIEMPRE DE LA API-KEY, nunca de un argumento: la api-key cuelga
 * de una empresa (app_registry.enterprise_id) y esa empresa es una organización
 * (organizations.legacy_enterprise_id). Si no hay exactamente una, no se opera.
 *
 * Lo que un agente puede hacer:
 *   - leer: estado de un pago, movimientos, conciliación y liquidaciones;
 *   - preparar: un enlace de pago en BORRADOR (no cobra hasta que una persona lo
 *     activa) y una solicitud de devolución que espera SIEMPRE la aprobación de una
 *     persona, sea cual sea el importe.
 * Nada aquí cobra, devuelve ni mueve dinero por sí mismo.
 *
 * Lo que devuelve va al contexto del modelo de otra empresa: sólo campos necesarios,
 * sin URLs de checkout de pagos ajenos al enlace que se acaba de preparar.
 */

const db = require('../../db/pool');
const { BezPayError } = require('./errors');
const idem = require('./idempotency');
const intents = require('./intents');
const paymentLinks = require('./paymentLinks');
const refunds = require('./refunds');
const reconciliation = require('./reconciliation');

/** Organización de una api-key (o del agente de esa api-key). */
async function organizationForApp(app) {
    const enterpriseId = app && app.enterpriseId;
    if (!enterpriseId) {
        throw new BezPayError('organization_not_linked', 'Esta api-key no está vinculada a ninguna organización de BEZ-Pay.', { status: 403 });
    }
    const { rows } = await db.query(
        'SELECT id FROM organizations WHERE legacy_enterprise_id = $1 ORDER BY created_at LIMIT 2',
        [enterpriseId]
    );
    if (rows.length !== 1) {
        throw new BezPayError('organization_not_linked', 'Esta api-key no está vinculada a una única organización de BEZ-Pay.', { status: 403 });
    }
    return rows[0].id;
}

/** Quién figura como autor de lo que prepara un agente: nunca una persona. */
const actorOf = (app) => `mcp:${app.id}`;

const pago = (p) => ({
    id: p.id,
    estado: p.status,
    importeMinor: p.amountMinor,
    moneda: p.currency,
    devueltoMinor: p.amountRefundedMinor,
    referenciaPedido: p.orderRef,
    descripcion: p.description,
    enlaceDePago: p.paymentLinkId,
    metodo: p.method,
    codigoFallo: p.failureCode,
    creado: p.createdAt,
    actualizado: p.updatedAt,
});

async function getPaymentStatus({ app, id }) {
    const organizationId = await organizationForApp(app);
    return { pago: pago(await intents.getIntent({ organizationId, intentId: id })) };
}

async function listTransactions({ app, estado, limite, cursor }) {
    const organizationId = await organizationForApp(app);
    const r = await intents.listTransactions({ organizationId, status: estado, limit: limite || 25, cursor });
    return { pagos: r.data.map(pago), siguienteCursor: r.nextCursor };
}

async function reconciliationStatus({ app }) {
    const organizationId = await organizationForApp(app);
    const [alerts, runs, open] = await Promise.all([
        reconciliation.alerts(organizationId),
        reconciliation.listRuns({ organizationId, limit: 3 }),
        reconciliation.listItems({ organizationId, filter: 'open', limit: 20 }),
    ]);
    return {
        alertas: alerts.data,
        ultimasEjecuciones: runs.data.map((r) => ({
            estado: r.status, inicio: r.startedAt, fin: r.finishedAt, movimientos: r.itemsTotal,
            excepciones: r.itemsExceptions, liquidaciones: r.payoutsTotal, error: r.error,
        })),
        excepcionesAbiertas: open.data.map((i) => ({
            id: i.id, tipo: i.category, codigo: i.exceptionCode, detalle: i.exceptionDetail,
            netoMinor: i.netMinor, moneda: i.currency, fecha: i.occurredAt, pago: i.paymentIntentId,
        })),
        nota: 'Resolver una excepción lo hace una persona en el panel de BEZ-Pay; este agente no puede.',
    };
}

async function listSettlements({ app, limite }) {
    const organizationId = await organizationForApp(app);
    const r = await reconciliation.listSettlements({ organizationId, limit: limite || 25 });
    return {
        liquidaciones: r.data.map((s) => ({
            id: s.id, estado: s.status, importeMinor: s.amountMinor, moneda: s.currency, llegada: s.arrivalDate,
            cuadra: s.linesNetMinor === null ? null : s.linesNetMinor === s.amountMinor, deBezPayMinor: s.bezpayNetMinor,
        })),
    };
}

async function createPaymentLinkDraft({ app, args }) {
    const organizationId = await organizationForApp(app);
    const out = await paymentLinks.createLink({
        organizationId,
        userId: actorOf(app),
        draft: true,
        via: 'mcp',
        input: {
            amountMinor: args.importe_minor,
            currency: args.moneda,
            description: args.descripcion,
            orderRef: args.referencia_pedido,
            maxUses: args.usos_maximos,
            expiresInHours: args.caduca_en_horas,
        },
    });
    return {
        enlace: {
            id: out.paymentLink.id, estado: out.paymentLink.state, importeMinor: out.paymentLink.amountMinor,
            moneda: out.paymentLink.currency, descripcion: out.paymentLink.description, caduca: out.paymentLink.expiresAt,
        },
        url: out.url,
        siguientePaso: 'Es un BORRADOR: no admite pagos hasta que una persona de la organización lo active en el panel '
            + 'de BEZ-Pay (Cobros de empresa → Enlaces de pago). No lo envíes al cliente como si ya funcionara.',
    };
}

async function prepareRefund({ app, args }) {
    const organizationId = await organizationForApp(app);
    // Misma clave → misma solicitud, nunca otra (tabla de idempotencia de la API).
    const scope = {
        organizationId,
        endpoint: `mcp.refund:${app.id}`,
        key: idem.validateKey(args.clave_idempotencia),
        requestHash: idem.hashRequest({ pago: args.pago, importe: args.importe_minor, motivo: args.motivo }),
    };
    const prior = await idem.begin(scope, db.query);
    let refund;
    if (prior.state === 'replay') {
        refund = { ...prior.body, idempotente: true };
    } else {
        try {
            refund = await refunds.requestRefund({
                organizationId,
                userId: actorOf(app),
                intentId: args.pago,
                forceApproval: true,
                input: { amountMinor: args.importe_minor, reason: args.motivo },
            });
        } catch (err) {
            await idem.abandon(scope, db.query).catch(() => {});
            throw err;
        }
        await idem.complete(scope, 201, refund, db.query);
    }
    return {
        devolucion: {
            id: refund.id, estado: refund.status, importeMinor: refund.amountMinor, moneda: refund.currency,
            pago: refund.paymentIntentId, idempotente: Boolean(refund.idempotente),
        },
        siguientePaso: 'Solicitud creada. NO se ha devuelto nada: una persona con rol financiero tiene que aprobarla en el '
            + 'panel de BEZ-Pay (Cobros de empresa → Devoluciones). Consulta el estado con bezpay_get_payment_status.',
    };
}

module.exports = {
    organizationForApp, actorOf,
    getPaymentStatus, listTransactions, reconciliationStatus, listSettlements, createPaymentLinkDraft, prepareRefund,
};
