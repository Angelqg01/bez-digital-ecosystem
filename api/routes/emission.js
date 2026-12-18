/**
 * routes/emission.js — estado público de la emisión de BEZ (solo lectura).
 *
 *   GET /api/emission/status   controlador, topes, cupo usado, operaciones anunciadas y avisos
 *
 * Todo sale de la cadena (es público en Polygon). Lo lee OPERANT (BeZhasCoreConnector.emissionStatus)
 * para que Blockchain Ops y Tesorería avisen de emisiones o migraciones anunciadas. Caché de 30 s para
 * no convertir el endpoint en un amplificador de llamadas al RPC.
 */

'use strict';

const { Router } = require('express');
const emissionCfg = require('../config/emission');
const { leerEstado, evaluar } = require('../services/emission/state');

const router = Router();
const CACHE_MS = 30_000;
let cache = { hasta: 0, valor: null, pendiente: null };

async function calcular() {
    const cfg = emissionCfg.leer();
    const estado = await leerEstado({ provider: require('../services/contractService').getProvider(), cfg });
    return { estado, avisos: evaluar(estado, cfg), topesAprobados: cfg.topes, guardianEsperado: cfg.guardian };
}

router.get('/status', async (req, res) => {
    try {
        if (Date.now() >= cache.hasta) {
            cache.pendiente = cache.pendiente || calcular().finally(() => { cache.pendiente = null; });
            cache.valor = await cache.pendiente;
            cache.hasta = Date.now() + CACHE_MS;
        }
        res.set('cache-control', 'public, max-age=30').json(cache.valor);
    } catch {
        res.status(502).json({ error: 'No se pudo leer la cadena', code: 'SIN_LECTURA' });
    }
});

router._reset = () => { cache = { hasta: 0, valor: null, pendiente: null }; };

module.exports = router;
