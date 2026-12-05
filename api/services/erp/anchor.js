'use strict';

/**
 * services/erp/anchor.js — prueba de existencia de documentos ERP sin publicar datos.
 *
 *   hoja  = sha256(0x00 ‖ sal(32 bytes) ‖ JSON canónico de { tipo, documento })
 *   lote  = árbol de Merkle sha256 con pares ordenados (el de operantAnchor, que es
 *           el que comprueba TelemetryAnchor.verify() en cadena)
 *   cadena: sólo la raíz, con la clave `erp:<id del lote>`. Ni el cliente, ni el ERP,
 *           ni el número de documento aparecen en Polygon.
 *
 * La sal es lo que impide adivinar el documento a partir de la hoja (probando
 * importes o números de factura). Se guarda cifrada (secretVault) y se entrega al
 * cliente al registrar el documento: con documento + sal + prueba cualquiera puede
 * verificar contra la raíz anclada; con hoja + prueba se verifica la inclusión sin
 * ver ningún dato (verificarPublico).
 *
 * El documento es la proyección canónica (services/erp/canonical.js): los campos
 * que el cliente aprobó, nada más. BeZhas no guarda el documento, sólo la hoja.
 *
 * Redes (cada una se activa sola si tiene RPC, dirección y ERP_ANCHOR_KEY):
 *   polygon (137)   POLYGON_RPC_URL + ERP_ANCHOR_POLYGON_ADDRESS (o TelemetryAnchor de deployments/137.json)
 *   amoy  (80002)   AMOY_RPC_URL    + ERP_ANCHOR_AMOY_ADDRESS
 * ERP_ANCHOR_KEY es una wallet dedicada con OPERATOR_ROLE en TelemetryAnchor y sólo
 * POL para gas (hotKeyGuard la retira si controla una dirección protegida).
 */

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { query, getClient } = require('../../db/pool');
const { merkleRoot, merkleProof } = require('../operantAnchor');
const { encryptSecret, decryptSecret } = require('../secretVault');
const erpConnections = require('../erpConnections');
const canonical = require('./canonical');
const logger = require('../../utils/logger');

let ethers = null;
try { ethers = require('ethers'); } catch { /* sin ethers: sólo lotes */ }

const MAX_LEAVES = 2048;
const MAX_LOTES_POR_PASADA = 50;
const MAX_PRUEBA = 32;
const ABI = [
    'function anchorBatch(string bUid, bytes32 merkleRoot, uint64 fromTs, uint64 toTs, uint32 leafCount) external returns (uint256)',
    'event BatchAnchored(bytes32 indexed bUidHash, string bUid, uint256 indexed index, bytes32 merkleRoot, uint32 leafCount, uint64 fromTs, uint64 toTs)',
];

const REDES = {
    polygon: {
        chainId: 137,
        rpc: () => process.env.POLYGON_RPC_URL,
        direccion: () => process.env.ERP_ANCHOR_POLYGON_ADDRESS || direccionDesplegada(137),
        explorador: (tx) => `https://polygonscan.com/tx/${tx}`,
    },
    amoy: {
        chainId: 80002,
        rpc: () => process.env.AMOY_RPC_URL,
        direccion: () => process.env.ERP_ANCHOR_AMOY_ADDRESS || null,
        explorador: (tx) => `https://amoy.polygonscan.com/tx/${tx}`,
    },
};

const hex = (buf) => `0x${buf.toString('hex')}`;
const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest();
const anchorKey = (batchId) => `erp:${batchId}`;
const HEX32 = /^0x[0-9a-f]{64}$/;

function errorAnclaje(code, message) {
    const e = new Error(message);
    e.code = code;
    return e;
}

/** JSON con claves ordenadas: el mismo documento da siempre los mismos bytes. */
function canonico(valor) {
    if (valor === undefined) return 'null';
    if (valor === null || typeof valor !== 'object') {
        if (typeof valor === 'number' && !Number.isFinite(valor)) throw errorAnclaje('ERP_ANCLA_VALOR', 'Número no finito en el documento');
        return JSON.stringify(valor);
    }
    if (Array.isArray(valor)) return `[${valor.map(canonico).join(',')}]`;
    const claves = Object.keys(valor).filter((k) => valor[k] !== undefined).sort();
    return `{${claves.map((k) => `${JSON.stringify(k)}:${canonico(valor[k])}`).join(',')}}`;
}

