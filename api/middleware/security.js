/**
 * Security middleware — RBAC, audit logging, per-enterprise rate limiting.
 */
const jwt    = require('jsonwebtoken');
const { ethers } = require('ethers');
const { query } = require('../db/pool');
const { checkRateLimit } = require('../cache/redis');
const { JWT_SECRET, AUTH_BYPASS, JWT_ISSUER, JWT_AUDIENCE, JWT_STRICT_CLAIMS } = require('../config/secrets');
const { consumeNonce, extractNonce } = require('../utils/walletNonce');
const apiPQC = require('../lib/apiPQC');

// ── JWT authentication ──
function authenticateToken(req, res, next) {
    // Auth bypass: ONLY when explicitly opted in (AUTH_BYPASS=true, non-prod).
    // Impossible in production — see config/secrets.js.
    if (AUTH_BYPASS) {
        req.user = { address: '0xDev0000000000000000000000000000000000001', userId: 1, role: 'admin' };
        return next();
    }

    const authHeader = req.headers['authorization'];
    const token = authHeader && authHeader.split(' ')[1];

    if (!token) return res.status(401).json({ error: 'Access token required' });

    // `algorithms` fijado a propósito: sin él, la librería acepta cualquier
    // algoritmo compatible con la clave y se abre la puerta a la confusión de
    // algoritmo. Los tokens se firman con HS256 (secreto simétrico), así que
    // ese es el único que debe validarse.
    jwt.verify(token, JWT_SECRET, { algorithms: ['HS256'] }, (err, user) => {
        if (err) return res.status(403).json({ error: 'Invalid or expired token' });

        // Verificación PQC out-of-band: firma viaja en headers X-PQC-*.
        // Tokens sin headers PQC pasan durante la migración (legacy).
        const { sig: pqcSig, pub: pqcPub } = apiPQC.extractFromHeaders(req.headers);
        const pqcResult = pqcSig && pqcPub
          ? apiPQC.verifyToken(token, pqcSig, pqcPub)
          : { valid: false, reason: 'no-pqc-headers' };

        // Solo se confía en la clave del propio servidor (ver lib/apiPQC.js).
        if (pqcResult.reject) {
            return res.status(401).json({ error: 'Firma post-cuántica inválida', code: 'PQC_INVALID', reason: pqcResult.reason });
        }

        // Emisor y audiencia: si el token los trae deben ser los nuestros; si no los trae (token anterior a esta
        // comprobación) sólo se acepta mientras JWT_STRICT_CLAIMS no esté activo.
        const audOk = user.aud === undefined ? !JWT_STRICT_CLAIMS : [].concat(user.aud).includes(JWT_AUDIENCE);
        const issOk = user.iss === undefined ? !JWT_STRICT_CLAIMS : user.iss === JWT_ISSUER;
        if (!audOk || !issOk) return res.status(403).json({ error: 'Invalid or expired token' });

        // Tokens que comparten secreto pero no son de sesión: el de servicio (espejo HITL → business-ops) y los de
        // refresco no sirven para llamar a la API, ni siquiera sin iss/aud.
        if (user.type === 'refresh' || user.role === 'service') return res.status(403).json({ error: 'Invalid or expired token' });

        req.user = user;
        req.pqcVerified = pqcResult.valid;
        next();
    });
}

// ── Wallet signature verification ──
async function verifyWalletSignature(req, res, next) {
    try {
        const { address, signature, message } = req.body;
        if (!address || !signature || !message) {
            return res.status(400).json({ error: 'Address, signature, and message required' });
        }

        // 1) Cryptographic check: signature was produced by `address`.
        const recoveredAddress = ethers.verifyMessage(message, signature);
        if (recoveredAddress.toLowerCase() !== address.toLowerCase()) {
            return res.status(401).json({ error: 'Invalid signature' });
        }

        // 2) Anti-replay: the signed message must carry a server-issued, single-use
        //    nonce that we now atomically consume. Without this, any captured
        //    signature could be replayed forever. Skipped only under explicit dev bypass.
        if (!AUTH_BYPASS) {
            const presentedNonce = extractNonce(message);
            if (!presentedNonce) {
                return res.status(401).json({ error: 'Login message missing nonce. Request one at GET /auth/nonce.' });
            }
            const storedNonce = await consumeNonce(address);
            if (!storedNonce || storedNonce !== presentedNonce) {
                return res.status(401).json({ error: 'Invalid, expired, or already-used nonce. Request a new one at GET /auth/nonce.' });
            }
        }

        req.walletAddress = address;
        next();
    } catch (error) {
        return res.status(401).json({ error: 'Signature verification failed' });
    }
}

