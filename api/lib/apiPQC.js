/**
 * api/lib/apiPQC.js — Singleton PQC (ML-DSA-65 / Dilithium3) para el servidor API.
 *
 * Diseño out-of-band: el JWT nunca se modifica.
 * Dilithium3 firma el JWT completo como bytes UTF-8.
 * La firma viaja junto al JWT (no dentro de él), sin alterar el JWT (HS256).
 *
 * Confianza: SOLO se verifica contra la clave pública de este servidor. La clave
 * que envía el cliente es un identificador, nunca la raíz de confianza (si no,
 * cualquiera podría firmar con su propio par de claves).
 *   - Con BEZHAS_PQC_SEED (clave persistente): clave ajena o firma mala → rechazo.
 *   - Sin seed (clave efímera): una clave ajena puede ser de otra instancia o de
 *     un arranque anterior; no se rechaza, pero la petición queda NO verificada.
 * La capa sigue siendo opcional: no sustituye al JWT ni protege contra un
 * atacante que simplemente omita las cabeceras PQC.
 *
 * Flujo de login:
 *   const token = jwt.sign(payload, JWT_SECRET);
 *   const { sig, pub } = apiPQC.signToken(token);
 *   res.json({ token, pqc: { sig, pub, alg: 'ML-DSA-65' } });
 *
 * Flujo de verificación REST:
 *   jwt.verify(token, JWT_SECRET)                        ← HS256
 *   apiPQC.verifyToken(token, pqcSig, pqcPub)           ← ML-DSA-65
 *
 * Flujo WebSocket:
 *   ws://host/room?token=JWT&pqcSig=SIG&pqcPub=PUB
 *
 * Flujo cliente (SubApps):
 *   Authorization: Bearer <token>
 *   X-PQC-Signature: <sig>        ← base64url
 *   X-PQC-Pubkey: <pub>           ← hex
 *
 * NUNCA persiste a disco — seed opcional vía BEZHAS_PQC_SEED (hex 64 chars).
 * Estándar: NIST FIPS 204 (ML-DSA-65 / Dilithium3).
 */

'use strict';

const { ml_dsa65 } = require('@noble/post-quantum/ml-dsa.js');
const crypto       = require('crypto');

// ─── Estado singleton ────────────────────────────────────────────────────────

let _publicKey = null;
let _secretKey = null;
let _initAt    = null;
let _persistent = false;

function _ensureInit() {
  if (_publicKey) return;

  const seedHex = process.env.BEZHAS_PQC_SEED;
  let seed;

  if (seedHex) {
    if (seedHex.length !== 64) throw new Error('BEZHAS_PQC_SEED debe ser hex de 32 bytes (64 chars)');
    seed = Buffer.from(seedHex, 'hex');
  } else {
    seed = crypto.randomBytes(32);
  }

  const keys = ml_dsa65.keygen(seed);
  _publicKey  = keys.publicKey;
  _secretKey  = keys.secretKey;
  _initAt     = new Date().toISOString();
  _persistent = !!seedHex;

  const mode = seedHex ? 'determinista (BEZHAS_PQC_SEED)' : 'aleatoria (efímera)';
  console.log(`[PQC] ML-DSA-65 inicializado (${mode}) — pub: ${Buffer.from(_publicKey).toString('hex').slice(0, 16)}…`);
}

// ─── API pública ─────────────────────────────────────────────────────────────

/**
 * Firma el JWT completo (los 3 segmentos como string UTF-8) con Dilithium3.
 * El JWT NO se modifica — solo se produce una firma externa.
 *
 * @param {string} token — JWT estándar (header.payload.firma)
 * @returns {{ sig: string, pub: string }}
 *   sig — firma Dilithium3 en base64url
 *   pub — clave pública del servidor en hex
 */
function signToken(token) {
  _ensureInit();
  if (!token || typeof token !== 'string') throw new Error('signToken: token debe ser un string no vacío');

  const message = Buffer.from(token, 'utf8');
  const sig     = ml_dsa65.sign(message, _secretKey);

  return {
    sig: _b64url(sig),
    pub: Buffer.from(_publicKey).toString('hex'),
  };
}

/**
 * Verifica la firma ML-DSA-65 sobre el JWT contra la clave de ESTE servidor.
 *
 * @param {string} token  — JWT original (no modificado)
 * @param {string} sig    — Firma en base64url
 * @param {string} pub    — Clave pública que declara el cliente, en hex
 * @returns {{ valid: boolean, reject?: boolean, alg?: string, reason?: string }}
 *   reject — true si la petición debe rechazarse (no solo quedar sin verificar)
 */
function verifyToken(token, sig, pub) {
  _ensureInit();
  if (!token) return { valid: false, reason: 'no-token' };
  if (!sig)   return { valid: false, reason: 'no-pqc-sig' };
  if (!pub)   return { valid: false, reason: 'no-pqc-pub' };

  if (String(pub).toLowerCase() !== getPublicKeyHex()) {
    return { valid: false, reject: _persistent, reason: 'untrusted-pqc-pub' };
  }

  try {
    const message  = Buffer.from(token, 'utf8');
    const sigBytes = Buffer.from(_unb64url(sig), 'base64');

    // API @noble/post-quantum v0.6.x: verify(sig, msg, publicKey)
    const ok = ml_dsa65.verify(sigBytes, message, _publicKey);
    return ok
      ? { valid: true, alg: 'ML-DSA-65' }
      : { valid: false, reject: true, alg: 'ML-DSA-65', reason: 'bad-pqc-signature' };
  } catch (err) {
    return { valid: false, reject: true, reason: err.message };
  }
}

/**
 * Extrae los parámetros PQC de los headers HTTP de una request.
 * @returns {{ sig: string|null, pub: string|null }}
 */
function extractFromHeaders(headers) {
  return {
    sig: headers['x-pqc-signature'] || null,
    pub: headers['x-pqc-pubkey']    || null,
  };
}

/**
 * Extrae los parámetros PQC de los query params de una URL (para WebSocket).
 * @returns {{ sig: string|null, pub: string|null }}
 */
function extractFromQuery(query) {
  return {
    sig: query.pqcSig || null,
    pub: query.pqcPub || null,
  };
}

/** Devuelve la clave pública del servidor en hex */
function getPublicKeyHex() {
  _ensureInit();
  return Buffer.from(_publicKey).toString('hex');
}

/** Info para el endpoint GET /auth/pqc-pubkey y health checks */
function getInfo() {
  _ensureInit();
  return {
    algorithm:  'ML-DSA-65',
    standard:   'NIST FIPS 204 (ML-DSA)',
    publicKey:  getPublicKeyHex(),
    persistent: _persistent,
    initAt:     _initAt,
    transport:  'out-of-band',
  };
}

// ─── Helpers ─────────────────────────────────────────────────────────────────

function _b64url(data) {
  return Buffer.from(data).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=/g, '');
}

function _unb64url(str) {
  const pad = str.length % 4;
  return str.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat(pad ? 4 - pad : 0);
}

module.exports = { signToken, verifyToken, extractFromHeaders, extractFromQuery, getPublicKeyHex, getInfo };