/** Hoja del documento. `sal` en Buffer de 32 bytes o hex. */
function hojaDe({ tipo, documento, sal }) {
    const s = Buffer.isBuffer(sal) ? sal : Buffer.from(String(sal).replace(/^0x/, ''), 'hex');
    if (s.length !== 32) throw errorAnclaje('ERP_ANCLA_SAL', 'La sal debe tener 32 bytes');
    return sha256(Buffer.concat([Buffer.from([0]), s, Buffer.from(canonico({ tipo, documento }), 'utf8')]));
}

/** Recalcula la raíz desde una hoja y su prueba (pares ordenados). */
function raizDesde(hoja, prueba) {
    let actual = Buffer.isBuffer(hoja) ? hoja : Buffer.from(String(hoja).replace(/^0x/, ''), 'hex');
    for (const h of prueba) {
        const b = Buffer.from(String(h).replace(/^0x/, ''), 'hex');
        actual = Buffer.compare(actual, b) <= 0 ? sha256(Buffer.concat([actual, b])) : sha256(Buffer.concat([b, actual]));
    }
    return hex(actual);
}

/**
 * Verificación del lado del cliente o de un tercero, sin red ni base de datos:
 * ¿este documento, con esta sal, está en el lote de raíz `raiz`?
 */
function verificarDocumento({ tipo, documento, sal, prueba, raiz }) {
    const hoja = hojaDe({ tipo, documento, sal });
    return raizDesde(hoja, prueba || []) === String(raiz).toLowerCase();
}

function direccionDesplegada(chainId) {
    try {
        const d = JSON.parse(fs.readFileSync(
            path.resolve(__dirname, '../../../smart-contracts/deployments', `${chainId}.json`), 'utf8'));
        return d?.supplychain?.TelemetryAnchor || null;
    } catch {
        return null;
    }
}

let fabricaContrato = (red, direccion) => {
    const clave = process.env.ERP_ANCHOR_KEY;
    const rpc = REDES[red].rpc();
    if (!ethers || !clave || !rpc) return null;
    const signer = new ethers.Wallet(clave, new ethers.JsonRpcProvider(rpc));
    return new ethers.Contract(direccion, ABI, signer);
};

function redesActivas() {
    return Object.entries(REDES)
        .map(([red, cfg]) => ({ red, chainId: cfg.chainId, direccion: cfg.direccion(), rpc: cfg.rpc() }))
        .filter((r) => r.direccion && /^0x[0-9a-fA-F]{40}$/.test(r.direccion) && r.rpc && process.env.ERP_ANCHOR_KEY)
        .map(({ red, chainId, direccion }) => ({ red, chainId, direccion }));
}

// ── 1. Registro de un documento ─────────────────────────────────────────────

/**
 * Lee el documento del ERP (proyección canónica), calcula su hoja con una sal nueva
 * y la deja pendiente de lote. Si el mismo documento, sin cambios, ya estaba
 * registrado, devuelve el registro anterior en vez de crear otra hoja.
 * Devuelve null si la conexión no es de la app o el documento no existe.
 */
async function registrar(appId, connectionId, tipo, docId) {
    if (!canonical.esTipoValido(tipo)) throw errorAnclaje('ERP_TIPO_DESCONOCIDO', `Tipo de documento desconocido: ${tipo}`);
    const docRef = String(docId).slice(0, 200);
    const documento = await erpConnections.obtenerDocumento(appId, connectionId, tipo, docRef);
    if (!documento) return null;

    const { rows: previas } = await query(
        `SELECT id, leaf, salt_enc, batch_id, created_at FROM erp_anchor_leaves
         WHERE connection_id = $1 AND app_id = $2 AND tipo = $3 AND doc_ref = $4
         ORDER BY created_at DESC LIMIT 20`,
        [connectionId, appId, tipo, docRef],
    );
    for (const p of previas) {
        const sal = Buffer.from(decryptSecret(p.salt_enc), 'hex');
        if (hex(hojaDe({ tipo, documento, sal })) === p.leaf) {
            return vistaHoja({ ...p, tipo, doc_ref: docRef }, sal, { reutilizada: true });
        }
    }

    const sal = crypto.randomBytes(32);
    const hoja = hex(hojaDe({ tipo, documento, sal }));
    const { rows } = await query(
        `INSERT INTO erp_anchor_leaves (app_id, connection_id, tipo, doc_ref, leaf, salt_enc)
         VALUES ($1, $2, $3, $4, $5, $6)
         RETURNING id, leaf, batch_id, created_at`,
        [appId, connectionId, tipo, docRef, hoja, encryptSecret(sal.toString('hex'))],
    );
    return vistaHoja({ ...rows[0], tipo, doc_ref: docRef }, sal, { reutilizada: false });
}

