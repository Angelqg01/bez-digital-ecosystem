'use strict';

/**
 * Enlaces de pago de BEZ-Pay (Fase 3).
 *
 * Un enlace es una URL pública (`/c/bzl_…`) que permite pagar UN importe fijo a UN
 * comercio. El token es aleatorio (256 bits) y sólo se guarda su SHA-256: se muestra
 * una vez, al crearlo. Quien abre el enlace no inicia sesión; cada pago crea su propia
 * intención con el mismo núcleo que la API (idempotencia, 'unknown', libro).
 *
 * Usos: `max_uses` cuenta pagos cobrados MÁS sesiones aún abiertas, bajo bloqueo de la
 * fila del enlace. Así un enlace de un solo uso no puede cobrarse dos veces aunque dos
 * personas lo abran a la vez; si una sesión caduca sin pagar, la plaza se libera.
 */

const crypto = require('crypto');
const db = require('../../db/pool');
const { BezPayError } = require('./errors');
const { normalizeCurrency, validateAmountMinor } = require('./money');
const intents = require('./intents');
const sm = require('./stateMachine');

const TOKEN_RE = /^bzl_[A-Za-z0-9_-]{43}$/;
const MAX_OPEN_PER_LINK = Number(process.env.BEZPAY_LINK_MAX_OPEN) || 25;
const publicUrl = () => String(process.env.BEZPAY_PUBLIC_URL || 'https://pay.bezhas.com').replace(/\/+$/, '');

const hashToken = (token) => crypto.createHash('sha256').update(String(token)).digest('hex');
const linkUrl = (token) => `${publicUrl()}/c/${token}`;
const PAID_SQL = `(${sm.PAID.map((s) => `'${s}'`).join(', ')})`;
// Una sesión 'created'/'requires_action' ya caducada no ocupa plaza aunque el barrido aún no la haya cerrado.
const OPEN_SQL = `(status IN ('processing', 'authorized', 'unknown')
                  OR (status IN ('created', 'requires_action') AND (expires_at IS NULL OR expires_at > NOW())))`;

function linkState(row, usage) {
    if (row.status === 'cancelled') return 'cancelled';
    if (row.status === 'draft') return 'draft';
    if (row.expires_at && new Date(row.expires_at).getTime() <= Date.now()) return 'expired';
    if (row.max_uses && usage.paid >= row.max_uses) return 'completed';
    return 'active';
}

function publicLink(row, usage = { paid: 0, open: 0 }) {
    return {
        id: row.id,
        object: 'payment_link',
        state: linkState(row, usage),
        amountMinor: Number(row.amount_minor),
        currency: row.currency,
        description: row.description,
        orderRef: row.order_ref,
        maxUses: row.max_uses,
        paidCount: usage.paid,
        openCount: usage.open,
        tokenHint: row.token_hint,
        expiresAt: row.expires_at,
        createdBy: row.created_by,
        createdVia: row.created_via || 'panel',
        activatedBy: row.activated_by || null,
        activatedAt: row.activated_at || null,
        createdAt: row.created_at,
        cancelledAt: row.cancelled_at,
    };
}

async function usageOf(linkId, query = db.query) {
    const { rows } = await query(
        `SELECT COUNT(*) FILTER (WHERE status IN ${PAID_SQL})::int AS paid,
                COUNT(*) FILTER (WHERE ${OPEN_SQL})::int AS open
         FROM bezpay_payment_intents WHERE payment_link_id = $1`,
        [linkId]
    );
    return rows[0];
}

/**
 * Crea un enlace. Con `draft: true` (lo que hace el MCP) nace en 'draft': la URL ya
 * existe pero no admite pagos hasta que una persona lo activa (activateLink).
 */
