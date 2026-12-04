'use strict';

/**
 * Cuentas de comercio de BEZ-Pay: una cuenta conectada de Stripe por organización.
 *
 * El alta (KYC/KYB del comercio, datos bancarios) la hace Stripe en su propio
 * formulario de onboarding: BeZhas no ve ni guarda esos datos. Aquí sólo se guarda
 * la referencia de la cuenta y si Stripe le permite cobrar.
 */

const db = require('../../db/pool');
const { getAdapter, DEFAULT_PROVIDER } = require('./adapters');
const { BezPayError } = require('./errors');

const publicUrl = () => String(process.env.BEZPAY_PUBLIC_URL || 'https://pay.bezhas.com').replace(/\/+$/, '');

function deriveStatus(a, current) {
    if (current === 'disabled') return 'disabled';
    if (a.chargesEnabled) return 'active';
    if (a.detailsSubmitted) return 'restricted';
    return 'onboarding';
}

function publicAccount(row) {
    if (!row) return null;
    return {
        provider: row.provider,
        status: row.status,
        chargesEnabled: row.charges_enabled,
        payoutsEnabled: row.payouts_enabled,
        detailsSubmitted: row.details_submitted,
        livemode: row.livemode,
        country: row.country,
        defaultCurrency: row.default_currency,
        updatedAt: row.updated_at,
    };
}

/**
 * Cuenta de cobro de una organización. Sin proveedor explícito devuelve la que tenga
 * (Stripe Connect primero; la del proveedor demo en la cuenta demo de desarrollo).
 */
async function getMerchantAccount(organizationId, provider = null, { query = db.query } = {}) {
    const { rows } = provider
        ? await query('SELECT * FROM bezpay_merchant_accounts WHERE organization_id = $1 AND provider = $2', [organizationId, provider])
        : await query(
            `SELECT * FROM bezpay_merchant_accounts WHERE organization_id = $1
             ORDER BY (provider = $2) DESC, created_at LIMIT 1`,
            [organizationId, DEFAULT_PROVIDER]
        );
    return rows[0] || null;
}

async function saveAccountState(row, a, { query = db.query, forceStatus } = {}) {
    const { rows } = await query(
        `UPDATE bezpay_merchant_accounts
         SET status = $2, charges_enabled = $3, payouts_enabled = $4, details_submitted = $5,
             livemode = $6, country = COALESCE($7, country), default_currency = COALESCE($8, default_currency),
             updated_at = NOW()
         WHERE id = $1
         RETURNING *`,
        [row.id, forceStatus || deriveStatus(a, row.status), a.chargesEnabled, a.payoutsEnabled, a.detailsSubmitted,
            a.livemode, a.country, a.defaultCurrency]
    );
    return rows[0];
}

/**
 * Crea (si no existe) la cuenta conectada y devuelve el enlace de onboarding de Stripe.
 * Las URLs de vuelta las fija BeZhas, nunca el cliente (evita redirecciones abiertas).
 */
async function startOnboarding({ organizationId, email, provider: wanted }, { query = db.query } = {}) {
    const org = await query('SELECT id, verification_status FROM organizations WHERE id = $1', [organizationId]);
    if (!org.rows.length) throw new BezPayError('organization_not_found', 'Organización no encontrada', { status: 404 });
    if (process.env.BEZPAY_REQUIRE_KYB !== 'false' && org.rows[0].verification_status !== 'verified') {
        throw new BezPayError('kyb_required', 'La organización debe completar la verificación KYB de BeZhas antes de cobrar', { status: 409 });
    }

    // Si la organización ya tiene cuenta (de cualquier proveedor), se sigue con esa.
    let row = await getMerchantAccount(organizationId, wanted || null, { query });
    const provider = row ? row.provider : (wanted || DEFAULT_PROVIDER);
    const adapter = getAdapter(provider);
    if (row && row.status === 'disabled') {
        throw new BezPayError('merchant_disabled', 'La cuenta de cobro de esta organización está desactivada', { status: 409 });
    }
    if (!row) {
        const created = await adapter.createAccount({ organizationId, email });
        const ins = await query(
            `INSERT INTO bezpay_merchant_accounts (organization_id, provider, provider_account_ref, livemode)
             VALUES ($1, $2, $3, $4)
             ON CONFLICT (organization_id, provider) DO NOTHING
             RETURNING *`,
            [organizationId, provider, created.accountRef, created.livemode]
        );
        // Si otra petición simultánea la insertó antes, la idempotencyKey de createAccount
        // garantiza que es la misma cuenta.
        row = ins.rows[0] || await getMerchantAccount(organizationId, provider, { query });
    }

    const base = publicUrl();
    const link = await adapter.createOnboardingLink({
        accountRef: row.provider_account_ref,
        refreshUrl: `${base}/comercio/alta?reintentar=1`,
        returnUrl: `${base}/comercio/alta?vuelta=1`,
    });
    return { account: publicAccount(row), onboardingUrl: link.url, expiresAt: link.expiresAt };
}

/** Relee la cuenta en el PSP (consulta autenticada) y guarda su estado. */
async function syncMerchantAccount(organizationId, provider = null, { query = db.query } = {}) {
    const row = await getMerchantAccount(organizationId, provider, { query });
    if (!row) return null;
    const a = await getAdapter(row.provider).getAccount({ accountRef: row.provider_account_ref });
    return saveAccountState(row, a, { query });
}

/** Desde el inbox de webhooks: la cuenta se identifica por su referencia en el PSP. */
async function syncByAccountRef(provider, accountRef, { deauthorized = false, query = db.query } = {}) {
    const { rows } = await query(
        'SELECT * FROM bezpay_merchant_accounts WHERE provider = $1 AND provider_account_ref = $2',
        [provider, accountRef]
    );
    if (!rows.length) return null;
    if (deauthorized) {
        return saveAccountState(rows[0], { chargesEnabled: false, payoutsEnabled: false, detailsSubmitted: rows[0].details_submitted, livemode: rows[0].livemode }, { query, forceStatus: 'disabled' });
    }
    const a = await getAdapter(provider).getAccount({ accountRef });
    return saveAccountState(rows[0], a, { query });
}

module.exports = { getMerchantAccount, startOnboarding, syncMerchantAccount, syncByAccountRef, publicAccount, deriveStatus };