function vistaHoja(fila, sal, extra = {}) {
    return {
        leafId: fila.id,
        tipo: fila.tipo,
        docRef: fila.doc_ref,
        leaf: fila.leaf,
        // La sal es del cliente: la necesita para probar el documento ante un tercero.
        salt: hex(sal),
        batchId: fila.batch_id || null,
        estado: fila.batch_id ? 'en_lote' : 'pendiente',
        createdAt: fila.created_at,
        ...extra,
    };
}

// ── 2. Lotes ────────────────────────────────────────────────────────────────

async function cerrarLoteDe(appId) {
    const client = await getClient();
    try {
        await client.query('BEGIN');
        const { rows } = await client.query(
            `SELECT id, leaf, created_at FROM erp_anchor_leaves
             WHERE app_id = $1 AND batch_id IS NULL
             ORDER BY created_at, id
             LIMIT $2
             FOR UPDATE SKIP LOCKED`,
            [appId, MAX_LEAVES],
        );
        if (!rows.length) {
            await client.query('ROLLBACK');
            return null;
        }
        const hojas = rows.map((r) => Buffer.from(r.leaf.slice(2), 'hex'));
        const id = crypto.randomUUID();
        const { rows: lote } = await client.query(
            `INSERT INTO erp_anchor_batches (id, app_id, merkle_root, anchor_key, leaf_count, from_ts, to_ts)
             VALUES ($1, $2, $3, $4, $5, $6, $7)
             RETURNING id, app_id, merkle_root, anchor_key, leaf_count, from_ts, to_ts`,
            [id, appId, hex(merkleRoot(hojas)), anchorKey(id), rows.length, rows[0].created_at, rows[rows.length - 1].created_at],
        );
        await client.query(
            'UPDATE erp_anchor_leaves SET batch_id = $1 WHERE id = ANY($2::uuid[]) AND batch_id IS NULL',
            [id, rows.map((r) => r.id)],
        );
        await client.query('COMMIT');
        return lote[0];
    } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        throw err;
    } finally {
        client.release();
    }
}

async function cerrarLotes() {
    const { rows } = await query(
        'SELECT DISTINCT app_id FROM erp_anchor_leaves WHERE batch_id IS NULL LIMIT $1',
        [MAX_LOTES_POR_PASADA],
    );
    const lotes = [];
    for (const { app_id: appId } of rows) {
        const lote = await cerrarLoteDe(appId);
        if (lote) lotes.push(lote);
    }
    return lotes;
}

// ── 3. Anclaje ──────────────────────────────────────────────────────────────

function indiceDelEvento(contrato, recibo) {
    for (const log of recibo.logs || []) {
        try {
            const ev = contrato.interface.parseLog(log);
            if (ev?.name === 'BatchAnchored') return Number(ev.args.index);
        } catch { /* log de otro contrato */ }
    }
    return null;
}