async function createLink({ organizationId, userId, input = {}, draft = false, via = 'panel' }) {
    const amountMinor = validateAmountMinor(input.amountMinor);
    const currency = normalizeCurrency(input.currency);
    const description = input.description ? String(input.description).slice(0, 300) : null;
    const orderRef = input.orderRef ? String(input.orderRef).slice(0, 120) : null;
    let maxUses = null;
    if (input.maxUses !== undefined && input.maxUses !== null && input.maxUses !== '') {
        maxUses = Number(input.maxUses);
        if (!Number.isSafeInteger(maxUses) || maxUses < 1 || maxUses > 100000) {
            throw new BezPayError('invalid_max_uses', 'maxUses debe ser un entero entre 1 y 100000', { status: 422 });
        }
    }
    let expiresAt = null;
    if (input.expiresInHours !== undefined && input.expiresInHours !== null && input.expiresInHours !== '') {
        const h = Number(input.expiresInHours);
        if (!Number.isFinite(h) || h < 1 || h > 24 * 365) {
            throw new BezPayError('invalid_expiry', 'expiresInHours debe estar entre 1 y 8760', { status: 422 });
        }
        expiresAt = new Date(Date.now() + h * 3600 * 1000);
    }
    const { rows: acc } = await db.query(
        `SELECT 1 FROM bezpay_merchant_accounts WHERE organization_id = $1 AND status = 'active' AND charges_enabled = TRUE LIMIT 1`,
        [organizationId]
    );
    if (!acc.length) throw new BezPayError('merchant_not_ready', 'La organización no tiene una cuenta de cobro activa en BEZ-Pay', { status: 409 });

    const token = `bzl_${crypto.randomBytes(32).toString('base64url')}`;
    const { rows } = await db.query(
        `INSERT INTO bezpay_payment_links
             (organization_id, token_hash, token_hint, amount_minor, currency, description, order_ref, max_uses, expires_at, created_by,
              status, created_via)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
         RETURNING *`,
        [organizationId, hashToken(token), token.slice(-6), amountMinor, currency, description, orderRef, maxUses, expiresAt,
            userId ? String(userId) : null, draft ? 'draft' : 'active', via]
    );
    // La URL completa sólo se devuelve aquí: en la base queda el hash.
    return { paymentLink: publicLink(rows[0]), url: linkUrl(token) };
}

async function listLinks({ organizationId, limit = 25, cursor }) {
    const lim = Math.min(Math.max(Number(limit) || 25, 1), 100);
    const params = [organizationId];
    let where = 'l.organization_id = $1';
    if (cursor) {
        const c = intents.decodeCursor(cursor);
        params.push(c.ts, c.id);
        where += ` AND (l.created_at, l.id) < ($2::timestamptz, $3::uuid)`;
    }
    params.push(lim + 1);
    const { rows } = await db.query(
        `SELECT l.*,
                (SELECT COUNT(*) FROM bezpay_payment_intents i WHERE i.payment_link_id = l.id AND i.status IN ${PAID_SQL})::int AS u_paid,
                (SELECT COUNT(*) FROM bezpay_payment_intents i WHERE i.payment_link_id = l.id AND ${OPEN_SQL.replace(/status/g, 'i.status').replace(/expires_at/g, 'i.expires_at')})::int AS u_open
         FROM bezpay_payment_links l
         WHERE ${where}
         ORDER BY l.created_at DESC, l.id DESC
         LIMIT $${params.length}`,
        params
    );
    const page = rows.slice(0, lim);
    return {
        data: page.map((r) => publicLink(r, { paid: r.u_paid, open: r.u_open })),
        nextCursor: rows.length > lim ? intents.encodeCursor(page[page.length - 1]) : null,
    };
}

async function cancelLink({ organizationId, linkId, userId }) {
    const { rows } = await db.query(
        `UPDATE bezpay_payment_links
         SET status = 'cancelled', cancelled_by = COALESCE(cancelled_by, $3), cancelled_at = COALESCE(cancelled_at, NOW()), updated_at = NOW()
         WHERE id = $1 AND organization_id = $2
         RETURNING *`,
        [linkId, organizationId, userId ? String(userId) : null]
    );
    if (!rows.length) throw new BezPayError('not_found', 'Enlace de pago no encontrado', { status: 404 });
    return publicLink(rows[0], await usageOf(rows[0].id));
}

/** Una persona de la organización activa un borrador (p. ej. preparado por un agente). */
async function activateLink({ organizationId, linkId, userId }) {
    const { rows } = await db.query(
        `UPDATE bezpay_payment_links
         SET status = 'active', activated_by = $3, activated_at = NOW(), updated_at = NOW()
         WHERE id = $1 AND organization_id = $2 AND status = 'draft'
         RETURNING *`,
        [linkId, organizationId, String(userId)]
    );
    if (!rows.length) {
        const { rows: ex } = await db.query('SELECT status FROM bezpay_payment_links WHERE id = $1 AND organization_id = $2', [linkId, organizationId]);
        if (!ex.length) throw new BezPayError('not_found', 'Enlace de pago no encontrado', { status: 404 });
        throw new BezPayError('not_draft', `El enlace no es un borrador (${ex[0].status})`, { status: 409 });
    }
    return publicLink(rows[0], await usageOf(rows[0].id));
}

