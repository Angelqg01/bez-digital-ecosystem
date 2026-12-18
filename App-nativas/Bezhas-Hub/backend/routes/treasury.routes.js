const express = require('express');
const router = express.Router();
const { ethers } = require('ethers');
const Treasury = require('../models/pg/Treasury');
const { verifyExecution } = require('../services/treasuryVerifier');

/**
 * Tesorería (PostgreSQL, migración 028). Montada con verifyCoreAdminToken: aquí sólo llegan administradores.
 *
 * Seguridad (corregida al migrar desde Mongo):
 *  - Las ESCRITURAS exigen un administrador con identidad propia: el token compartido heredado (ADMIN_TOKEN) puede leer pero no mover dinero ni
 *    cambiar la configuración. Antes todas las acciones se atribuían al literal 'admin' y la multifirma no podía completarse nunca.
 *  - Aprobar = firmas EIP-191 verificadas por el servidor de firmantes autorizados distintos (no basta una cabecera ni un nombre).
 *  - La configuración (wallet de la tesorería, firmantes, límites, banco) sólo la cambia un SUPER_ADMIN y queda auditada.
 *  - Cerrar una retirada exige que la transacción exista en cadena y haga lo aprobado (ver services/treasuryVerifier.js).
 *  - Los datos bancarios se guardan cifrados y nunca se devuelven ni se auditan en claro.
 */

/** Identidad del administrador autenticado (la pone verifyAdminToken en req.admin). */
const adminDe = (req) => (req.admin && (req.admin.address || req.admin.email || req.admin.id || req.admin.sub)) || null;

function exigirAdminIndividual(req, res, next) {
    const a = req.admin;
    if (!a || a.legacy || !adminDe(req)) {
        return res.status(403).json({ error: 'Esta acción exige un administrador con identidad propia (el token heredado sólo permite leer)', code: 'INDIVIDUAL_ADMIN_REQUIRED' });
    }
    return next();
}

function exigirSuperAdmin(req, res, next) {
    const roles = [req.admin && req.admin.role, ...((req.admin && req.admin.roles) || [])].map((r) => String(r || '').toUpperCase());
    if (!roles.includes('SUPER_ADMIN')) return res.status(403).json({ error: 'Sólo un SUPER_ADMIN puede cambiar la configuración de la tesorería', code: 'SUPER_ADMIN_REQUIRED' });
    return next();
}

const ESTADO = {
    NOT_FOUND: 404, NOT_PENDING: 409, NOT_APPROVED: 409, NOT_REJECTABLE: 409, ALREADY_SIGNED: 409, TX_ALREADY_USED: 409, SELF_SIGN: 403, NOT_AUTHORIZED_SIGNER: 403,
    VAULT_NOT_CONFIGURED: 503, TREASURY_WALLET_NOT_SET: 409, RPC_ERROR: 502,
};
/** Errores de dominio conocidos → respuesta; el resto, 500 sin detalles internos. */
function responder(res, e, mensaje) {
    if (e && e.code && (ESTADO[e.code] || e.code.startsWith('BAD_') || /^(DAILY|MONTHLY)_LIMIT$|^REASON_REQUIRED$/.test(e.code))) {
        return res.status(ESTADO[e.code] || 400).json({ error: e.message, code: e.code });
    }
    console.error('%s: %s', mensaje, String((e && e.stack) || e).replace(/[\r\n]+/g, ' | '));
    return res.status(500).json({ error: mensaje });
}

// Configuración
router.get('/config', async (req, res) => {
    try {
        res.json(await Treasury.publicConfig());
    } catch (e) { responder(res, e, 'Failed to fetch treasury configuration'); }
});

router.put('/config', exigirAdminIndividual, exigirSuperAdmin, async (req, res) => {
    try {
        const r = await Treasury.updateConfig(req.body, adminDe(req));
        res.json({ message: r.changed.length ? 'Treasury configuration updated successfully' : 'Sin cambios', changed: r.changed, config: await Treasury.publicConfig() });
    } catch (e) { responder(res, e, 'Failed to update treasury configuration'); }
});