async function anclarEn(lote, red) {
    const contrato = fabricaContrato(red.red, red.direccion);
    if (!contrato) return { red: red.red, status: 'not_configured' };

    const { rows } = await query(
        `INSERT INTO erp_batch_anchors (batch_id, network, chain_id, contract_address)
         VALUES ($1, $2, $3, $4)
         ON CONFLICT (batch_id, network) DO UPDATE SET updated_at = NOW()
         RETURNING status, tx_hash`,
        [lote.id, red.red, red.chainId, red.direccion],
    );
    const actual = rows[0];
    if (actual.status === 'confirmed') return { red: red.red, status: 'confirmed', txHash: actual.tx_hash };

    try {
        const cadena = await contrato.runner.provider.getNetwork();
        if (Number(cadena.chainId) !== red.chainId) {
            throw new Error(`El RPC de ${red.red} es la cadena ${cadena.chainId}, no la ${red.chainId}`);
        }
        let recibo;
        if (actual.status === 'sent' && actual.tx_hash) {
            // Ya enviada: se consulta, no se reenvía (sería pagar gas dos veces).
            recibo = await contrato.runner.provider.getTransactionReceipt(actual.tx_hash);
            if (!recibo) return { red: red.red, status: 'sent', txHash: actual.tx_hash };
        } else {
            const tx = await contrato.anchorBatch(
                lote.anchor_key, lote.merkle_root,
                Math.floor(new Date(lote.from_ts).getTime() / 1000),
                Math.floor(new Date(lote.to_ts).getTime() / 1000),
                lote.leaf_count,
            );
            await query(
                `UPDATE erp_batch_anchors SET status = 'sent', tx_hash = $3, attempts = attempts + 1,
                        last_error = NULL, updated_at = NOW()
                 WHERE batch_id = $1 AND network = $2`,
                [lote.id, red.red, tx.hash],
            );
            recibo = await tx.wait();
        }
        if (Number(recibo.status) !== 1) throw new Error('La transacción de anclaje revirtió');
        const indice = indiceDelEvento(contrato, recibo);
        await query(
            `UPDATE erp_batch_anchors
             SET status = 'confirmed', tx_hash = $3, block_number = $4, anchor_index = $5,
                 anchored_at = NOW(), updated_at = NOW(), last_error = NULL
             WHERE batch_id = $1 AND network = $2`,
            [lote.id, red.red, recibo.hash, Number(recibo.blockNumber), indice],
        );
        return { red: red.red, status: 'confirmed', txHash: recibo.hash, anchorIndex: indice };
    } catch (err) {
        logger.error({ batchId: lote.id, red: red.red, err: err.message }, 'erp: anclaje fallido');
        await query(
            `UPDATE erp_batch_anchors
             SET status = CASE WHEN status = 'sent' THEN 'sent' ELSE 'failed' END,
                 attempts = attempts + CASE WHEN status = 'sent' THEN 0 ELSE 1 END,
                 last_error = $3, updated_at = NOW()
             WHERE batch_id = $1 AND network = $2`,
            [lote.id, red.red, String(err.message).slice(0, 500)],
        ).catch(() => {});
        return { red: red.red, status: 'failed', error: err.message };
    }
}

async function anclarPendientes() {
    const redes = redesActivas();
    if (!redes.length) return { redes: [], anclas: [] };
    const { rows: lotes } = await query(
        `SELECT b.id, b.merkle_root, b.anchor_key, b.leaf_count, b.from_ts, b.to_ts
         FROM erp_anchor_batches b
         WHERE EXISTS (
             SELECT 1 FROM unnest($1::text[]) AS r(network)
             WHERE NOT EXISTS (
                 SELECT 1 FROM erp_batch_anchors a
                 WHERE a.batch_id = b.id AND a.network = r.network AND a.status = 'confirmed'))
         ORDER BY b.created_at
         LIMIT $2`,
        [redes.map((r) => r.red), MAX_LOTES_POR_PASADA],
    );
    const anclas = [];
    for (const lote of lotes) {
        for (const red of redes) anclas.push({ batchId: lote.id, ...(await anclarEn(lote, red)) });
    }
    return { redes: redes.map((r) => r.red), anclas };
}

async function ejecutar() {
    const lotes = await cerrarLotes();
    const anclaje = await anclarPendientes();
    return { lotesNuevos: lotes.length, ...anclaje };
}

// ── 4. Pruebas y verificación ───────────────────────────────────────────────

async function anclasDe(batchId) {
    const { rows } = await query(
        `SELECT network, chain_id, contract_address, status, tx_hash, block_number, anchor_index, anchored_at
         FROM erp_batch_anchors WHERE batch_id = $1`,
        [batchId],
    );
    const porRed = {};
    for (const red of Object.keys(REDES)) {
        const a = rows.find((x) => x.network === red);
        porRed[red] = a ? {
            status: a.status,
            chainId: a.chain_id,
            contract: a.contract_address,
            txHash: a.tx_hash,
            blockNumber: a.block_number === null ? null : Number(a.block_number),
            anchorIndex: a.anchor_index === null ? null : Number(a.anchor_index),
            explorer: a.tx_hash ? REDES[red].explorador(a.tx_hash) : null,
            anchoredAt: a.anchored_at,
        } : null;
    }
    return porRed;
}

