#!/usr/bin/env node
'use strict';

/**
 * Pasada de anclaje de documentos ERP: cierra los lotes de hojas pendientes y ancla
 * sus raíces (Polygon, y Amoy para pruebas). Imprime un resumen sin secretos y sale
 * con 1 si alguna ancla falló; la siguiente pasada la reintenta sin pagar gas dos veces.
 *
 * Uso local:  node scripts/erp-anchor.js
 */

require('../services/hotKeyGuard').revisar();

const anchor = require('../services/erp/anchor');
const { pool } = require('../db/pool');

(async () => {
    let codigo = 0;
    try {
        const r = await anchor.ejecutar();
        const fallidas = r.anclas.filter((a) => a.status === 'failed');
        console.log(`[ERP-ANCHOR] redes=${r.redes.join(',') || 'ninguna'} lotes_nuevos=${r.lotesNuevos} `
            + `anclas=${r.anclas.length} confirmadas=${r.anclas.filter((a) => a.status === 'confirmed').length} `
            + `fallidas=${fallidas.length}`);
        for (const f of fallidas) console.error(`[ERP-ANCHOR] fallo lote=${f.batchId} red=${f.red}: ${f.error}`);
        if (!r.redes.length) console.log('[ERP-ANCHOR] sin redes configuradas: sólo se cierran lotes');
        if (fallidas.length) codigo = 1;
    } catch (err) {
        console.error(`[ERP-ANCHOR] error: ${err.message}`);
        codigo = 1;
    } finally {
        await pool?.end?.().catch(() => {});
    }
    process.exit(codigo);
})();
