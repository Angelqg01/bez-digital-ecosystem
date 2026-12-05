/**
 * routes/admin-emission.js — BEZEmissionController en el panel SuperAdmin (pestaña «Emisión BEZ»).
 *
 *   GET  /api/admin-emission              estado en cadena, avisos, guardián (dirección y POL) y topes aprobados
 *   GET  /api/admin-emission/acciones     registro de pausas, vetos y calldata preparado
 *   POST /api/admin-emission/pausar       { motivo }           el guardián pausa el token
 *   POST /api/admin-emission/cancelar     { id, motivo }       el guardián veta una emisión o migración
 *   POST /api/admin-emission/calldata-safe { accion, …, motivo } transacción para el Safe (no se envía)
 *
 * Solo SuperAdmin (cookie de sesión, Origin propio). La clave del guardián está en Cloud KMS.
 */

'use strict';

const { Router } = require('express');
const { ethers } = require('ethers');
const { requireSuperAdmin } = require('../middleware/admin-auth');
const emissionCfg = require('../config/emission');
const { leerEstado, evaluar } = require('../services/emission/state');
const guardian = require('../services/emission/guardian');
const logger = require('pino')({ level: 'info', name: 'admin-emission' });

const router = Router();
router.use(requireSuperAdmin);

const actorDe = (req) => String(req.admin?.sub || req.admin?.email || req.admin?.address || 'superadmin').slice(0, 120);

function fallo(res, e) {
    if (e instanceof guardian.GuardianError) return res.status(e.status).json({ error: e.message, code: e.code });
    logger.error({ err: e.message }, 'admin-emission');
    return res.status(502).json({ error: 'No se pudo completar la operación', code: 'EMISSION_ERROR' });
}

router.get('/', async (req, res) => {
    const cfg = emissionCfg.leer();
    try {
        const provider = require('../services/contractService').getProvider();
        const estado = await leerEstado({ provider, cfg });
        let guardianInfo = { esperado: cfg.guardian, kmsConfigurado: Boolean(cfg.kmsKey), prohibido: cfg.guardianProhibido, pol: null };
        if (cfg.guardian) {
            const saldo = await provider.getBalance(cfg.guardian).catch(() => null);
            guardianInfo.pol = saldo === null ? null : ethers.formatEther(saldo);
            guardianInfo.sinGas = saldo !== null && saldo < BigInt(emissionCfg.GUARDIAN_MIN_POL_WEI);
        }
        const avisos = evaluar(estado, cfg);
        if (cfg.guardianProhibido) avisos.push({ severidad: 'critica', codigo: 'GUARDIAN_PROHIBIDO', detalle: 'EMISSION_GUARDIAN_ADDRESS es el Safe, una propietaria o el paymaster' });
        if (guardianInfo.sinGas) avisos.push({ severidad: 'alta', codigo: 'GUARDIAN_SIN_GAS', detalle: `el guardián tiene ${guardianInfo.pol} POL` });
        res.json({
            estado, avisos, guardian: guardianInfo,
            topesAprobados: cfg.topes,
            puedeFirmar: Boolean(cfg.controller && cfg.kmsKey),
        });
    } catch (e) {
        logger.error({ err: e.message }, 'admin-emission estado');
        res.status(502).json({ error: 'No se pudo leer la cadena', code: 'SIN_LECTURA' });
    }
});

router.get('/acciones', async (req, res) => {
    try { res.json({ acciones: await guardian.historial() }); } catch (e) { fallo(res, e); }
});

router.post('/pausar', async (req, res) => {
    try {
        const r = await guardian.pausar({ motivo: req.body?.motivo, actor: actorDe(req) });
        logger.warn({ actor: actorDe(req), txHash: r.txHash }, 'guardián: pausa del token');
        res.status(202).json(r);
    } catch (e) { fallo(res, e); }
});

router.post('/cancelar', async (req, res) => {
    try {
        const r = await guardian.cancelar({ id: req.body?.id, motivo: req.body?.motivo, actor: actorDe(req) });
        logger.warn({ actor: actorDe(req), operacion: req.body?.id, txHash: r.txHash }, 'guardián: veto');
        res.status(202).json(r);
    } catch (e) { fallo(res, e); }
});

router.post('/calldata-safe', async (req, res) => {
    const b = req.body || {};
    try {
        res.json(await guardian.calldataSafe({
            accion: b.accion, destino: b.destino, cantidadBez: b.cantidadBez, id: b.id, motivo: b.motivo, actor: actorDe(req),
        }));
    } catch (e) { fallo(res, e); }
});

module.exports = router;
