'use strict';

/**
 * Cuenta demo de desarrollo de BeZhas (Fase 6 de BEZ-Pay) — SÓLO para la API LOCAL.
 *
 * Se ejecuta DENTRO del contenedor de la API (lo lanza scripts/dev/bezpay-demo.sh):
 *
 *   node scripts/dev/bezpay-demo-seed.js create   crea o actualiza la cuenta y, si no tiene datos, los siembra
 *   node scripts/dev/bezpay-demo-seed.js reset    archiva la organización demo (el libro no se borra) y crea otra sembrada
 *   node scripts/dev/bezpay-demo-seed.js info     estado de la cuenta (sin secretos)
 *
 * Qué deja:
 *   - persona dev-demo@example.test, rol admin, con contraseña NUEVA en cada `create` (sale sólo por stdout,
 *     en JSON, y el script de shell la guarda en ~/.bezhas-dev-demo.json con permisos 600);
 *   - organización «BeZhas Demo Dev» verificada (KYB), plan enterprise_vip y la persona como owner;
 *   - api-key de gateway con scopes token, contracts, wallet, bezpay.read y bezpay.prepare (para el MCP);
 *   - cuenta de cobro de BEZ-Pay en el proveedor «demo» y datos de ejemplo: pagos cobrados, fallidos, abiertos y
 *     cancelados, enlaces de pago (activo, borrador de agente, cancelado), devoluciones (hecha y pendiente de
 *     aprobación), una liquidación al banco y una conciliación con una excepción y un movimiento externo.
 *
 * Se niega a correr si el proveedor demo no está habilitado (BEZPAY_DEMO_ENABLED=true, nunca en Cloud Run).
 */

const crypto = require('crypto');
const path = require('path');

// Por stdin (`node -`, como lo lanza bezpay-demo.sh) no hay __filename: la raíz es el directorio de trabajo (/app).
const API_ROOT = __filename.endsWith('bezpay-demo-seed.js') ? path.resolve(__dirname, '../..') : process.cwd();
const req = (p) => require(path.join(API_ROOT, p));

const { isDemoEnabled } = req('services/bezpay/adapters/demo');

const EMAIL = 'dev-demo@example.test';
const ORG_NAME = 'BeZhas Demo Dev';
const APP_NAME = 'bezhas-demo-dev';
const PLAN = 'enterprise_vip';
const SCOPES = ['token', 'contracts', 'wallet', 'bezpay.read', 'bezpay.prepare'];
const API_URL = process.env.DEMO_API_URL || 'http://127.0.0.1:3001';

function fail(msg) {
    process.stderr.write(`❌ ${msg}\n`);
    process.exit(1);
}

