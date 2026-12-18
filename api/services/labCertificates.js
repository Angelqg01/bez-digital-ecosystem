'use strict';

/**
 * labCertificates — certificados de análisis de lote firmados por el laboratorio.
 *
 * Prueba que el titular de una dirección firmó ese fichero para ese producto y lote, y que el
 * registro no ha cambiado. NO prueba que el análisis sea correcto, que el producto sea seguro
 * ni quién es el titular de la dirección: cualquiera puede firmar con su propia clave.
 */

const crypto = require('crypto');
const { ethers } = require('ethers');
const { query, getClient } = require('../db/pool');
const { encryptSecret } = require('./secretVault');
const anchor = require('./erp/anchor');

const TIPO = 'certificado_analisis';
const MAX_RESULTADOS = 10;
const AVISO = 'BeZhas no comprueba quién es el titular de la dirección firmante, su acreditación ni el contenido '
    + 'del análisis. Contrasta la dirección con la que publique el laboratorio.';

class CertificadoError extends Error {
    constructor(code, message, status = 400) {
        super(message);
        this.name = 'CertificadoError';
        this.code = code;
        this.status = status;
    }
}

function datos({ sha256, producto, lote }) {
    const h = String(sha256 || '').toLowerCase().replace(/^(?!0x)/, '0x');
    if (!/^0x[0-9a-f]{64}$/.test(h)) throw new CertificadoError('CERT_HUELLA', 'sha256 debe ser la huella de 32 bytes del fichero, en hex');
    const limpio = (v, campo) => {
        const t = String(v || '').trim();
        // Sin saltos de línea ni controles: cambiarían lo que el laboratorio cree estar firmando.
        if (!t || t.length > 120 || /[\p{Cc}\p{Cf}\u2028\u2029]/u.test(t)) {
            throw new CertificadoError('CERT_DATOS', `${campo}: de 1 a 120 caracteres en una sola línea`);
        }
        return t;
    };
    return { sha256: h, producto: limpio(producto, 'producto'), lote: limpio(lote, 'lote') };
}

/** Texto exacto que firma el laboratorio con su wallet (personal_sign). */
function mensaje(entrada) {
    const d = datos(entrada);
    return `BeZhas · certificado de análisis v1\nsha256: ${d.sha256}\nproducto: ${d.producto}\nlote: ${d.lote}`;
}

function firmanteDe(d, firma) {
    try {
        return ethers.verifyMessage(mensaje(d), firma);
    } catch (err) {
        if (err instanceof CertificadoError) throw err;
        throw new CertificadoError('CERT_FIRMA', 'La firma no es válida');
    }
}

const documentoDe = (d, firmante, firma) => ({ ...d, firmante, firma });

async function registrar(appId, entrada) {
    const d = datos(entrada);
    const firmante = firmanteDe(d, entrada.firma);
    if (firmante.toLowerCase() !== String(entrada.laboratorio || '').toLowerCase()) {
        throw new CertificadoError('CERT_FIRMANTE', 'La firma no corresponde a la dirección del laboratorio indicada');
    }

    const sal = crypto.randomBytes(32);
    const hoja = `0x${anchor.hojaDe({ tipo: TIPO, documento: documentoDe(d, firmante, entrada.firma), sal }).toString('hex')}`;
    const client = await getClient();
    try {
        await client.query('BEGIN');
        const { rows: [h] } = await client.query(
            `INSERT INTO erp_anchor_leaves (app_id, connection_id, tipo, doc_ref, leaf, salt_enc)
             VALUES ($1, NULL, $2, $3, $4, $5) RETURNING id`,
            [appId, TIPO, d.lote, hoja, encryptSecret(sal.toString('hex'))],
        );
        const { rows } = await client.query(
            `INSERT INTO lab_certificates (app_id, sha256, producto, lote, firmante, firma, leaf_id)
             VALUES ($1, $2, $3, $4, $5, $6, $7)
             ON CONFLICT (sha256, firmante, producto, lote) DO NOTHING
             RETURNING id, created_at`,
            [appId, d.sha256, d.producto, d.lote, firmante, entrada.firma, h.id],
        );
        // Ya registrado: se deshace también la hoja para no anclar duplicados.
        await client.query(rows[0] ? 'COMMIT' : 'ROLLBACK');
        return {
            registrado: true, yaExistia: !rows[0], ...d, firmante,
            estado: rows[0] ? 'pendiente de anclaje' : 'consulta su estado con bezhas_certificate_verify',
            aviso: AVISO,
        };
    } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        throw err;
    } finally {
        client.release();
    }
}

async function verificar({ sha256, laboratorio }) {
    const { sha256: h } = datos({ sha256, producto: '-', lote: '-' });
    const esperado = laboratorio ? String(laboratorio).toLowerCase() : null;
    const { rows } = await query(
        `SELECT app_id, sha256, producto, lote, firmante, firma, leaf_id, created_at
           FROM lab_certificates
          WHERE sha256 = $1 AND ($2::text IS NULL OR lower(firmante) = $2)
          ORDER BY created_at LIMIT $3`,
        [h, esperado, MAX_RESULTADOS],
    );

    const registros = [];
    for (const r of rows) {
        const prueba = await anchor.pruebaDe(r.app_id, r.leaf_id);
        let integro = false;
        if (prueba) {
            const d = { sha256: r.sha256, producto: r.producto, lote: r.lote };
            const hoja = anchor.hojaDe({ tipo: TIPO, documento: documentoDe(d, r.firmante, r.firma), sal: prueba.salt });
            integro = `0x${hoja.toString('hex')}` === prueba.leaf && firmanteDe(d, r.firma) === r.firmante
                && prueba.valid !== false;
        }
        const polygon = prueba?.networks?.polygon;
        const anclado = integro && polygon?.status === 'confirmed';
        registros.push({
            producto: r.producto, lote: r.lote, firmante: r.firmante, registradoEn: r.created_at,
            integro, anclado,
            ...(anclado ? { transaccion: polygon.explorer, hoja: prueba.leaf, prueba: prueba.proof } : {}),
        });
    }
    return {
        encontrado: registros.length > 0, sha256: h, registros,
        ...(registros.length ? {} : { detalle: 'No hay ningún certificado registrado con esa huella y laboratorio.' }),
        aviso: AVISO,
    };
}

module.exports = { mensaje, registrar, verificar, CertificadoError, TIPO };