async function findByToken(token) {
    if (!TOKEN_RE.test(String(token || ''))) return null;
    const { rows } = await db.query(
        `SELECT l.*, o.name AS org_name FROM bezpay_payment_links l
         JOIN organizations o ON o.id = l.organization_id
         WHERE l.token_hash = $1`,
        [hashToken(token)]
    );
    return rows[0] || null;
}

const notFound = () => new BezPayError('not_found', 'Enlace de pago no encontrado', { status: 404 });

/** Lo que ve el pagador: importe, comercio y si se puede pagar. Nada interno. */
async function getPublicLink(token) {
    const row = await findByToken(token);
    if (!row) throw notFound();
    const usage = await usageOf(row.id);
    const link = publicLink(row, usage);
    return {
        merchantName: row.org_name,
        state: link.state,
        amountMinor: link.amountMinor,
        currency: link.currency,
        description: link.description,
        expiresAt: link.expiresAt,
    };
}

/**
 * Crea la sesión de pago del enlace. La URL de vuelta es la página del enlace con el
 * id del pago: allí el estado se pregunta al servidor, nunca se deduce del retorno.
 */
async function checkoutFromLink(token) {
    const row = await findByToken(token);
    if (!row) throw notFound();
    const guard = async (c) => {
        const l = (await c.query('SELECT * FROM bezpay_payment_links WHERE id = $1 FOR UPDATE', [row.id])).rows[0];
        const usage = await usageOf(l.id, c.query.bind(c));
        const state = linkState(l, usage);
        if (state !== 'active') throw new BezPayError('link_unavailable', `El enlace no admite pagos (${state})`, { status: 409 });
        if (l.max_uses && usage.paid + usage.open >= l.max_uses) {
            throw new BezPayError('link_busy', 'Hay un pago en curso con este enlace; inténtalo en unos minutos', { status: 409, retryable: true });
        }
        if (usage.open >= MAX_OPEN_PER_LINK) {
            throw new BezPayError('link_busy', 'Demasiados pagos abiertos con este enlace', { status: 429, retryable: true });
        }
    };
    const pi = await intents.createIntent({
        organizationId: row.organization_id,
        userId: null,
        paymentLinkId: row.id,
        guard,
        returnUrlFor: (intentId) => `${linkUrl(token)}?pago=${intentId}`,
        input: {
            amountMinor: Number(row.amount_minor),
            currency: row.currency,
            orderRef: row.order_ref,
            description: row.description,
        },
    });
    return { paymentId: pi.id, status: pi.status, checkoutUrl: pi.checkoutUrl };
}

/**
 * Estado de un pago del enlace, consultado al PSP si sigue abierto. El id del pago
 * sólo vale junto al token del enlace al que pertenece.
 */
async function getLinkPayment(token, paymentId) {
    const row = await findByToken(token);
    if (!row || !/^[0-9a-f-]{36}$/i.test(String(paymentId))) throw notFound();
    const { rows } = await db.query(
        'SELECT id FROM bezpay_payment_intents WHERE id = $1 AND payment_link_id = $2',
        [paymentId, row.id]
    );
    if (!rows.length) throw notFound();
    let pi;
    try {
        pi = await intents.refreshIntent({ organizationId: row.organization_id, intentId: paymentId });
    } catch (err) {
        if (err.code !== 'provider_unavailable') throw err;
        pi = await intents.getIntent({ organizationId: row.organization_id, intentId: paymentId });
    }
    return { paymentId: pi.id, status: pi.status, amountMinor: pi.amountMinor, currency: pi.currency, checkoutUrl: pi.checkoutUrl };
}

module.exports = {
    TOKEN_RE, hashToken, findByToken, createLink, activateLink, listLinks, cancelLink, getPublicLink, checkoutFromLink, getLinkPayment, publicLink, linkState,
};