async function http(pathname, body) {
    const res = await fetch(`${API_URL}${pathname}`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
    const data = await res.json().catch(() => ({}));
    return { status: res.status, data };
}

async function ensureUser(db, bcrypt) {
    const password = `Demo-${crypto.randomBytes(12).toString('base64url')}9!`;
    const existing = await db.query('SELECT id FROM users WHERE lower(email) = $1', [EMAIL]);
    if (!existing.rows.length) {
        const r = await http('/api/auth/fiat/register', { email: EMAIL, password, name: 'Cuenta demo de desarrollo' });
        if (!r.data || !r.data.token) fail(`No se pudo registrar la cuenta demo (HTTP ${r.status})`);
    } else {
        // Contraseña nueva en cada create: la anterior deja de valer.
        await db.query('UPDATE users SET password_hash = $2 WHERE id = $1', [existing.rows[0].id, await bcrypt.hash(password, 12)]);
    }
    await db.query("UPDATE users SET role = 'admin' WHERE lower(email) = $1", [EMAIL]);
    const login = await http('/api/auth/fiat/login', { email: EMAIL, password });
    if (!login.data || !login.data.token) fail(`No se pudo iniciar sesión con la cuenta demo (HTTP ${login.status})`);
    return { password, token: login.data.token, user: login.data.user };
}

async function ensureOrganization(db, userId) {
    let org = (await db.query('SELECT o.* FROM organizations o WHERE o.name = $1 ORDER BY created_at LIMIT 1', [ORG_NAME])).rows[0];
    if (!org) {
        const ent = (await db.query("INSERT INTO enterprises (name, sector) VALUES ($1, 'demo') RETURNING id", [ORG_NAME])).rows[0].id;
        org = (await db.query(
            `INSERT INTO organizations (name, legal_name, country, verification_status, tier, legacy_enterprise_id, verification_notes)
             VALUES ($1, $1, 'ES', 'verified', 'enterprise', $2, 'Cuenta demo de desarrollo: KYB simulado, sólo en local')
             RETURNING *`,
            [ORG_NAME, ent]
        )).rows[0];
    }
    await db.query(
        `INSERT INTO organization_members (organization_id, user_id, role)
         SELECT $1, $2::uuid, 'owner' WHERE NOT EXISTS (SELECT 1 FROM organization_members WHERE organization_id = $1 AND user_id = $2::uuid)`,
        [org.id, String(userId)]
    );
    return org;
}

async function ensureApp(db, enterpriseId) {
    const apiKey = `bez_demo_${crypto.randomBytes(24).toString('hex')}`;
    const hash = crypto.createHash('sha256').update(apiKey).digest('hex');
    const { rows } = await db.query(
        `INSERT INTO app_registry (app_name, api_key_hash, scopes, tier, enterprise_id, is_active)
         VALUES ($1, $2, $3, 'internal', $4, true)
         ON CONFLICT (app_name) DO UPDATE SET api_key_hash = EXCLUDED.api_key_hash, scopes = EXCLUDED.scopes,
             enterprise_id = EXCLUDED.enterprise_id, is_active = true, updated_at = NOW()
         RETURNING id`,
        [APP_NAME, hash, SCOPES, enterpriseId]
    );
    const appId = rows[0].id;
    await db.query(
        `INSERT INTO gateway_subscriptions (app_id, plan_id, status)
         SELECT $1, $2, 'active' WHERE NOT EXISTS (SELECT 1 FROM gateway_subscriptions WHERE app_id = $1 AND status = 'active')`,
        [appId, PLAN]
    );
    await db.query(`UPDATE gateway_subscriptions SET plan_id = $2 WHERE app_id = $1 AND status = 'active'`, [appId, PLAN]);
    return { appId, apiKey };
}

/**
 * Archiva la organización demo actual: el libro de BEZ-Pay es de sólo inserción (un trigger impide borrar
 * asientos), así que no se borra nada. Se renombra, se desactiva su cuenta de cobro (la conciliación diaria
 * deja de mirarla) y se quita a la persona demo; el siguiente `create` hace una organización nueva.
 */
async function archiveOrganization(db, orgId, userId) {
    const stamp = new Date().toISOString().slice(0, 16).replace('T', ' ');
    await db.query('UPDATE organizations SET name = $2, updated_at = NOW() WHERE id = $1', [orgId, `${ORG_NAME} · archivada ${stamp}`]);
    await db.query("UPDATE bezpay_merchant_accounts SET status = 'disabled', charges_enabled = FALSE, updated_at = NOW() WHERE organization_id = $1", [orgId]);
    await db.query('DELETE FROM organization_members WHERE organization_id = $1 AND user_id = $2::uuid', [orgId, String(userId)]);
}

async function seedBezPay({ db, orgId, ownerId, appId }) {
    const adapters = req('services/bezpay/adapters');
    const merchantAccounts = req('services/bezpay/merchantAccounts');
    const intents = req('services/bezpay/intents');
    const paymentLinks = req('services/bezpay/paymentLinks');
    const refunds = req('services/bezpay/refunds');
    const reconciliation = req('services/bezpay/reconciliation');
    const demo = adapters.getAdapter('demo');
    const owner = String(ownerId);

    await merchantAccounts.startOnboarding({ organizationId: orgId, provider: 'demo' });
    const account = await merchantAccounts.syncMerchantAccount(orgId, 'demo');

    const pay = async (amountMinor, description, outcome, orderRef) => {
        const intent = await intents.createIntent({
            organizationId: orgId, userId: owner,
            input: { amountMinor, currency: 'EUR', description, orderRef, returnUrl: 'https://example.test/pedido/gracias' },
        });
        const att = await intents.latestAttempt(intent.id);
        if (outcome === 'cancel') return intents.cancelIntent({ organizationId: orgId, intentId: intent.id });
        if (outcome) {
            await demo.completeCheckout(att.provider_ref, outcome);
            return intents.refreshIntent({ organizationId: orgId, intentId: intent.id });
        }
        return intent; // queda abierto, esperando al comprador
    };

    // 1) Cobros ya liquidados al banco.
    const p1 = await pay(12900, 'Plan anual de mantenimiento', 'pay', 'DEMO-1001');
    const p2 = await pay(4590, 'Kit de sensores IoT', 'pay', 'DEMO-1002');
    await pay(89000, 'Auditoría de cadena de frío', 'pay', 'DEMO-1003');
    await pay(2500, 'Suscripción mensual', 'decline', 'DEMO-1004');
    await refunds.requestRefund({ organizationId: orgId, userId: owner, intentId: p2.id, input: { amountMinor: 590, reason: 'Pieza defectuosa' } });
    await demo.createPayout(account.provider_account_ref, { createdAt: new Date(Date.now() - 2000) });

    // 2) Cobros de hoy, aún en saldo.
    const p5 = await pay(64000, 'Integración ERP (hito 1)', 'pay', 'DEMO-1005');
    await pay(1990, 'Informe de trazabilidad', 'pay', 'DEMO-1006');
    await pay(3500, 'Consultoría (sesión)', null, 'DEMO-1007');
    await pay(7800, 'Pedido duplicado', 'cancel', 'DEMO-1008');
    // Devolución grande: espera a una segunda persona (umbral D4).
    await refunds.requestRefund({ organizationId: orgId, userId: owner, intentId: p5.id, input: { amountMinor: 64000, reason: 'Cliente cancela el proyecto' } });

    // 3) Lo que la conciliación debe señalar: un movimiento que no casa y uno ajeno a BEZ-Pay.
    const pi1 = (await intents.latestAttempt(p1.id)).provider_payment_ref;
    await demo.addTxn({ accountRef: account.provider_account_ref, category: 'charge', sourceRef: pi1, providerPaymentRef: pi1,
        amountMinor: 13000, feeMinor: 220, currency: 'EUR' });
    await demo.addTxn({ accountRef: account.provider_account_ref, category: 'fee', amountMinor: -1500, currency: 'EUR' });

    // 4) Enlaces de pago: activo, borrador preparado por un agente (MCP) y cancelado.
    await paymentLinks.createLink({ organizationId: orgId, userId: owner,
        input: { amountMinor: 4900, currency: 'EUR', description: 'Taller de onboarding B2B', orderRef: 'DEMO-L1' } });
    await paymentLinks.createLink({ organizationId: orgId, userId: `mcp:${appId}`, draft: true, via: 'mcp',
        input: { amountMinor: 15000, currency: 'EUR', description: 'Anticipo de proyecto (preparado por un agente)', orderRef: 'DEMO-L2', expiresInHours: 72 } });
    const l3 = await paymentLinks.createLink({ organizationId: orgId, userId: owner,
        input: { amountMinor: 999, currency: 'EUR', description: 'Promoción caducada', orderRef: 'DEMO-L3' } });
    await paymentLinks.cancelLink({ organizationId: orgId, linkId: l3.paymentLink.id, userId: owner });

    // 5) Conciliación manual sobre los últimos 2 días.
    await reconciliation.runManual({ organizationId: orgId, userId: owner, windowDays: 2 });
}

async function counts(db, orgId) {
    const q = async (sql) => Number((await db.query(sql, [orgId])).rows[0].n);
    return {
        pagos: await q('SELECT count(*) AS n FROM bezpay_payment_intents WHERE organization_id = $1'),
        enlaces: await q('SELECT count(*) AS n FROM bezpay_payment_links WHERE organization_id = $1'),
        devoluciones: await q('SELECT count(*) AS n FROM bezpay_refunds WHERE organization_id = $1'),
        liquidaciones: await q('SELECT count(*) AS n FROM bezpay_settlement_batches WHERE organization_id = $1'),
        excepcionesAbiertas: await q("SELECT count(*) AS n FROM bezpay_reconciliation_items WHERE organization_id = $1 AND status = 'exception' AND resolved_at IS NULL"),
    };
}

async function main() {
    const cmd = process.argv[2] || 'create';
    if (!['create', 'reset', 'info'].includes(cmd)) fail(`Orden desconocida: ${cmd} (create | reset | info)`);
    if (!isDemoEnabled()) fail('El proveedor demo no está habilitado: BEZPAY_DEMO_ENABLED=true y fuera de Cloud Run.');
    const db = req('db/pool');

    if (cmd === 'info') {
        const org = (await db.query('SELECT id FROM organizations WHERE name = $1 ORDER BY created_at LIMIT 1', [ORG_NAME])).rows[0];
        const user = (await db.query('SELECT id, role FROM users WHERE lower(email) = $1', [EMAIL])).rows[0];
        process.stdout.write(`\nBEZHAS_DEMO_JSON=${JSON.stringify({ email: EMAIL, user: user || null, organizationId: org ? org.id : null,
            bezpay: org ? await counts(db, org.id) : null })}\n`);
        process.exit(0);
    }

    const bcrypt = require(require.resolve('bcryptjs', { paths: [API_ROOT] }));
    const session = await ensureUser(db, bcrypt);
    const userId = session.user.id;
    if (cmd === 'reset') {
        const current = (await db.query('SELECT id FROM organizations WHERE name = $1 ORDER BY created_at LIMIT 1', [ORG_NAME])).rows[0];
        if (current) await archiveOrganization(db, current.id, userId);
    }
    const org = await ensureOrganization(db, userId);
    const { appId, apiKey } = await ensureApp(db, org.legacy_enterprise_id);

    const hasData = Number((await db.query('SELECT count(*) AS n FROM bezpay_payment_intents WHERE organization_id = $1', [org.id])).rows[0].n) > 0;
    if (!hasData) await seedBezPay({ db, orgId: org.id, ownerId: userId, appId });

    process.stdout.write(`\nBEZHAS_DEMO_JSON=${JSON.stringify({
        email: EMAIL, password: session.password, token: session.token, user: session.user,
        organizationId: org.id, appId, apiKey, scopes: SCOPES, plan: PLAN, seeded: !hasData,
        bezpay: await counts(db, org.id),
    })}\n`);
    process.exit(0);
}

main().catch((err) => fail(err && err.stack ? err.stack.split('\n').slice(0, 3).join(' | ') : String(err)));