// Estadísticas: reales (retiradas de la base y, si hay wallet y RPC, el saldo en cadena). Antes eran cifras fijas inventadas.
router.get('/stats', async (req, res) => {
    try {
        const [porMoneda, cfg] = await Promise.all([Treasury.stats(), Treasury.getConfig()]);
        let saldoEth = null;
        if (cfg.treasuryWalletAddress) {
            try {
                const prov = new ethers.JsonRpcProvider(process.env.POLYGON_RPC_URL || process.env.POLYGON_MAINNET_RPC || 'https://polygon-bor-rpc.publicnode.com');
                saldoEth = Number(ethers.formatEther(await prov.getBalance(cfg.treasuryWalletAddress)));
            } catch (_) { saldoEth = null; }
        }
        const eth = porMoneda.ETH || { withdrawn: 0, committed: 0, pending: 0 };
        res.json({
            currentEthBalance: saldoEth, totalWithdrawn: eth.withdrawn, committed: eth.committed,
            availableBalance: saldoEth == null ? null : Math.max(0, saldoEth - eth.committed),
            byCurrency: porMoneda, source: saldoEth == null ? 'db' : 'db+chain',
        });
    } catch (e) { responder(res, e, 'Failed to fetch treasury stats'); }
});

// Retiradas
router.get('/withdrawals', async (req, res) => {
    try {
        const status = ['pending', 'approved', 'rejected', 'completed', 'failed'].includes(req.query.status) ? req.query.status : null;
        const page = Math.max(parseInt(req.query.page, 10) || 1, 1);
        const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 10, 1), 100);
        const { withdrawals, total } = await Treasury.list({ status, page, limit });
        res.json({ withdrawals: withdrawals.map(Treasury.publicWithdrawal), total, page, pages: Math.ceil(total / limit) });
    } catch (e) { responder(res, e, 'Failed to fetch withdrawal requests'); }
});

router.post('/withdrawals', exigirAdminIndividual, async (req, res) => {
    try {
        const { amount, currency, destination, reason } = req.body;
        const w = await Treasury.createWithdrawal({ amount, currency, destination, reason, requestedBy: adminDe(req) });
        res.status(201).json({ message: 'Withdrawal request created', withdrawal: Treasury.publicWithdrawal(await Treasury.findById(w.id)) });
    } catch (e) { responder(res, e, 'Failed to create withdrawal request'); }
});

router.post('/withdrawals/:id/sign', exigirAdminIndividual, async (req, res) => {
    try {
        const r = await Treasury.sign(req.params.id, { signature: req.body.signature }, adminDe(req));
        res.json({ message: 'Withdrawal signed', ...r, withdrawal: Treasury.publicWithdrawal(await Treasury.findById(req.params.id)) });
    } catch (e) { responder(res, e, 'Failed to sign withdrawal'); }
});

router.post('/withdrawals/:id/reject', exigirAdminIndividual, async (req, res) => {
    try {
        res.json({ message: 'Withdrawal rejected', withdrawal: Treasury.publicWithdrawal(await Treasury.reject(req.params.id, adminDe(req), req.body.reason)) });
    } catch (e) { responder(res, e, 'Failed to reject withdrawal'); }
});

router.post('/withdrawals/:id/execute', exigirAdminIndividual, async (req, res) => {
    try {
        const { txHash, notes } = req.body;
        const w = await Treasury.findById(req.params.id);
        if (!w) return res.status(404).json({ error: 'Retirada no encontrada', code: 'NOT_FOUND' });
        if (w.status !== 'approved') return res.status(409).json({ error: 'La retirada no está aprobada', code: 'NOT_APPROVED' });

        // Lo que se cierra tiene que ser lo aprobado y estar en cadena (USD: referencia bancaria).
        const cfg = await Treasury.getConfig();
        const v = await verifyExecution({ withdrawal: w, txHash, treasuryWallet: cfg.treasuryWalletAddress });
        if (!v.ok) return res.status(ESTADO[v.code] || 400).json({ error: v.error, code: v.code });

        const hecha = await Treasury.complete(w.id, { txHash, notes }, adminDe(req));
        res.json({ message: 'Withdrawal executed', withdrawal: Treasury.publicWithdrawal(hecha) });
    } catch (e) { responder(res, e, 'Failed to execute withdrawal'); }
});

// Auditoría (de sólo añadir)
router.get('/audit-log', async (req, res) => {
    try {
        const page = Math.max(parseInt(req.query.page, 10) || 1, 1);
        const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 50, 1), 200);
        const { logs, total } = await Treasury.auditPage({ page, limit });
        res.json({ logs, total, page, pages: Math.ceil(total / limit) });
    } catch (e) { responder(res, e, 'Failed to fetch audit log'); }
});

module.exports = router;