/**
 * Prueba de inclusión de una hoja de la app. Recalcula la raíz desde las hojas
 * guardadas: si alguien hubiera alterado una fila, la raíz no cuadra y se dice.
 */
async function pruebaDe(appId, leafId) {
    const { rows: h } = await query(
        'SELECT id, tipo, doc_ref, leaf, salt_enc, batch_id FROM erp_anchor_leaves WHERE id = $1 AND app_id = $2',
        [leafId, appId],
    );
    if (!h[0]) return null;
    const fila = h[0];
    const base = { leafId: fila.id, tipo: fila.tipo, docRef: fila.doc_ref, leaf: fila.leaf, salt: hex(Buffer.from(decryptSecret(fila.salt_enc), 'hex')) };
    if (!fila.batch_id) return { ...base, estado: 'pendiente' };

    const [{ rows: lote }, { rows: hojas }] = await Promise.all([
        query('SELECT id, merkle_root, anchor_key FROM erp_anchor_batches WHERE id = $1', [fila.batch_id]),
        query('SELECT id, leaf FROM erp_anchor_leaves WHERE batch_id = $1 ORDER BY created_at, id', [fila.batch_id]),
    ]);
    const bufs = hojas.map((r) => Buffer.from(r.leaf.slice(2), 'hex'));
    const indice = hojas.findIndex((r) => r.id === fila.id);
    const intacto = indice !== -1 && hex(merkleRoot(bufs)) === lote[0].merkle_root;
    return {
        ...base,
        estado: 'en_lote',
        batchId: lote[0].id,
        anchorKey: lote[0].anchor_key,
        merkleRoot: lote[0].merkle_root,
        valid: intacto,
        ...(intacto
            ? { leafIndex: indice, proof: merkleProof(bufs, indice).map(hex) }
            : { reason: 'La raíz recalculada no coincide con la del lote: el registro se ha alterado.' }),
        networks: await anclasDe(lote[0].id),
        verifyOnChain: 'TelemetryAnchor.verify(anchorKey, anchorIndex, leaf, proof)',
    };
}

/**
 * Verificación pública: sólo hoja y prueba, ningún dato del documento ni del cliente.
 * Responde si la raíz resultante es la de un lote de BeZhas y dónde está anclada.
 */
async function verificarPublico({ leaf, proof }) {
    const hoja = String(leaf || '').toLowerCase();
    if (!HEX32.test(hoja)) throw errorAnclaje('ERP_ANCLA_HOJA', 'leaf debe ser un hash de 32 bytes en hex (0x…)');
    if (!Array.isArray(proof) || proof.length > MAX_PRUEBA) throw errorAnclaje('ERP_ANCLA_PRUEBA', `proof debe ser una lista de hasta ${MAX_PRUEBA} hashes`);
    const prueba = proof.map((p) => String(p).toLowerCase());
    if (!prueba.every((p) => HEX32.test(p))) throw errorAnclaje('ERP_ANCLA_PRUEBA', 'Cada elemento de proof debe ser un hash de 32 bytes en hex');

    const raiz = raizDesde(hoja, prueba);
    // La hoja tiene que ser una hoja registrada de ese lote: un nodo intermedio con una prueba
    // más corta también llega a la raíz, y no prueba ningún documento.
    const { rows } = await query(
        `SELECT b.id, b.anchor_key, b.leaf_count, b.created_at
         FROM erp_anchor_batches b JOIN erp_anchor_leaves l ON l.batch_id = b.id
         WHERE b.merkle_root = $1 AND l.leaf = $2 LIMIT 1`,
        [raiz, hoja],
    );
    if (!rows[0]) return { valid: false, merkleRoot: raiz };
    // Sin `app_id`, ni tipo, ni referencia: la respuesta no dice de quién es el documento.
    return {
        valid: true,
        merkleRoot: raiz,
        anchorKey: rows[0].anchor_key,
        leafCount: rows[0].leaf_count,
        batchCreatedAt: rows[0].created_at,
        networks: await anclasDe(rows[0].id),
    };
}

module.exports = {
    canonico, hojaDe, raizDesde, verificarDocumento, anchorKey,
    registrar, cerrarLotes, cerrarLoteDe, anclarPendientes, ejecutar, pruebaDe, verificarPublico,
    redesActivas, REDES, MAX_LEAVES,
    _setFabricaContrato: (f) => { fabricaContrato = f; },
};