// ── Role-based access control ──
function requireRole(...roles) {
    return async (req, res, next) => {
        if (!req.user || !req.user.address) {
            return res.status(401).json({ error: 'Authentication required' });
        }

        const { rows } = await query(
            'SELECT role FROM users WHERE wallet_address = $1',
            [req.user.address]
        );

        if (rows.length === 0) {
            return res.status(403).json({ error: 'User not found' });
        }

        const userRole = rows[0].role;
        if (!roles.includes(userRole)) {
            return res.status(403).json({ error: `Role '${userRole}' not authorized. Required: ${roles.join(', ')}` });
        }

        req.user.role = userRole;
        next();
    };
}

// ── Role-based access control, scoped to an organization ──
// A user's role in `users.role` is platform-wide (admin/enterprise/...); their
// role *inside a given company* (owner/admin/developer/auditor/financial/
// operator) lives in `organization_members` instead, since the same person
// can hold different roles in different organizations. Expects the route to
// carry the org id as `req.params.orgId`. Platform admins always pass, so
// support can act on any organization without needing a membership row.
function requireOrgRole(...roles) {
    return async (req, res, next) => {
        if (!req.user || !req.user.userId) {
            return res.status(401).json({ error: 'Authentication required' });
        }

        const orgId = req.params.orgId;
        if (!orgId) {
            return res.status(400).json({ error: 'Organization id required' });
        }

        if (req.user.role === 'admin') {
            req.orgRole = 'admin';
            return next();
        }

        const { rows } = await query(
            `SELECT role FROM organization_members
             WHERE organization_id = $1 AND user_id = $2 AND status = 'active'`,
            [orgId, req.user.userId]
        );

        if (rows.length === 0) {
            return res.status(403).json({ error: 'Not a member of this organization' });
        }

        const orgRole = rows[0].role;
        if (!roles.includes(orgRole)) {
            return res.status(403).json({ error: `Role '${orgRole}' not authorized. Required: ${roles.join(', ')}` });
        }

        req.orgRole = orgRole;
        next();
    };
}

// ── Per-enterprise Redis rate limiting ──
function enterpriseRateLimit(limit = 100, windowSec = 60) {
    return async (req, res, next) => {
        const key = req.user?.address || req.ip;
        const result = await checkRateLimit(`rl:${key}`, limit, windowSec);
        if (!result.allowed) {
            return res.status(429).json({ error: 'Rate limit exceeded', remaining: result.remaining });
        }
        next();
    };
}

// Reads (GET) of these path segments are security-sensitive and must be audited too.
const SENSITIVE_READ_PATTERNS = [
    /\/wallet/i, /\/treasury/i, /\/admin/i, /\/keys?/i, /\/secrets?/i,
    /\/validators?/i, /\/transactions?/i, /\/vault/i, /\/config/i,
];

// ── Audit logger ──
async function auditLog(req, res, next) {
    const start = Date.now();

    res.on('finish', async () => {
        try {
            const duration = Date.now() - start;
            const address = req.user?.address || 'anonymous';
            const isSensitiveRead = req.method === 'GET'
                && SENSITIVE_READ_PATTERNS.some((re) => re.test(req.originalUrl));
            if (req.method !== 'GET' || isSensitiveRead) {
                await query(
                    `INSERT INTO ai_logs (module, action, severity, input_data, output_data, processing_ms)
                     VALUES ($1, $2, $3, $4, $5, $6)`,
                    [
                        'audit',
                        `${req.method} ${req.originalUrl}`,
                        res.statusCode >= 400 ? 'warning' : 'info',
                        JSON.stringify({ address, ip: req.ip }),
                        JSON.stringify({ status: res.statusCode }),
                        duration,
                    ]
                );
            }
        } catch (err) {
            // Non-blocking audit — don't crash the request
        }
    });
    next();
}

/**
 * Express 4 NO captura los rechazos de un middleware `async`: una consulta que falla (p. ej. un timeout de la base de
 * datos) quedaba como `unhandledRejection` y en producción el proceso sale (index.js), tumbando el servicio para TODOS
 * los clientes. Aquí el fallo de una dependencia se convierte en un 503 de esa petición y el proceso sigue vivo.
 */
function asyncSeguro(fn) {
    return function middlewareSeguro(req, res, next) {
        const fallo = (err) => {
            require('../utils/logger').error({ error: err?.message, ruta: req.originalUrl?.split('?')[0] }, 'Middleware de seguridad: dependencia no disponible');
            if (!res.headersSent) {
                res.status(503).json({ error: 'Servicio temporalmente no disponible. Inténtalo de nuevo en un momento.', code: 'DEPENDENCY_UNAVAILABLE' });
            }
        };
        try {
            return Promise.resolve(fn(req, res, next)).catch(fallo);
        } catch (err) {
            return fallo(err);
        }
    };
}

module.exports = {
    authenticateToken,
    verifyWalletSignature: asyncSeguro(verifyWalletSignature),
    requireRole: (...roles) => asyncSeguro(requireRole(...roles)),
    requireOrgRole: (...roles) => asyncSeguro(requireOrgRole(...roles)),
    enterpriseRateLimit: (...args) => asyncSeguro(enterpriseRateLimit(...args)),
    auditLog: asyncSeguro(auditLog),
    asyncSeguro,
};
