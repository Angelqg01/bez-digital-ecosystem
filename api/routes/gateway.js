/**
 * routes/gateway.js — BeZhas Unified Gateway
 * 
 * Central entry point for all cross-app API calls.
 * External apps (DeFi, App, Web3) authenticate via API key + optional JWT,
 * then access Core services through scoped endpoints.
 * 
 * Route groups:
 *   /api/gateway/v1/sso/*        — SSO login, refresh, logout
 *   /api/gateway/v1/wallet/*     — Wallet balances, transfers
 *   /api/gateway/v1/staking/*    — Staking positions, stake/unstake
 *   /api/gateway/v1/farming/*    — LP farming positions
 *   /api/gateway/v1/governance/* — Proposals, voting
 *   /api/gateway/v1/bridge/*     — Cross-chain bridge operations
 *   /api/gateway/v1/treasury/*   — DAO treasury data
 *   /api/gateway/v1/token/*      — Token info, balances, distribution
 *   /api/gateway/v1/contracts/*  — Contract ABIs, addresses, calls
 *   /api/gateway/v1/subscription/* — Plan, quote, SubApp entitlements
 *   /api/gateway/v1/webhooks/*   — Outbound signed payment events (register, deliveries, retry)
 */
const { Router } = require('express');
const { precioUsd, bezPublicado } = require('../config/bez-price');
const { chainCall } = require('../utils/chainCall');
const rateLimit = require('express-rate-limit');
const { body, param, query: query_, validationResult } = require('express-validator');
const { requireScope, authenticateSSOToken } = require('../middleware/gateway-auth');
const { requireAddressAccess, exigirTitularidadEnCuerpo, puedeAcceder } = require('../middleware/address-access');
const bridgePolicy = require('../config/bridge-policy');
const { ethers } = require('ethers');
const { cadenaOResponder400, cadenaPorDefecto } = require('../config/chain-policy');
const killSwitch = require('../services/killSwitch');
const { resolverPlan } = require('../middleware/resolve-plan');
const { buscarConocimiento } = require('../services/knowledge/search');
const { meterUsage } = require('../middleware/gateway-metering');
const { autenticarConPlan, autenticarSinCupo } = require('../middleware/plan-limits');
const { cupoAcciones } = require('../services/aiActionQuota');
const ssoService = require('../services/ssoService');
const walletService = require('../services/walletService');
const contractService = require('../services/contractService');
const { query, getClient } = require('../db/pool');
const bcrypt = require('bcryptjs');
const crypto = require('crypto');
const { validarDestinoPublico } = require('../utils/safeFetch');
const { INTERNAL_API_KEY } = require('../config/secrets');

/** Comparación en tiempo constante para secretos compartidos. */
function timingSafeMatch(provided, expected) {
    if (typeof provided !== 'string' || typeof expected !== 'string') return false;
    const a = Buffer.from(provided);
    const b = Buffer.from(expected);
    if (a.length !== b.length) return false;
    return crypto.timingSafeEqual(a, b);
}
const { STRIPE_PAYMENT_LINKS, getStripePaymentLink } = require('../config/stripe-payment-links');
const { BANK_TRANSFER_DETAILS } = require('../config/bank-transfer-details');
const { calculateFeeBreakdown } = require('../config/tokenomics');
const { PLANS, CORE_SUBAPPS, ACTIVATABLE_SUBAPPS, calculateSubscription } = require('../config/plans');
const { settlePayment, refundPayment } = require('../services/paymentSettlement');
const complianceGate = require('../services/complianceGate');
const diditAdapter = require('../services/kyc/diditAdapter');
const bezPayOrders = require('../services/bezPayOrders');
const { getEurUsdRate } = require('../services/fxService');
const paymentWebhooks = require('../services/paymentWebhooks');
const logger = require('pino')({ level: 'info', name: 'gateway' });

const router = Router();

// Medición de uso API-SDK para apps en plan Starter (pago por uso).
// No-op para cualquier request sin req.registeredApp (SSO, internal-key,
// checkout público) — meterUsage lee req.registeredApp de forma perezosa
// en res.on('finish'), así que da igual que corra antes que authenticateGateway
// en la cadena de cada ruta: para entonces el auth ya habrá poblado el request.
router.use(meterUsage('api_call'));

// BEZ Token resolution: v1 vive SÓLO en Polygon (0xEcBa…11A8, verificado en
// Sourcify/Blockscout). En BSC no hay contrato BEZ (comprobado on-chain el
// 2026-09-18): tratar 56 como red «de producción de BEZ» construía llamadas a
// una dirección sin código, que no revierten y no mueven nada.
const BEZ_COIN_V1_ADDRESS = '0xEcBa873B534C54DE2B62acDE232ADCa4369f11A8';
const PRODUCTION_CHAINS = [137];
function resolveBEZToken(chainId) {
    return PRODUCTION_CHAINS.includes(chainId) ? 'BEZCoin' : 'BEZCoinV2';
}

async function resolvePrimaryWallet(req, explicitAddress) {
    if (explicitAddress) return explicitAddress;
    if (!req.user?.userId) return null;
    const safeWallet = await walletService.ensureFiatSafeWalletForUser(req.user.userId);
    return safeWallet.smartWalletAddress || safeWallet.ownerAddress;
}

const requirePaymentSettlementKey = (req, res, next) => {
    const key = req.headers['authorization']?.replace('Bearer ', '') || req.headers['x-internal-key'];
    // La clave se toma de config/secrets.js (que se niega a arrancar en
    // producción con la de desarrollo); resolverla aquí a mano reintroducía
    // 'dev-internal-key' si NODE_ENV no estaba puesto, y esto liquida pagos.
    if (!INTERNAL_API_KEY || !key || !timingSafeMatch(key, INTERNAL_API_KEY)) {
        return res.status(401).json({ error: 'Internal settlement auth required' });
    }
    next();
};

/**
 * Kill switch en las rutas heredadas que abren órdenes de dinero. Lee la caché
 * en memoria (la refresca killSwitch.iniciar() al arrancar): estas rutas no
 * pueden añadir una consulta sin descolocar sus propios tests. El camino
 * completo —política, límites, riesgo, aprobación firmada— es /tx/intents.
 */
function bloqueadoPorEmergencia(req, res, rail) {
    const { estado } = killSwitch.consultarCache({ appId: req.registeredApp?.id, rail });
    if (estado === 'LOCKDOWN' || estado === 'UNKNOWN') {
        res.status(423).json({ error: 'Operativa bloqueada temporalmente por seguridad.', code: 'LOCKDOWN' });
        return true;
    }
    return false;
}

// Validation helper
const validate = (req, res) => {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
        res.status(400).json({ errors: errors.array() });
        return false;
    }
    return true;
};

async function buildUnsignedContractTx(contractName, method, args = [], value = '0', chainId) {
    const { ethers } = require('ethers');
    const address = await contractService.getContractAddress(contractName, chainId);
    if (!address) return null;
    const abi = contractService.loadABI(contractName);
    const iface = new ethers.Interface(abi);
    return {
        to: address,
        data: iface.encodeFunctionData(method, args),
        value,
        chainId: chainId || cadenaPorDefecto(),
        contract: contractName,
        method,
    };
}

// ═══════════════════════════════════════════════════════════
//  SSO — Single Sign-On (no API key required, only wallet signature)
// ═══════════════════════════════════════════════════════════

/**
 * POST /sso/login — Wallet-based login that returns cross-app JWT.
 */
router.post('/sso/login', [
    body('walletAddress').isEthereumAddress(),
    body('signature').isLength({ min: 1 }),
    body('message').isLength({ min: 1 }),
    body('appOrigin').isIn(['core', 'defi', 'app', 'web3']),
], async (req, res) => {
    if (!validate(req, res)) return;

    try {
        const { ethers } = require('ethers');
        const { walletAddress, signature, message, appOrigin } = req.body;

        // Verify wallet signature
        const recovered = ethers.verifyMessage(message, signature);
        if (recovered.toLowerCase() !== walletAddress.toLowerCase()) {
            return res.status(401).json({ error: 'Invalid wallet signature' });
        }

        // Issue SSO tokens
        const result = await ssoService.issueToken({ walletAddress, appOrigin });
        logger.info({ walletAddress, appOrigin }, 'SSO login successful');
        res.json({ success: true, ...result });
    } catch (error) {
        logger.error({ error: error.message }, 'SSO login failed');
        res.status(500).json({ error: 'Login failed' });
    }
});

router.post('/sso/fiat/register', [
    body('email').isEmail(),
    body('password').isLength({ min: 8 }),
    body('username').optional().isLength({ min: 3, max: 40 }),
    body('appOrigin').isIn(['core', 'defi', 'app', 'web3']),
], async (req, res) => {
    if (!validate(req, res)) return;

    try {
        const crypto = require('crypto');
        const email = String(req.body.email).trim().toLowerCase();
        const provisionalAddress = `0x${crypto.createHash('sha256').update(`fiat:${email}:${Date.now()}`).digest('hex').slice(0, 40)}`;
        const passwordHash = await bcrypt.hash(req.body.password, 12);

        const { rows } = await query(
            `INSERT INTO users (wallet_address, primary_wallet_address, username, email, password_hash,
                                auth_type, custody_mode, last_login)
             VALUES ($1, $1, $2, $3, $4, 'fiat', 'managed', NOW())
             RETURNING id`,
            [provisionalAddress.toLowerCase(), req.body.username || null, email, passwordHash]
        );

        const safeWallet = await walletService.ensureFiatSafeWalletForUser(rows[0].id);
        const result = await ssoService.issueToken({
            walletAddress: safeWallet.ownerAddress,
            appOrigin: req.body.appOrigin,
        });

        res.status(201).json({ success: true, ...result, safeWallet });
    } catch (error) {
        if (error.code === '23505') return res.status(409).json({ error: 'Email already registered' });
        logger.error({ error: error.message }, 'FIAT SSO registration failed');
        res.status(500).json({ error: 'FIAT registration failed' });
    }
});

router.post('/sso/fiat/login', [
    body('email').isEmail(),
    body('password').isLength({ min: 1 }),
    body('appOrigin').isIn(['core', 'defi', 'app', 'web3']),
], async (req, res) => {
    if (!validate(req, res)) return;

    try {
        const email = String(req.body.email).trim().toLowerCase();
        const { rows } = await query(
            `SELECT id, password_hash
             FROM users
             WHERE LOWER(email) = $1 AND auth_type IN ('fiat', 'hybrid')
             LIMIT 1`,
            [email]
        );
        if (rows.length === 0 || !rows[0].password_hash) {
            return res.status(401).json({ error: 'Invalid credentials' });
        }

        const ok = await bcrypt.compare(req.body.password, rows[0].password_hash);
        if (!ok) return res.status(401).json({ error: 'Invalid credentials' });

        const safeWallet = await walletService.ensureFiatSafeWalletForUser(rows[0].id);
        const result = await ssoService.issueToken({
            walletAddress: safeWallet.ownerAddress,
            appOrigin: req.body.appOrigin,
        });

        res.json({ success: true, ...result, safeWallet });
    } catch (error) {
        logger.error({ error: error.message }, 'FIAT SSO login failed');
        res.status(500).json({ error: 'FIAT login failed' });
    }
});

/**
 * POST /sso/refresh — Refresh SSO token (supports cross-app navigation).
 */
router.post('/sso/refresh', [
    body('refreshToken').isLength({ min: 1 }),
    body('appOrigin').optional().isIn(['core', 'defi', 'app', 'web3']),
], async (req, res) => {
    if (!validate(req, res)) return;

    try {
        const result = await ssoService.refreshToken(req.body.refreshToken, req.body.appOrigin);
        res.json({ success: true, ...result });
    } catch (error) {
        res.status(401).json({ error: error.message });
    }
});

/**
 * POST /sso/logout — Revoke all sessions for the user.
 */
router.post('/sso/logout', authenticateSSOToken, async (req, res) => {
    try {
        await ssoService.revokeAllSessions(req.user.userId);
        res.json({ success: true, message: 'All sessions revoked' });
    } catch (error) {
        res.status(500).json({ error: 'Logout failed' });
    }
});

/**
 * GET /sso/me — Get current user info from SSO token.
 */
router.get('/sso/me', authenticateSSOToken, async (req, res) => {
    try {
        const { rows } = await query(
            `SELECT id, wallet_address, username, email, role, avatar_url, created_at, last_login
             FROM users WHERE id = $1`,
            [req.user.userId]
        );
        if (rows.length === 0) return res.status(404).json({ error: 'User not found' });
        res.json({ success: true, user: rows[0] });
    } catch (error) {
        res.status(500).json({ error: 'Failed to fetch user' });
    }
});

// ═══════════════════════════════════════════════════════════
//  WALLET — Balance, transfers, history
// ═══════════════════════════════════════════════════════════

router.get('/wallet/balance/:address', autenticarConPlan, requireScope('wallet'), requireAddressAccess(), async (req, res) => {
    try {
        const balance = await walletService.getBalance(req.params.address);
        res.json({ success: true, ...balance });
    } catch (error) {
        res.status(500).json({ error: 'Failed to get balance' });
    }
});

router.get('/wallet/me', autenticarConPlan, requireScope('wallet'), async (req, res) => {
    try {
        if (!req.user?.userId) {
            return res.status(400).json({ error: 'User JWT required for /wallet/me' });
        }
        const safeWallet = await walletService.ensureFiatSafeWalletForUser(req.user.userId);
        const address = safeWallet.smartWalletAddress || safeWallet.ownerAddress;
        const balance = await walletService.getBalance(address);
        res.json({ success: true, safeWallet, balance });
    } catch (error) {
        res.status(500).json({ error: 'Failed to get user wallet', message: error.message });
    }
});

router.get('/wallet/history/:address', autenticarConPlan, requireScope('wallet'), requireAddressAccess(), async (req, res) => {
    try {
        const limit = Math.min(parseInt(req.query.limit) || 20, 100);
        const offset = parseInt(req.query.offset) || 0;
        const { rows } = await query(
            `SELECT tx_hash, from_address, to_address, value_wei, status, created_at
             FROM transactions
             WHERE from_address = $1 OR to_address = $1
             ORDER BY created_at DESC LIMIT $2 OFFSET $3`,
            [req.params.address.toLowerCase(), limit, offset]
        );
        res.json({ success: true, transactions: rows, limit, offset });
    } catch (error) {
        res.status(500).json({ error: 'Failed to get transaction history' });
    }
});

// ═══════════════════════════════════════════════════════════
//  STAKING — Positions, stake, unstake, rewards
// ═══════════════════════════════════════════════════════════

router.get('/staking/positions/:address', autenticarConPlan, requireScope('staking'), requireAddressAccess(), async (req, res) => {
    try {
        const chainId = cadenaOResponder400(res, req.query.chainId);
        if (chainId === null) return;
        try {
            const info = await contractService.getStakingInfo(req.params.address);
            const hasPosition = parseFloat(info.stakedAmount || '0') > 0 || parseFloat(info.rewards || '0') > 0;
            return res.json({
                success: true,
                source: 'onchain',
                chainId,
                positions: hasPosition ? [{
                    positionId: `${chainId}:${req.params.address.toLowerCase()}:staking`,
                    amount: info.stakedAmount,
                    rewards: info.rewards,
                    baseEarned: info.baseEarned,
                    boostBps: info.boostBps,
                    validatorTier: info.validatorTier,
                    isValidator: info.isValidator,
                    startDate: null,
                    status: 'active',
                }] : [],
                totalStaked: info.stakedAmount,
                totalRewards: info.rewards,
            });
        } catch (onchainError) {
            logger.warn({ error: onchainError.message }, 'Staking on-chain read unavailable, falling back to DB');
        }

        const { rows } = await query(
            `SELECT sp.*, u.username FROM staking_positions sp
             LEFT JOIN users u ON sp.user_id = u.id
             WHERE sp.wallet_address = $1 AND sp.is_active = TRUE
             ORDER BY sp.staked_at DESC`,
            [req.params.address.toLowerCase()]
        );
        const totalStaked = rows.reduce((sum, r) => sum + parseFloat(r.amount_staked || 0), 0);
        const totalRewards = rows.reduce((sum, r) => sum + parseFloat(r.rewards_earned || 0), 0);
        res.json({ success: true, positions: rows, totalStaked, totalRewards });
    } catch (error) {
        res.status(500).json({ error: 'Failed to get staking positions' });
    }
});

router.post('/staking/stake', autenticarConPlan, requireScope('staking'), [
    body('walletAddress').isEthereumAddress(),
    body('amount').isFloat({ min: 0.001 }),
], async (req, res) => {
    if (!validate(req, res)) return;

    try {
        const { walletAddress, amount } = req.body;
        // Se hace staking EN NOMBRE de walletAddress (y sin cadena, se registra
        // una posición a su nombre): hay que acreditar que es de quien llama.
        if (!(await exigirTitularidadEnCuerpo(req, res, walletAddress))) return;
        const chainId = cadenaOResponder400(res, req.body.chainId);
        if (chainId === null) return;
        const { ethers } = require('ethers');
        const txRequest = await buildUnsignedContractTx('StakingPool', 'stake', [ethers.parseEther(String(amount))], '0', chainId);

        if (txRequest) {
            return res.json({
                success: true,
                mode: 'onchain',
                walletAddress,
                amount,
                txRequest,
                requiredApproval: {
                    contract: resolveBEZToken(txRequest.chainId),
                    spender: txRequest.to,
                    amount,
                },
                nextAction: 'wallet_sign_and_send',
            });
        }

        // Sin contrato de staking en esta cadena (hoy, Polygon) NO se crea una
        // posición contable: no bloquea BEZ, no genera recompensas y la web la
        // presentaba como «Staked successfully». Quien quiera el libro interno
        // (desarrollo, demos) lo activa a propósito.
        if (process.env.STAKING_OFFCHAIN_LEDGER !== 'true') {
            return res.status(503).json({
                error: 'Staking not available on this network yet',
                code: 'STAKING_NOT_AVAILABLE',
                message: 'El contrato de staking de BEZ aún no está desplegado en esta red. No se ha registrado ni movido nada.',
            });
        }

        const { rows: userRows } = await query(
            'SELECT id FROM users WHERE wallet_address = $1', [walletAddress.toLowerCase()]
        );
        const userId = userRows.length > 0 ? userRows[0].id : null;

        const { rows } = await query(
            `INSERT INTO staking_positions (user_id, wallet_address, amount_staked)
             VALUES ($1, $2, $3)
             RETURNING *`,
            [userId, walletAddress.toLowerCase(), amount]
        );

        logger.info({ walletAddress, amount }, 'Staking position created via gateway');
        res.json({ success: true, position: rows[0] });
    } catch (error) {
        res.status(500).json({ error: 'Staking failed' });
    }
});

router.post('/staking/unstake', autenticarConPlan, requireScope('staking'), [
    body('positionId').optional().isString(),
    body('amount').optional().isFloat({ min: 0.001 }),
], async (req, res) => {
    if (!validate(req, res)) return;

    try {
        const { ethers } = require('ethers');
        if (req.body.amount) {
            const chainId = cadenaOResponder400(res, req.body.chainId);
            if (chainId === null) return;
            const txRequest = await buildUnsignedContractTx('StakingPool', 'withdraw', [ethers.parseEther(String(req.body.amount))], '0', chainId);
            if (txRequest) {
                return res.json({ success: true, mode: 'onchain', txRequest, nextAction: 'wallet_sign_and_send' });
            }
        }

        const { rows } = await query(
            `UPDATE staking_positions 
             SET is_active = FALSE, unstaked_at = NOW()
             WHERE id = $1 AND is_active = TRUE
             RETURNING *`,
            [req.body.positionId]
        );
        if (rows.length === 0) return res.status(404).json({ error: 'Position not found or already unstaked' });
        res.json({ success: true, position: rows[0] });
    } catch (error) {
        res.status(500).json({ error: 'Unstaking failed' });
    }
});

// ═══════════════════════════════════════════════════════════
//  FARMING — LP positions
// ═══════════════════════════════════════════════════════════

router.get('/farming/positions/:address', autenticarConPlan, requireScope('farming'), requireAddressAccess(), async (req, res) => {
    try {
        const poolId = Number.isFinite(parseInt(req.query.poolId)) ? parseInt(req.query.poolId) : 0;
        try {
            const [position, pool] = await Promise.all([
                contractService.getFarmingInfo(req.params.address, poolId),
                chainCall('contractService.getFarmingPool',
      () => contractService.getFarmingPool(poolId), null),
            ]);
            const hasPosition = parseFloat(position.lpAmount || '0') > 0 || parseFloat(position.pendingRewards || '0') > 0;
            return res.json({
                success: true,
                source: 'onchain',
                positions: hasPosition ? [{
                    poolId: String(poolId),
                    poolName: pool?.isLP ? `LP Pool #${poolId}` : `BEZ Pool #${poolId}`,
                    deposited: position.lpAmount,
                    rewards: position.pendingRewards,
                    apy: null,
                    multiplier: position.multiplier,
                    lockEndTimestamp: position.lockEndTimestamp,
                    lpToken: pool?.lpToken,
                }] : [],
            });
        } catch (onchainError) {
            logger.warn({ error: onchainError.message }, 'Farming on-chain read unavailable, falling back to DB');
        }

        const { rows } = await query(
            `SELECT * FROM farming_positions
             WHERE wallet_address = $1 AND is_active = TRUE
             ORDER BY deposited_at DESC`,
            [req.params.address.toLowerCase()]
        );
        res.json({ success: true, positions: rows });
    } catch (error) {
        res.status(500).json({ error: 'Failed to get farming positions' });
    }
});

router.post('/farming/deposit', autenticarConPlan, requireScope('farming'), [
    body('walletAddress').isEthereumAddress(),
    body('poolId').isInt({ min: 0 }),
    body('amount').isFloat({ min: 0.001 }),
    body('lockDays').optional().isInt({ min: 0 }),
], async (req, res) => {
    if (!validate(req, res)) return;

    try {
        const { walletAddress, poolId, amount } = req.body;
        const farmingChainId = cadenaOResponder400(res, req.body.chainId);
        if (farmingChainId === null) return;
        const { ethers } = require('ethers');
        const txRequest = await buildUnsignedContractTx(
            'LiquidityFarming',
            'deposit',
            [poolId, ethers.parseEther(String(amount)), parseInt(req.body.lockDays || 0)],
            '0',
            farmingChainId
        );
        if (txRequest) {
            return res.json({
                success: true,
                mode: 'onchain',
                walletAddress,
                poolId,
                amount,
                txRequest,
                nextAction: 'wallet_sign_and_send',
            });
        }

        const { rows: userRows } = await query(
            'SELECT id FROM users WHERE wallet_address = $1', [walletAddress.toLowerCase()]
        );

        const { rows } = await query(
            `INSERT INTO farming_positions (user_id, wallet_address, pool_id, lp_amount)
             VALUES ($1, $2, $3, $4)
             RETURNING *`,
            [userRows[0]?.id || null, walletAddress.toLowerCase(), poolId, amount]
        );
        res.json({ success: true, position: rows[0] });
    } catch (error) {
        res.status(500).json({ error: 'Farming deposit failed' });
    }
});

// ═══════════════════════════════════════════════════════════
//  GOVERNANCE — Proposals, voting
// ═══════════════════════════════════════════════════════════

router.get('/governance/proposals', autenticarConPlan, requireScope('governance'), async (req, res) => {
    try {
        const status = req.query.status || 'active';
        const { rows } = await query(
            `SELECT * FROM governance_proposals 
             WHERE status = $1 
             ORDER BY created_at DESC 
             LIMIT $2 OFFSET $3`,
            [status, Math.min(parseInt(req.query.limit) || 20, 50), parseInt(req.query.offset) || 0]
        );
        res.json({ success: true, proposals: rows });
    } catch (error) {
        // Table may not exist yet — return empty
        res.json({ success: true, proposals: [], note: 'Governance module pending deployment' });
    }
});

router.post('/governance/vote', autenticarConPlan, requireScope('governance'), [
    body('proposalId').isString().notEmpty(),
    body('walletAddress').isEthereumAddress(),
    body('vote').isIn(['for', 'against', 'abstain']),
], async (req, res) => {
    if (!validate(req, res)) return;

    try {
        const { proposalId, walletAddress, vote } = req.body;
        const support = vote === 'for' ? 1 : vote === 'against' ? 0 : 2;
        const chainId = cadenaOResponder400(res, req.body.chainId);
        if (chainId === null) return;
        if (/^\d+$/.test(String(proposalId))) {
            const txRequest = await buildUnsignedContractTx(
                'GovernanceSystem',
                'castVote',
                [BigInt(proposalId), support],
                '0',
                chainId
            );
            if (txRequest) {
                return res.json({
                    success: true,
                    mode: 'onchain',
                    txRequest,
                    nextAction: 'wallet_sign_and_send',
                });
            }
        }

        const { rows } = await query(
            `INSERT INTO governance_votes (proposal_id, voter_address, vote)
             VALUES ($1, $2, $3)
             ON CONFLICT (proposal_id, voter_address) DO UPDATE SET vote = $3, updated_at = NOW()
             RETURNING *`,
            [proposalId, walletAddress.toLowerCase(), vote]
        );
        res.json({ success: true, vote: rows[0] });
    } catch (error) {
        res.json({ success: false, note: 'Governance voting module pending deployment' });
    }
});

// ═══════════════════════════════════════════════════════════
//  BRIDGE — Cross-chain transfers
// ═══════════════════════════════════════════════════════════

router.get('/bridge/transfers/:address', autenticarConPlan, requireScope('bridge'), requireAddressAccess(), async (req, res) => {
    try {
        const { rows } = await query(
            `SELECT * FROM bridge_transfers
             WHERE sender = $1 OR recipient = $1
             ORDER BY created_at DESC
             LIMIT $2`,
            [req.params.address.toLowerCase(), Math.min(parseInt(req.query.limit) || 20, 50)]
        );
        res.json({ success: true, transfers: rows });
    } catch (error) {
        res.status(500).json({ error: 'Failed to get bridge transfers' });
    }
});

// Política de puentes (config/bridge-policy.js, ADR-005): sin ruta aprobada no se
// anota nada. Antes se guardaba el traspaso como «iniciado» sin que existiera puente.
function sinPuente(res) {
    return res.status(409).json({
        error: 'No hay ningún puente aprobado para esa ruta. BEZ opera solo en Polygon (137).',
        code: 'BRIDGE_NO_APROBADO',
    });
}

router.post('/bridge/initiate', autenticarConPlan, requireScope('bridge'), [
    body('sender').isEthereumAddress(),
    body('recipient').isEthereumAddress(),
    body('fromChainId').isInt(),
    body('toChainId').isInt(),
    body('tokenAddress').isEthereumAddress(),
    body('amount').isString().matches(/^[0-9]+(\.[0-9]{1,18})?$/),
], async (req, res) => {
    if (!validate(req, res)) return;

    try {
        const { sender, recipient, fromChainId, toChainId, tokenAddress, amount } = req.body;
        const ruta = bridgePolicy.rutaAprobada(fromChainId, toChainId, tokenAddress);
        if (!ruta) return sinPuente(res);
        if (!(await exigirTitularidadEnCuerpo(req, res, sender))) return;

        const unidades = ethers.parseUnits(amount, 18);
        if (unidades <= 0n) return res.status(400).json({ error: 'Importe no válido' });
        if (unidades > BigInt(ruta.limites.maxPorTransferencia)) {
            return res.status(422).json({ error: 'Supera el máximo por transferencia del puente', code: 'BRIDGE_LIMITE_TRANSFERENCIA' });
        }
        // Candado por ruta hasta el COMMIT: sumar las 24 h y anotar es atómico; dos
        // peticiones simultáneas no pueden saltarse el límite diario.
        const client = await getClient();
        let rows;
        try {
            await client.query('BEGIN');
            await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`bridge:${ruta.id}`]);
            const { rows: [dia] } = await client.query(
                `SELECT COALESCE(SUM(amount), 0)::text AS total FROM bridge_transfers
                  WHERE from_chain_id = $1 AND to_chain_id = $2 AND token_address = $3
                    AND status <> 'failed' AND created_at > NOW() - INTERVAL '24 hours'`,
                [fromChainId, toChainId, tokenAddress.toLowerCase()]
            );
            const [ent, dec = ''] = String(dia.total).split('.');
            const usado = ethers.parseUnits(`${ent || '0'}.${(dec + '0').slice(0, 18)}`, 18);
            if (usado + unidades > BigInt(ruta.limites.maxPor24h)) {
                await client.query('ROLLBACK');
                return res.status(422).json({ error: 'El puente ha alcanzado su límite de 24 h', code: 'BRIDGE_LIMITE_DIARIO' });
            }
            ({ rows } = await client.query(
                `INSERT INTO bridge_transfers (from_chain_id, to_chain_id, sender, recipient, token_address, amount, status)
                 VALUES ($1, $2, $3, $4, $5, $6, 'initiated')
                 RETURNING *`,
                [fromChainId, toChainId, sender.toLowerCase(), recipient.toLowerCase(), tokenAddress.toLowerCase(), amount]
            ));
            await client.query('COMMIT');
        } catch (err) {
            await client.query('ROLLBACK').catch(() => {});
            throw err;
        } finally {
            client.release();
        }

        logger.info({ fromChainId, toChainId, ruta: ruta.id }, 'Bridge transfer initiated via gateway');
        res.json({ success: true, transfer: rows[0] });
    } catch (error) {
        res.status(500).json({ error: 'Bridge initiation failed' });
    }
});

router.get('/bridge/status/:transferId', autenticarConPlan, requireScope('bridge'), async (req, res) => {
    try {
        const { rows } = await query(
            'SELECT * FROM bridge_transfers WHERE id = $1',
            [req.params.transferId]
        );
        if (rows.length === 0) return res.status(404).json({ error: 'Transfer not found' });
        // Antes cualquier credencial con scope `bridge` leía el traspaso de cualquiera.
        const t = rows[0];
        const deRemitente = await puedeAcceder(req, t.sender);
        const deDestino = deRemitente.permitido ? deRemitente : await puedeAcceder(req, t.recipient);
        if (!deDestino.permitido && req.registeredApp?.addressAccessMode !== 'legacy') {
            return res.status(403).json({ error: 'No tienes acceso a ese traspaso.', code: 'ADDRESS_ACCESS_DENIED' });
        }
        res.json({ success: true, transfer: t });
    } catch (error) {
        res.status(500).json({ error: 'Failed to get bridge status' });
    }
});

/**
 * GET /bridge/fees — Estimate bridge fees for a given transfer.
 */
router.get('/bridge/fees', autenticarConPlan, requireScope('bridge'), async (req, res) => {
    try {
        const fromChainId = parseInt(req.query.from || req.query.fromChainId) || 0;
        const toChainId = parseInt(req.query.to || req.query.toChainId) || 0;
        const amount = parseFloat(req.query.amount) || 0;

        if (!fromChainId || !toChainId || amount <= 0) {
            return res.status(400).json({ error: 'Missing from, to, or amount query params' });
        }
        // Sin puente aprobado no hay tarifa que estimar: antes se devolvía una cifra inventada.
        if (!bridgePolicy.rutaAprobada(fromChainId, toChainId, req.query.tokenAddress)) return sinPuente(res);

        // Fee model: 0.1% bridge fee + gas estimates per chain
        const bridgeFeePct = 0.001;
        const bridgeFee = (amount * bridgeFeePct).toFixed(6);

        // Estimated gas costs (USD) per chain — will be replaced by live oracle data
        const gasEstimates = {
            1: 14.50, 11155111: 0.02, 2708: 0.05, 137: 0.08, 42161: 0.12, 43114: 0.15,
        };
        const gasFeeOrigin = gasEstimates[fromChainId] || 0.10;
        const gasFeeDestination = gasEstimates[toChainId] || 0.10;
        const totalFeeUSD = (parseFloat(bridgeFee) * 0.10 + gasFeeOrigin + gasFeeDestination).toFixed(2);

        // Time estimates (minutes) per route
        const isL2toL2 = fromChainId !== 1 && toChainId !== 1;
        const estimatedTimeMinutes = isL2toL2 ? 3 : fromChainId === 1 ? 12 : 7;

        const chainNames = {
            1: 'Ethereum', 11155111: 'Sepolia', 2708: 'BeZhas', 137: 'Polygon', 42161: 'Arbitrum', 43114: 'Avalanche',
        };
        const route = `${chainNames[fromChainId] || 'Unknown'} → ${chainNames[toChainId] || 'Unknown'}`;

        res.json({
            success: true,
            fees: { bridgeFee, gasFeeOrigin: gasFeeOrigin.toFixed(2), gasFeeDestination: gasFeeDestination.toFixed(2), totalFeeUSD, estimatedTimeMinutes, route },
        });
    } catch (error) {
        logger.error({ error: error.message }, 'Bridge fee estimation failed');
        res.status(500).json({ error: 'Failed to estimate bridge fees' });
    }
});

/**
 * GET /bridge/stats — Aggregated bridge statistics (public).
 */
router.get('/bridge/stats', autenticarConPlan, requireScope('bridge'), async (req, res) => {
    try {
        const [totals, chainBreakdown, recentCount] = await Promise.all([
            query(`SELECT COALESCE(SUM(amount), 0) as total_bridged, COUNT(*) as total_transfers
                   FROM bridge_transfers WHERE status != 'failed'`),
            query(`SELECT to_chain_id as chain_id, COALESCE(SUM(amount), 0) as volume, COUNT(*) as count
                   FROM bridge_transfers WHERE status != 'failed'
                   GROUP BY to_chain_id ORDER BY volume DESC`),
            query(`SELECT COUNT(*) as cnt FROM bridge_transfers
                   WHERE status = 'finalized' AND finalized_at > NOW() - INTERVAL '24 hours'`),
        ]);

        res.json({
            success: true,
            stats: {
                totalBridged: totals.rows[0].total_bridged,
                totalTransfers: parseInt(totals.rows[0].total_transfers),
                chainBreakdown: chainBreakdown.rows,
                recentFinalized: parseInt(recentCount.rows[0].cnt),
            },
        });
    } catch (error) {
        logger.error({ error: error.message }, 'Bridge stats failed');
        res.status(500).json({ error: 'Failed to get bridge stats' });
    }
});

// ═══════════════════════════════════════════════════════════
//  TREASURY — DAO funds overview
// ═══════════════════════════════════════════════════════════

router.get('/treasury/overview', autenticarConPlan, requireScope('treasury'), async (req, res) => {
    try {
        // Aggregate treasury data
        const stakingTotal = await query('SELECT COALESCE(SUM(amount_staked), 0) as total FROM staking_positions WHERE is_active = TRUE');
        const farmingTotal = await query('SELECT COALESCE(SUM(lp_amount), 0) as total FROM farming_positions WHERE is_active = TRUE');
        const bridgeVolume = await query('SELECT COALESCE(SUM(amount), 0) as total FROM bridge_transfers WHERE status = \'finalized\'');
        const userCount = await query('SELECT COUNT(*) as total FROM users');

        res.json({
            success: true,
            treasury: {
                totalStaked: stakingTotal.rows[0].total,
                totalFarming: farmingTotal.rows[0].total,
                bridgeVolume: bridgeVolume.rows[0].total,
                totalUsers: parseInt(userCount.rows[0].total),
                updatedAt: new Date().toISOString(),
            },
        });
    } catch (error) {
        res.status(500).json({ error: 'Failed to get treasury overview' });
    }
});

// ═══════════════════════════════════════════════════════════
//  TOKEN — Info, supply, balances
// ═══════════════════════════════════════════════════════════

router.get('/token/info', autenticarConPlan, requireScope('token'), async (req, res) => {
    const chainId = cadenaOResponder400(res, req.query.chainId);
    if (chainId === null) return;
    const bezTokenName = resolveBEZToken(chainId);
    try {
        const token = await contractService.getTokenInfo(bezTokenName, chainId);
        res.json({
            success: true,
            source: 'onchain',
            token: { ...token, circulatingSupply: token.totalSupply },
        });
    } catch (error) {
        // Sin nodo no hay supply que enseñar: antes se servía «BeZhas Coin V2»,
        // 100 M de supply, la cadena 2708 y un wBEZ en Arbitrum, nada de lo cual
        // es BEZ-Coin (3.000 M en Polygon). Sólo lo que no depende del nodo.
        logger.warn({ chainId, error: error.message }, 'Token info on-chain read failed');
        let address = null;
        try {
            address = await contractService.getContractAddress(bezTokenName, chainId);
        } catch (e) {
            logger.warn({ chainId, error: e.message }, 'BEZ address not in deployments');
        }
        res.json({
            success: true,
            source: 'unavailable',
            token: {
                address, name: 'BEZ-Coin', symbol: 'BEZ', decimals: 18, chainId,
                totalSupply: null, totalSupplyWei: null, circulatingSupply: null,
            },
        });
    }
});

router.post('/governance/propose', autenticarConPlan, requireScope('governance'), [
    body('target').isEthereumAddress(),
    body('value').optional().isString(),
    body('calldata').optional().isString(),
    body('description').isString().notEmpty(),
], async (req, res) => {
    if (!validate(req, res)) return;

    try {
        const { ethers } = require('ethers');
        const chainId = cadenaOResponder400(res, req.body.chainId);
        if (chainId === null) return;
        const txRequest = await buildUnsignedContractTx(
            'GovernanceSystem',
            'propose',
            [
                [req.body.target],
                [ethers.parseEther(String(req.body.value || '0'))],
                [req.body.calldata || '0x'],
                req.body.description,
            ],
            '0',
            chainId
        );
        if (!txRequest) return res.status(404).json({ error: 'GovernanceSystem contract not deployed' });
        res.json({ success: true, mode: 'onchain', txRequest, nextAction: 'wallet_sign_and_send' });
    } catch (error) {
        res.status(500).json({ error: 'Governance proposal tx failed', details: error.message });
    }
});

router.post('/governance/queue', autenticarConPlan, requireScope('governance'), [
    body('target').isEthereumAddress(),
    body('value').optional().isString(),
    body('calldata').optional().isString(),
    body('description').isString().notEmpty(),
], async (req, res) => {
    if (!validate(req, res)) return;

    try {
        const { ethers } = require('ethers');
        const chainId = cadenaOResponder400(res, req.body.chainId);
        if (chainId === null) return;
        const descriptionHash = ethers.id(req.body.description);
        const txRequest = await buildUnsignedContractTx(
            'GovernanceSystem',
            'queue',
            [
                [req.body.target],
                [ethers.parseEther(String(req.body.value || '0'))],
                [req.body.calldata || '0x'],
                descriptionHash,
            ],
            '0',
            chainId
        );
        if (!txRequest) return res.status(404).json({ error: 'GovernanceSystem contract not deployed' });
        res.json({ success: true, mode: 'onchain', txRequest, descriptionHash, nextAction: 'wallet_sign_and_send' });
    } catch (error) {
        res.status(500).json({ error: 'Governance queue tx failed', details: error.message });
    }
});

router.post('/governance/execute', autenticarConPlan, requireScope('governance'), [
    body('target').isEthereumAddress(),
    body('value').optional().isString(),
    body('calldata').optional().isString(),
    body('description').isString().notEmpty(),
], async (req, res) => {
    if (!validate(req, res)) return;

    try {
        const { ethers } = require('ethers');
        const chainId = cadenaOResponder400(res, req.body.chainId);
        if (chainId === null) return;
        const descriptionHash = ethers.id(req.body.description);
        const txRequest = await buildUnsignedContractTx(
            'GovernanceSystem',
            'execute',
            [
                [req.body.target],
                [ethers.parseEther(String(req.body.value || '0'))],
                [req.body.calldata || '0x'],
                descriptionHash,
            ],
            '0',
            chainId
        );
        if (!txRequest) return res.status(404).json({ error: 'GovernanceSystem contract not deployed' });
        res.json({ success: true, mode: 'onchain', txRequest, descriptionHash, nextAction: 'wallet_sign_and_send' });
    } catch (error) {
        res.status(500).json({ error: 'Governance execute tx failed', details: error.message });
    }
});

// ═══════════════════════════════════════════════════════════
//  CONTRACTS — ABIs, addresses, read calls
// ═══════════════════════════════════════════════════════════

router.get('/contracts/list', autenticarConPlan, requireScope('contracts'), async (req, res) => {
    try {
        const chainId = cadenaOResponder400(res, req.query.chainId);
        if (chainId === null) return;
        const { rows } = await query(
            'SELECT name, category, address, deployed_at FROM contract_addresses WHERE chain_id = $1 ORDER BY category, name',
            [chainId]
        );
        if (rows.length > 0) return res.json({ success: true, source: 'db', contracts: rows });

        const grouped = await contractService.getAllAddresses(chainId);
        const contracts = Object.entries(grouped).flatMap(([category, items]) =>
            Object.entries(items).map(([name, address]) => ({ name, category, address }))
        );
        res.json({ success: true, source: 'deployments', contracts });
    } catch (error) {
        try {
            const chainId = cadenaOResponder400(res, req.query.chainId);
            if (chainId === null) return;
            const grouped = await contractService.getAllAddresses(chainId);
            const contracts = Object.entries(grouped).flatMap(([category, items]) =>
                Object.entries(items).map(([name, address]) => ({ name, category, address }))
            );
            return res.json({ success: true, source: 'deployments', contracts });
        } catch (_) {
            res.status(500).json({ error: 'Failed to list contracts' });
        }
    }
});

router.get('/contracts/:name', autenticarConPlan, requireScope('contracts'), async (req, res) => {
    try {
        const chainId = cadenaOResponder400(res, req.query.chainId);
        if (chainId === null) return;
        const { rows } = await query(
            'SELECT * FROM contract_addresses WHERE name = $1 AND chain_id = $2',
            [req.params.name, chainId]
        );
        const address = rows[0]?.address || await contractService.getContractAddress(req.params.name, chainId);
        if (!address) return res.status(404).json({ error: 'Contract not found' });
        const includeAbi = req.query.includeAbi === 'true';
        const abi = includeAbi ? contractService.loadABI(req.params.name) : undefined;
        res.json({ success: true, contract: { ...(rows[0] || {}), name: req.params.name, address, chain_id: chainId, abi } });
    } catch (error) {
        res.status(500).json({ error: 'Failed to get contract', message: error.message });
    }
});

// ═══════════════════════════════════════════════════════════
//  DEX / TRADING — BEZ pairs, quotes, tx requests
// ═══════════════════════════════════════════════════════════

router.get('/dex/pool', autenticarConPlan, requireScope('contracts'), [
    body().custom(() => true),
], async (req, res) => {
    const { tokenA, tokenB } = req.query;
    if (!tokenA || !tokenB) return res.status(400).json({ error: 'tokenA and tokenB are required' });

    try {
        const chainId = cadenaOResponder400(res, req.query.chainId);
        if (chainId === null) return;
        const pool = await contractService.getDEXPool(tokenA, tokenB, chainId);
        res.json({ success: true, pool });
    } catch (error) {
        res.status(404).json({ error: 'DEX pool not found', message: error.message });
    }
});

router.get('/dex/quote', autenticarConPlan, requireScope('contracts'), async (req, res) => {
    const { tokenIn, tokenOut, amountIn } = req.query;
    if (!tokenIn || !tokenOut || !amountIn) {
        return res.status(400).json({ error: 'tokenIn, tokenOut and amountIn are required' });
    }

    try {
        const chainId = cadenaOResponder400(res, req.query.chainId);
        if (chainId === null) return;
        const quote = await contractService.quoteDEXSwap(tokenIn, tokenOut, amountIn, chainId);
        res.json({ success: true, quote });
    } catch (error) {
        res.status(404).json({ error: 'DEX quote unavailable', message: error.message });
    }
});

router.post('/dex/swap', autenticarConPlan, requireScope('contracts'), [
    body('tokenIn').isEthereumAddress(),
    body('tokenOut').isEthereumAddress(),
    body('amountIn').isFloat({ min: 0.000001 }),
    body('minAmountOut').optional().isFloat({ min: 0 }),
], async (req, res) => {
    if (!validate(req, res)) return;

    try {
        const { ethers } = require('ethers');
        const chainId = cadenaOResponder400(res, req.body.chainId);
        if (chainId === null) return;
        const txRequest = await buildUnsignedContractTx('BeZhasDEX', 'swap', [
            req.body.tokenIn,
            req.body.tokenOut,
            ethers.parseEther(String(req.body.amountIn)),
            ethers.parseEther(String(req.body.minAmountOut || '0')),
        ], '0', chainId);
        if (!txRequest) return res.status(404).json({ error: 'BeZhasDEX not deployed' });
        res.json({ success: true, mode: 'onchain', txRequest, nextAction: 'wallet_sign_and_send' });
    } catch (error) {
        res.status(500).json({ error: 'Failed to build swap transaction', message: error.message });
    }
});

router.post('/dex/add-liquidity', autenticarConPlan, requireScope('contracts'), [
    body('tokenA').isEthereumAddress(),
    body('tokenB').isEthereumAddress(),
    body('amountA').isFloat({ min: 0.000001 }),
    body('amountB').isFloat({ min: 0.000001 }),
    body('minLiquidity').optional().isFloat({ min: 0 }),
], async (req, res) => {
    if (!validate(req, res)) return;

    try {
        const { ethers } = require('ethers');
        const chainId = cadenaOResponder400(res, req.body.chainId);
        if (chainId === null) return;
        const txRequest = await buildUnsignedContractTx('BeZhasDEX', 'addLiquidity', [
            req.body.tokenA,
            req.body.tokenB,
            ethers.parseEther(String(req.body.amountA)),
            ethers.parseEther(String(req.body.amountB)),
            ethers.parseEther(String(req.body.minLiquidity || '0')),
        ], '0', chainId);
        if (!txRequest) return res.status(404).json({ error: 'BeZhasDEX not deployed' });
        res.json({ success: true, mode: 'onchain', txRequest, nextAction: 'wallet_sign_and_send' });
    } catch (error) {
        res.status(500).json({ error: 'Failed to build add-liquidity transaction', message: error.message });
    }
});

// ═══════════════════════════════════════════════════════════
//  APP MANAGEMENT — Registry (admin only)
// ═══════════════════════════════════════════════════════════

router.post('/apps/register', autenticarConPlan, requireScope('admin'), [
    body('appName').isLength({ min: 3, max: 100 }),
    body('scopes').isArray({ min: 1 }),
    body('tier').optional().isIn(['free', 'standard', 'premium', 'internal']),
], async (req, res) => {
    if (!validate(req, res)) return;

    try {
        const result = await ssoService.registerApp(req.body);
        logger.info({ appName: req.body.appName }, 'New app registered in gateway');
        res.json({ success: true, ...result });
    } catch (error) {
        if (error.code === '23505') {
            return res.status(409).json({ error: 'App name already registered' });
        }
        res.status(500).json({ error: 'Failed to register app' });
    }
});

router.get('/apps/list', autenticarConPlan, requireScope('admin'), async (req, res) => {
    try {
        const { rows } = await query(
            'SELECT id, app_name, scopes, tier, rate_limit, is_active, created_at FROM app_registry ORDER BY app_name'
        );
        res.json({ success: true, apps: rows });
    } catch (error) {
        res.status(500).json({ error: 'Failed to list apps' });
    }
});

// ═══════════════════════════════════════════════════════════
//  PAYMENTS — Buy BEZ, send BezPay, history
// ═══════════════════════════════════════════════════════════

router.post('/payments/buy', autenticarConPlan, requireScope('wallet'), [
    body('walletAddress').optional().isEthereumAddress(),
    // Importe en USD, o en EUR para transferencias SEPA (la cuenta de cobro es en EUR). Uno de los dos.
    body('amountUSD').optional().isFloat({ min: 1 }),
    body('amountEUR').optional().isFloat({ min: 1 }),
    body().custom((b) => (b.amountUSD != null) !== (b.amountEUR != null))
        .withMessage('Indica amountUSD o amountEUR (solo uno)'),
    body('paymentMethod').isIn(bezPayOrders.METODOS),
    body('stripeUseCase').optional().isString().isLength({ min: 2, max: 80 }),
    body('email').optional().isEmail(),
], async (req, res) => {
    if (!validate(req, res)) return;
    const { amountUSD, amountEUR, paymentMethod, stripeUseCase, email } = req.body;
    if (bloqueadoPorEmergencia(req, res, 'fiat_to_crypto')) return;

    // Idempotencia al estilo Stripe: misma clave → la orden original, nunca un
    // duplicado (los reintentos de red tienen que ser seguros).
    const idempotencyKey = req.headers['idempotency-key'] || req.body.idempotencyKey || null;
    if (idempotencyKey && !/^[A-Za-z0-9_-]{8,80}$/.test(idempotencyKey)) {
        return res.status(400).json({ error: 'Idempotency-Key must be 8-80 chars [A-Za-z0-9_-]' });
    }

    try {
        const walletAddress = await resolvePrimaryWallet(req, req.body.walletAddress);
        if (!walletAddress) {
            return res.status(400).json({ error: 'walletAddress is required unless a user JWT is provided' });
        }
        // La lógica vive en services/bezPayOrders.js: la comparte la
        // herramienta MCP bezhas_checkout_prepare.
        const orden = await bezPayOrders.crearOrden({
            appId: req.registeredApp?.id || null,
            walletAddress, amountUSD, amountEUR: amountEUR ?? null, paymentMethod, stripeUseCase, email, idempotencyKey,
        });
        if (!orden.idempotent) {
            logger.info({ walletAddress, amountUSD: orden.amountUSD, amountEUR: orden.amountEUR, paymentMethod, stripeUseCase: orden.stripeUseCase }, 'BEZ purchase initiated');
        }
        res.json(orden);
    } catch (error) {
        // 503 (sin tipo de cambio) también se explica: es temporal y el cliente puede reintentar.
        if (error instanceof bezPayOrders.BezPayError && (error.status < 500 || error.status === 503)) {
            return res.status(error.status).json({ error: error.message, code: error.code, ...(error.detalles || {}) });
        }
        logger.error(error, 'Payment buy failed');
        res.status(500).json({ error: 'Payment processing failed' });
    }
});

/**
 * GET /payments/:id — poll one order (intent) by id.
 * Visible only to the app that created it (app_id) or, for JWT sessions,
 * to the wallet that owns it. Admin-scoped apps see everything.
 */
router.get('/payments/:id(\\d+)', autenticarConPlan, requireScope('wallet'), [
    param('id').isInt({ min: 1 }),
], async (req, res) => {
    if (!validate(req, res)) return;
    try {
        const payment = await bezPayOrders.obtenerOrden({
            id: req.params.id,
            appId: req.registeredApp?.id || null,
            esAdmin: Boolean(req.registeredApp?.scopes?.includes('admin')),
            walletUsuario: req.user?.address || null,
            userId: req.user?.userId ?? null,
        });
        if (!payment) return res.status(404).json({ error: 'Payment order not found' });
        res.json({ success: true, payment });
    } catch (error) {
        logger.error(error, 'Payment fetch failed');
        res.status(500).json({ error: 'Failed to fetch payment' });
    }
});

/**
 * GET /payments/mine — pedidos de compra de BEZ de la persona con sesión (JWT), en todas sus wallets.
 * Sólo con sesión de persona: una api-key sola no tiene «mis pedidos» (para eso está /payments/history/:address).
 */
router.get('/payments/mine', autenticarConPlan, requireScope('wallet'), [
    query_('status').optional().isIn(bezPayOrders.ESTADOS_ORDEN),
    query_('limit').optional().isInt({ min: 1, max: 100 }),
    query_('before').optional().isInt({ min: 1 }),
], async (req, res) => {
    if (!validate(req, res)) return;
    if (!req.user?.userId) return res.status(401).json({ error: 'Inicia sesión para ver tus pedidos', code: 'USER_SESSION_REQUIRED' });
    try {
        const out = await bezPayOrders.listarOrdenesDeUsuario({
            userId: req.user.userId, status: req.query.status || null, limit: req.query.limit, before: req.query.before || null,
        });
        res.set('Cache-Control', 'no-store');
        res.json({ success: true, ...out });
    } catch (error) {
        logger.error(error, 'My payments fetch failed');
        res.status(500).json({ error: 'Failed to fetch payments' });
    }
});

router.get('/payments/stripe-links', autenticarConPlan, requireScope('wallet'), (_req, res) => {
    res.json({
        success: true,
        provider: 'stripe_payment_link',
        links: STRIPE_PAYMENT_LINKS,
    });
});

router.get('/payments/bank-transfer-details', autenticarConPlan, requireScope('wallet'), (_req, res) => {
    res.json({
        success: true,
        provider: 'bank_transfer',
        bankTransfer: BANK_TRANSFER_DETAILS,
    });
});

/** Cambio EUR→USD de referencia (BCE) con el que se cotizan las órdenes SEPA en EUR. */
router.get('/payments/fx', autenticarConPlan, requireScope('wallet'), async (_req, res) => {
    try {
        const respaldo = parseFloat(process.env.EUR_USD_RATE);
        const fx = await getEurUsdRate({ fallback: Number.isFinite(respaldo) ? respaldo : undefined });
        res.json({ success: true, base: 'EUR', quote: 'USD', rate: fx.rate, source: fx.source, asOf: fx.asOf });
    } catch (error) {
        logger.warn(error, 'EUR/USD rate unavailable');
        res.status(503).json({ error: 'EUR/USD rate unavailable', code: 'FX_UNAVAILABLE' });
    }
});

router.get('/payments/tokenomics', autenticarConPlan, requireScope('wallet'), (req, res) => {
    const amountUSD = req.query.amountUSD ? parseFloat(req.query.amountUSD) : 100;
    const priceUSD = req.query.priceUSD ? parseFloat(req.query.priceUSD) : precioUsd();
    res.json({
        success: true,
        model: 'rwa-real-yield-fiat-to-fiat',
        fee: calculateFeeBreakdown(amountUSD, priceUSD),
        notes: [
            'Burn improves scarcity but must not starve liquidity for high-frequency RWA flows.',
            'Staking rewards are funded by real transaction volume, not emissions.',
            'Microtransactions should be batched or netted before settlement when fee > economic value.',
        ],
    });
});

/**
 * POST /payments/sell — NO DISPONIBLE.
 * Vender BEZ a fiat (off-ramp) convierte a BeZhas en proveedor de servicios de criptoactivos (MiCA).
 * Hasta tener la respuesta legal no se abre: antes se creaba una fila `pending` que nadie procesaba.
 * Plan: docs/developer/PLAN_DESARROLLO_SUBAPPS_PAY_ENERGY_GAS_GENESIS.md y BEZ_PAY_PLAN_IMPLEMENTACION.md (Fase 0).
 */
router.post('/payments/sell', autenticarConPlan, requireScope('wallet'), (req, res) => {
    res.status(501).json({
        success: false,
        code: 'not_available',
        error: 'La venta de BEZ a fiat todavía no está disponible.',
    });
});

router.post('/payments/send', autenticarConPlan, requireScope('wallet'), [
    body('sender').isEthereumAddress(),
    body('recipient').isLength({ min: 3 }),
    body('amount').isFloat({ min: 0.001 }),
    body('note').optional().isLength({ max: 500 }),
], async (req, res) => {
    if (!validate(req, res)) return;
    const { sender, recipient, amount, note } = req.body;
    if (bloqueadoPorEmergencia(req, res, 'crypto_transfer')) return;
    // Antes cualquier clave con scope `wallet` abría un pago con `sender` = la
    // wallet de otro cliente.
    if (!(await exigirTitularidadEnCuerpo(req, res, sender))) return;
    try {
        const result = await query(
            `INSERT INTO payment_transactions (wallet_address, recipient, amount_bez, type, status, note)
             VALUES ($1, $2, $3, 'payment', 'pending', $4) RETURNING id, status, created_at`,
            [sender, recipient, amount, note || null]
        );
        logger.info({ sender, recipient, amount }, 'BezPay payment initiated');
        res.json({ success: true, paymentId: result.rows[0].id, status: 'pending' });
    } catch (error) {
        logger.error(error, 'BezPay send failed');
        res.status(500).json({ error: 'Payment send failed' });
    }
});

router.get('/payments/history/:address', autenticarConPlan, requireScope('wallet'), requireAddressAccess(), [
    param('address').isEthereumAddress(),
], async (req, res) => {
    if (!validate(req, res)) return;
    try {
        const limit = Math.min(parseInt(req.query.limit) || 50, 200);
        const { rows } = await query(
            `SELECT id, type, COALESCE(amount_bez::text || ' BEZ', amount_usd::text || ' USD') as amount,
                    payment_method as method, recipient, status, note, tx_hash as "txHash",
                    created_at as date
             FROM payment_transactions
             WHERE wallet_address = $1
             ORDER BY created_at DESC LIMIT $2`,
            [req.params.address, limit]
        );
        res.json({ success: true, payments: rows });
    } catch (error) {
        logger.error(error, 'Payment history fetch failed');
        res.status(500).json({ error: 'Failed to fetch payment history' });
    }
});

/**
 * POST /payments/settle — Internal settlement hook for FIAT/bank/crypto orders.
 *
 * This is intentionally internal-only. Stripe/PSP webhooks or a backoffice worker
 * should call it after payment confirmation and, when available, after the BEZ
 * mint/transfer transaction is submitted.
 */
router.post('/payments/settle', requirePaymentSettlementKey, [
    body('paymentId').isInt({ min: 1 }),
    body('status').optional().isIn(['completed', 'failed']),
    body('providerReference').optional().isString().isLength({ min: 1, max: 160 }),
    body('txHash').optional().matches(/^0x[a-fA-F0-9]{64}$/),
], async (req, res) => {
    if (!validate(req, res)) return;

    const paymentId = parseInt(req.body.paymentId, 10);
    const status = req.body.status || 'completed';
    const providerReference = req.body.providerReference || null;
    const txHash = req.body.txHash || null;

    try {
        // Single settlement path shared with the on-chain watcher
        // (services/paymentSettlement.js) — also emits payment.settled webhooks.
        const result = await settlePayment({ paymentId, status, providerReference, txHash });
        res.json({ success: true, ...result });
    } catch (error) {
        if (error.code === 'NOT_FOUND') {
            return res.status(404).json({ error: error.message });
        }
        if (error.code === 'ALREADY_COMPLETED') {
            return res.status(409).json({ error: error.message });
        }
        logger.error(error, 'Payment settlement failed');
        res.status(500).json({ error: 'Payment settlement failed' });
    }
});

// ═══════════════════════════════════════════════════════════
//  TOKEN PRICE — Live or cached BEZ price
// ═══════════════════════════════════════════════════════════

/**
 * GET /oracle/token-prices — Precios públicos del oráculo. SIN autenticación.
 *
 * La landing y las páginas públicas necesitan el precio para pintarlo, y el
 * hook que lo consume (`useOracleTokenPrices`) no lleva credenciales: el único
 * endpoint de precio que había, `/token/price`, exige API key o JWT, así que la
 * landing recibía un 404 y mostraba "Oraculo pendiente".
 *
 * Solo expone dato de mercado agregado (símbolo, precio, variación 24 h). Nada
 * ligado a un usuario, ni saldos, ni nada que no esté ya publicado en cualquier
 * listado del token. `/token/price` se mantiene tal cual para quien ya lo usa.
 */
const publicPriceLimiter = rateLimit({
    windowMs: 60 * 1000,
    max: parseInt(process.env.ORACLE_PRICE_RATE_LIMIT, 10) || 120,
    message: { error: 'Too many price requests.', code: 'ORACLE_PRICE_RATE_LIMIT' },
    standardHeaders: true,
    legacyHeaders: false,
});

// Memo corto en proceso: el precio cambia por minutos, no por petición, y así
// una ráfaga de visitas no se traduce en una consulta a la base por visita.
// El TTL se lee en cada petición, no al cargar el módulo, para poder ajustarlo
// sin reiniciar (y para que un test pueda desactivarlo).
const priceTtlMs = () => {
    const v = parseInt(process.env.ORACLE_PRICE_TTL_MS, 10);
    return Number.isFinite(v) ? v : 15_000;
};
// Precio real de la fase semilla (config/bez-price.js), no un 0,10 inventado.
const SEED_PRICE_USD = precioUsd();
let priceMemo = { at: 0, body: null };

// Ventana de frescura publicada junto al precio. La landing la usa para marcar
// la lectura como OBSOLETA en vez de pintarla como vigente — la misma regla
// fail-closed que aplican los contratos a las escrituras de oraculo.
const freshnessWindowS = () => {
    const v = parseInt(process.env.ORACLE_FRESHNESS_WINDOW_S, 10);
    return Number.isFinite(v) && v > 0 ? v : 900;
};

// Mercados por cadena. Sólo Polygon: publicar como «BEZ en BSC» una dirección
// donde no hay contrato invita a enviar fondos a ninguna parte. Mientras no exista pool de liquidez se publican en
// `pending` con liquidez 0: es el estado real, y el consumidor ya sabe pintarlo
// ("Pendiente de pool") sin inventarse una cotizacion que no existe.
const BEZ_MARKETS = [
    { chainId: 137, pool: 'QuickSwap V2', address: '0xEcBa873B534C54DE2B62acDE232ADCa4369f11A8' },
];

const MARKET_STATUSES = new Set(['active', 'paused', 'pending']);

/**
 * Construye `markets[]` desde `token_market_cache` (migración 047).
 *
 * Se recorre `BEZ_MARKETS`, no las filas: la lista de cadenas que publica este
 * endpoint la fija el código, y la base solo puede rellenar los datos de una
 * cadena ya declarada. Así una fila inesperada en la tabla no puede añadir un
 * mercado a una respuesta pública.
 *
 * Si la tabla no existe todavía (base sin migrar) se responde con los mercados
 * en `pending`. Eso no es un error: es el estado real mientras no haya pool.
 */
async function readMarkets() {
    const { rows } = await query(
        'SELECT chain_id, pool, price_usd, liquidity_usd, status FROM token_market_cache'
    ).catch(() => ({ rows: [] }));

    const byChain = new Map(rows.map((r) => [String(r.chain_id), r]));

    return BEZ_MARKETS.map((m) => {
        const row = byChain.get(String(m.chainId));
        const base = { chainId: m.chainId, address: m.address, pool: m.pool };

        if (!row) {
            return { ...base, price: null, liquidityUsd: 0, status: 'pending' };
        }

        const price = row.price_usd === null || row.price_usd === undefined
            ? NaN
            : parseFloat(row.price_usd);
        const liquidity = parseFloat(row.liquidity_usd);
        // Un estado que no reconocemos se degrada a `pending` en vez de viajar
        // hasta la portada: preferimos decir "pendiente" a decir algo que no
        // sabemos interpretar.
        const status = MARKET_STATUSES.has(row.status) ? row.status : 'pending';

        return {
            ...base,
            pool: row.pool || m.pool,
            price: Number.isFinite(price) ? price : null,
            liquidityUsd: Number.isFinite(liquidity) ? liquidity : 0,
            status,
        };
    });
}

router.get('/oracle/token-prices', publicPriceLimiter, async (req, res) => {
    const ttl = priceTtlMs();
    res.set('Cache-Control', `public, max-age=${Math.max(0, Math.floor(ttl / 1000))}`);

    if (priceMemo.body && Date.now() - priceMemo.at < ttl) {
        return res.json(priceMemo.body);
    }

    const { rows } = await query(
        'SELECT symbol, price_usd, change_24h, updated_at FROM token_price_cache'
    ).catch(() => ({ rows: [] }));

    const tokens = {};
    for (const row of rows) {
        if (row.symbol === 'BEZ') continue;
        tokens[row.symbol] = {
            symbol: row.symbol,
            priceUSD: parseFloat(row.price_usd),
            change24h: parseFloat(row.change_24h || 0),
            updatedAt: row.updated_at,
        };
    }
    // BEZ siempre con el precio de configuración (el mismo con el que se liquida).
    const bez = bezPublicado(rows.find((r) => r.symbol === 'BEZ'));
    if (!bez.seed) tokens.BEZ = { symbol: 'BEZ', priceUSD: bez.priceUSD, change24h: bez.change24h, updatedAt: bez.updatedAt };

    // Sin fila en caché seguimos respondiendo con el precio semilla: un 500 aquí
    // rompería la portada por no tener un dato meramente informativo.
    //
    // `updatedAt` va a null y NO a la hora actual. El semilla es un valor de
    // configuración, no una lectura del oráculo: sellarlo con la hora de ahora
    // lo haría pasar por fresco y la portada lo pintaría "En vivo". Con null, el
    // consumidor no puede calcular antigüedad, lo trata como fuera de ventana y
    // lo muestra obsoleto — que es exactamente lo que es. Misma regla
    // fail-closed que aplica el resto de la red.
    if (!tokens.BEZ) {
        tokens.BEZ = {
            symbol: 'BEZ',
            priceUSD: SEED_PRICE_USD,
            change24h: 0,
            updatedAt: null,
            seed: true,
        };
    }

    const body = {
        success: true,
        tokens,
        // El consumidor también acepta estas claves planas como alternativa.
        bezCoinPriceUSD: tokens.BEZ.priceUSD,
        bezCoinChange24h: tokens.BEZ.change24h,
        updatedAt: tokens.BEZ.updatedAt,
        // Campos aditivos para el panel de oráculo de la landing. Se añaden sin
        // tocar los de arriba: `readOracleToken` en la Home sigue leyendo igual.
        price: tokens.BEZ.priceUSD,
        change24h: tokens.BEZ.change24h,
        freshnessWindow: freshnessWindowS(),
        source: tokens.BEZ.seed ? 'seed' : 'bezhas-oracle',
        markets: await readMarkets(),
    };

    priceMemo = { at: Date.now(), body };
    res.json(body);
});

/**
 * GET /knowledge/search?q=…&limit=4 — el mismo Knowledge Plane que el chat y el MCP (herramienta bezhas_knowledge_search).
 * Sólo documentación pública; el principal sale de la api-key y su plan, nunca de la consulta.
 */
const knowledgeLimiter = rateLimit({
    windowMs: 60 * 1000, max: parseInt(process.env.KNOWLEDGE_SEARCH_RATE_LIMIT, 10) || 60,
    keyGenerator: (req) => String(req.registeredApp?.id || req.ip),
    message: { error: 'Too many knowledge searches.', code: 'KNOWLEDGE_RATE_LIMIT' }, standardHeaders: true, legacyHeaders: false,
});
router.get('/knowledge/search', autenticarConPlan, requireScope('token'), knowledgeLimiter, resolverPlan, async (req, res) => {
    try {
        res.json({ success: true, ...(await buscarConocimiento({ app: req.registeredApp, plan: req.plan, pregunta: req.query.q, limite: req.query.limit })) });
    } catch (err) {
        if (err.status) return res.status(err.status).json({ success: false, error: err.message, code: err.code });
        res.status(500).json({ success: false, error: 'Knowledge search failed' });
    }
});

router.get('/token/price', autenticarConPlan, requireScope('token'), async (req, res) => {
    try {
        // Check cached price first
        const cached = await query(
            "SELECT price_usd, change_24h, updated_at FROM token_price_cache WHERE symbol = 'BEZ' LIMIT 1"
        ).catch(() => ({ rows: [] }));

        // Siempre el precio de configuración, que es con el que se liquida.
        const bez = bezPublicado(cached.rows[0]);
        res.json({ success: true, priceUSD: bez.priceUSD, change24h: bez.change24h, updatedAt: bez.updatedAt });
    } catch (error) {
        logger.error(error, 'Token price fetch failed');
        res.status(500).json({ error: 'Failed to fetch token price' });
    }
});

/**
 * POST /payments/:id/refund — Internal-only refund of a completed order.
 * Same trust boundary as /payments/settle: refunds move money, so only the
 * settlement key (backoffice / hot-wallet worker) may trigger them. The BEZ
 * return transfer itself is executed by the treasury; attach its txHash.
 */
router.post('/payments/:id(\\d+)/refund', requirePaymentSettlementKey, [
    param('id').isInt({ min: 1 }),
    body('reason').optional().isString().isLength({ min: 1, max: 300 }),
    body('refundTxHash').optional().matches(/^0x[a-fA-F0-9]{64}$/),
    body('requestedBy').optional().isString().isLength({ min: 1, max: 120 }),
], async (req, res) => {
    if (!validate(req, res)) return;
    try {
        const result = await refundPayment({
            paymentId: parseInt(req.params.id, 10),
            reason: req.body.reason || null,
            refundTxHash: req.body.refundTxHash || null,
            requestedBy: req.body.requestedBy || null,
        });
        res.json({ success: true, ...result });
    } catch (error) {
        if (error.code === 'NOT_FOUND') return res.status(404).json({ error: error.message });
        if (error.code === 'ALREADY_REFUNDED') return res.status(409).json({ error: error.message });
        if (error.code === 'NOT_REFUNDABLE') return res.status(422).json({ error: error.message });
        logger.error(error, 'Payment refund failed');
        res.status(500).json({ error: 'Payment refund failed' });
    }
});

// ═══════════════════════════════════════════════════════════
//  KYC / COMPLIANCE — tiered volume gates (MiCA)
// ═══════════════════════════════════════════════════════════

/** GET /kyc/status/:address — level + remaining headroom for a wallet. */
/**
 * GET /kyc/status/me — nivel KYC y límite de la wallet a la que irían los BEZ de una compra con sesión.
 * Pay lo enseña ANTES de pagar. Sin wallet todavía, nivel 0 con el límite sin estrenar.
 */
router.get('/kyc/status/me', autenticarConPlan, requireScope('wallet'), async (req, res) => {
    if (!req.user?.userId) return res.status(401).json({ error: 'Inicia sesión', code: 'USER_SESSION_REQUIRED' });
    try {
        const walletAddress = await bezPayOrders.walletDeCompra(req.user.userId);
        const kyc = walletAddress
            ? await complianceGate.getKycLevel(walletAddress)
            : { level: 0, provider: null, verifiedAt: null };
        const limitUSD = complianceGate.TIER_LIMITS_USD[kyc.level];
        const usedUSD = !walletAddress || limitUSD === Infinity ? 0 : await complianceGate.getRollingVolumeUSD(walletAddress);
        res.set('Cache-Control', 'no-store');
        res.json({
            success: true,
            walletAddress,
            level: kyc.level,
            provider: kyc.provider,
            verifiedAt: kyc.verifiedAt,
            limitUSD: limitUSD === Infinity ? null : limitUSD,
            usedUSD,
            remainingUSD: limitUSD === Infinity ? null : Math.max(limitUSD - usedUSD, 0),
        });
    } catch (error) {
        logger.error(error, 'KYC self status fetch failed');
        res.status(500).json({ error: 'Failed to fetch KYC status' });
    }
});

router.get('/kyc/status/:address', autenticarConPlan, requireScope('wallet'), requireAddressAccess(), [
    param('address').isEthereumAddress(),
], async (req, res) => {
    if (!validate(req, res)) return;
    try {
        const { level, provider, verifiedAt } = await complianceGate.getKycLevel(req.params.address);
        const limitUSD = complianceGate.TIER_LIMITS_USD[level];
        const usedUSD = limitUSD === Infinity ? 0 : await complianceGate.getRollingVolumeUSD(req.params.address);
        res.json({
            success: true,
            walletAddress: req.params.address,
            level,
            provider,
            verifiedAt,
            limitUSD: limitUSD === Infinity ? null : limitUSD,
            usedUSD,
            remainingUSD: limitUSD === Infinity ? null : Math.max(limitUSD - usedUSD, 0),
        });
    } catch (error) {
        logger.error(error, 'KYC status fetch failed');
        res.status(500).json({ error: 'Failed to fetch KYC status' });
    }
});

/**
 * POST /kyc/status — Internal-only: the KYC provider callback / backoffice
 * sets a wallet's level. Apps cannot self-upgrade (settlement key boundary).
 */
router.post('/kyc/status', requirePaymentSettlementKey, [
    body('walletAddress').isEthereumAddress(),
    body('level').isInt({ min: 0, max: 2 }),
    body('provider').optional().isString().isLength({ min: 1, max: 60 }),
    body('reference').optional().isString().isLength({ min: 1, max: 160 }),
], async (req, res) => {
    if (!validate(req, res)) return;
    try {
        const updated = await complianceGate.setKycLevel({
            walletAddress: req.body.walletAddress,
            level: parseInt(req.body.level, 10),
            provider: req.body.provider || null,
            reference: req.body.reference || null,
        });
        logger.info({ walletAddress: updated.wallet_address, level: updated.level, provider: updated.provider }, 'KYC level updated');
        res.json({ success: true, kyc: updated });
    } catch (error) {
        logger.error(error, 'KYC level update failed');
        res.status(500).json({ error: 'Failed to update KYC level' });
    }
});

/**
 * POST /kyc/session — crea una sesión de verificación en Didit para la wallet
 * y devuelve la URL donde el usuario completa el KYC. El resultado llega por
 * el webhook /api/webhooks/kyc/didit, nunca por la respuesta de esta llamada.
 */
router.post('/kyc/session', autenticarConPlan, requireScope('wallet'), [
    body('walletAddress').isEthereumAddress(),
], async (req, res) => {
    if (!validate(req, res)) return;
    const { walletAddress } = req.body;
    if (!(await exigirTitularidadEnCuerpo(req, res, walletAddress))) return;

    const workflowId = process.env.DIDIT_WORKFLOW_ID || '';
    const callbackUrl = process.env.DIDIT_CALLBACK_URL || '';
    if (!process.env.DIDIT_API_KEY || !workflowId || !callbackUrl) {
        return res.status(503).json({ error: 'KYC provider not configured' });
    }

    try {
        const session = await diditAdapter.createSession({ walletAddress, workflowId, callbackUrl });
        res.json({ success: true, sessionId: session.sessionId, url: session.url });
    } catch (error) {
        logger.error({ error: error.message }, 'Didit session creation failed');
        res.status(502).json({ error: 'KYC session could not be created' });
    }
});

// ═══════════════════════════════════════════════════════════
//  HOSTED CHECKOUT — public, token-scoped order status
//  The bearer token (returned once at buy as hostedCheckoutUrl) is the only
//  credential: it reveals THIS order's payment state and instructions, never
//  the API surface. Consumed by the /c/:token page (routes/checkout.js).
// ═══════════════════════════════════════════════════════════

router.get('/checkout/:token([0-9a-f]{32})', async (req, res) => {
    try {
        const { rows } = await query(
            `SELECT id, status, amount_usd, platform_fee_usd, payment_method, note,
                    tx_hash, expires_at, created_at, updated_at
             FROM payment_transactions
             WHERE checkout_token = $1 AND type = 'buy' LIMIT 1`,
            [req.params.token]
        );
        if (rows.length === 0) {
            return res.status(404).json({ error: 'Checkout not found' });
        }
        const order = rows[0];
        let meta = {};
        try { meta = order.note ? JSON.parse(order.note) : {}; } catch { meta = {}; }

        // Solo lo que el pagador necesita — nada de app_id, wallets ajenas ni fees internos.
        res.set('Cache-Control', 'no-store');
        res.json({
            success: true,
            checkout: {
                paymentId: order.id,
                status: order.status,
                amountUSD: parseFloat(order.amount_usd || '0'),
                // Órdenes SEPA en EUR: el importe exacto que hay que transferir.
                amountEUR: meta.fiat?.currency === 'EUR' ? meta.fiat.grossAmount : undefined,
                method: order.payment_method,
                provider: meta.provider || order.payment_method,
                onchain: meta.provider === 'onchain'
                    ? { token: meta.token, treasury: meta.treasury, expectedBez: meta.expectedBez, sendFrom: meta.sendFrom }
                    : undefined,
                bank: meta.provider === 'bank_transfer'
                    ? { iban: meta.iban, bic: meta.bic, beneficiary: meta.beneficiaryAlias, reference: `BEZ-${order.id}` }
                    : undefined,
                stripeUrl: meta.provider === 'stripe_payment_link'
                    ? getStripePaymentLink(meta.stripeUseCase || 'token_purchase')?.url
                    : undefined,
                txHash: order.tx_hash || undefined,
                expiresAt: order.expires_at,
                createdAt: order.created_at,
                updatedAt: order.updated_at,
            },
        });
    } catch (error) {
        logger.error(error, 'Checkout status fetch failed');
        res.status(500).json({ error: 'Failed to fetch checkout' });
    }
});

// ═══════════════════════════════════════════════════════════
//  ONBOARDING ASISTIDO — público, acotado por token
//
//  El token de la URL es la única credencial, igual que en el checkout: revela
//  ESTA sesión de alta y nada más. Lo tiene la persona que abrió el enlace
//  desde su IA, y el prefill que devuelve son sus propios datos —los que el
//  agente recogió de su conversación—, así que puede verlos.
//
//  Lo que NO devuelve, ni aunque el token sea válido: app_id, org_id, la IP de
//  origen ni nada de otra sesión. Consumido por la página /o/:token.
// ═══════════════════════════════════════════════════════════

const onboardingSession = require('../services/onboardingSession');
const credentialIssuance = require('../services/credentialIssuance');
const onboardingLogin = require('../services/onboardingLogin');
const telemetry = require('../services/telemetryPipeline');

router.get('/onboarding/:token([0-9a-f]{64})', async (req, res) => {
    try {
        const sesion = await onboardingSession.porToken(req.params.token);
        if (!sesion) return res.status(404).json({ error: 'Onboarding session not found' });

        res.set('Cache-Control', 'no-store');
        res.json({
            success: true,
            onboarding: {
                ...onboardingSession.estadoPublico(sesion),
                // El prefill sí va aquí y no en el estado que ve el agente:
                // esta respuesta la lee el navegador de la persona, aquella
                // acaba en el contexto de un modelo.
                prefill: sesion.prefill || {},
            },
        });
    } catch (error) {
        logger.error(error, 'Onboarding status fetch failed');
        res.status(500).json({ error: 'Failed to fetch onboarding session' });
    }
});

/** Avance dentro de la pantalla. No acepta ningún dato, sólo en qué paso va. */
router.post('/onboarding/:token([0-9a-f]{64})/step', async (req, res) => {
    try {
        const paso = typeof req.body?.step === 'string' ? req.body.step.slice(0, 64) : null;
        const sesion = await onboardingSession.avanzar(req.params.token, { step: paso, status: 'en_curso' });
        if (!sesion) return res.status(404).json({ error: 'Onboarding session not found' });
        res.set('Cache-Control', 'no-store');
        res.json({ success: true, onboarding: onboardingSession.estadoPublico(sesion) });
    } catch (error) {
        if (error.code) return res.status(400).json({ error: error.message, code: error.code });
        logger.error(error, 'Onboarding step failed');
        res.status(500).json({ error: 'Failed to advance onboarding session' });
    }
});

/**
 * Cierre de la sesión.
 *
 * No recibe ningún dato de negocio: lo que la persona introduce en la pantalla
 * va a su destino real —proveedor de pagos, alta de organización, su propia
 * máquina— por sus propias rutas, cada una con su validación. Esto sólo marca
 * que el vale se ha consumido, para que el agente pueda seguir la conversación.
 */
router.post('/onboarding/:token([0-9a-f]{64})/complete', async (req, res) => {
    try {
        const sesion = await onboardingSession.completar(req.params.token);
        if (!sesion) return res.status(404).json({ error: 'Onboarding session not found' });
        res.set('Cache-Control', 'no-store');
        res.json({ success: true, onboarding: onboardingSession.estadoPublico(sesion) });
    } catch (error) {
        if (error.code) return res.status(409).json({ error: error.message, code: error.code });
        logger.error(error, 'Onboarding completion failed');
        res.status(500).json({ error: 'Failed to complete onboarding session' });
    }
});

/**
 * POST /onboarding/:token/login — identificación en el flujo `connect`.
 *
 * Es el único formulario de contraseña de esta plataforma que se sirve sin
 * credencial previa, así que lleva limitador propio además del contador por
 * sesión: el de la sesión acota un enlace, éste acota la IP que pruebe con
 * muchos enlaces.
 *
 * No devuelve token ninguno. La persona se identifica para que la pantalla sepa
 * qué organizaciones ofrecerle; el token de la URL sigue siendo la única
 * credencial del flujo.
 */
const onboardingLoginLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: parseInt(process.env.ONBOARDING_LOGIN_RATE_MAX, 10) || 20,
    keyGenerator: (req) => `onbLogin:${req.ip}`,
    message: { error: 'Demasiados intentos de identificación.', code: 'LOGIN_RATE_LIMIT' },
    standardHeaders: true,
    legacyHeaders: false,
});

router.post('/onboarding/:token([0-9a-f]{64})/login', onboardingLoginLimiter, async (req, res) => {
    try {
        const r = await onboardingLogin.identificar(req.params.token, {
            email: req.body?.email,
            password: req.body?.password,
        });
        res.set('Cache-Control', 'no-store');
        res.json({ success: true, ...r });
    } catch (error) {
        if (error.code === 'LOGIN_CREDENCIALES' || error.code === 'LOGIN_INTENTOS_AGOTADOS') {
            return res.status(401).json({ error: error.message, code: error.code });
        }
        if (error.code) return res.status(400).json({ error: error.message, code: error.code });
        // El detalle al log; al cliente, una frase. Un fallo aquí no puede
        // contar nada sobre qué correos existen.
        logger.error(error, 'Onboarding login failed');
        res.status(500).json({ error: 'No se pudo completar la identificación.' });
    }
});

/**
 * POST /onboarding/:token/issue — lo que la pantalla ENTREGA.
 *
 * Es el único sitio de la plataforma donde sale una credencial nueva, y sale
 * una vez: se devuelve en esta respuesta —al navegador de la persona— y se
 * guarda hasheada. No hay forma de volver a verla, ni aquí ni en el panel.
 *
 * El token de la URL es la autorización. No hace falta api-key porque la sesión
 * ya sabe de quién es: la abrió una herramienta MCP autenticada.
 */
router.post('/onboarding/:token([0-9a-f]{64})/issue', async (req, res) => {
    try {
        const emitido = await credentialIssuance.emitir(req.params.token, {
            nombre: typeof req.body?.nombre === 'string' ? req.body.nombre : null,
            organizationId: typeof req.body?.organizationId === 'string' ? req.body.organizationId : null,
            entorno: req.body?.entorno === 'produccion' ? 'produccion' : 'sandbox',
        });
        // no-store aquí no es rutina: sin él, un proxy o el propio navegador
        // podrían dejar la credencial en caché en disco.
        res.set('Cache-Control', 'no-store');
        res.set('Pragma', 'no-cache');
        res.json({ success: true, emitido });
    } catch (error) {
        if (error.code === 'ISSUE_YA_EMITIDO') {
            return res.status(409).json({ error: error.message, code: error.code });
        }
        if (error.code) {
            return res.status(400).json({ error: error.message, code: error.code });
        }
        logger.error(error, 'Credential issuance failed');
        res.status(500).json({ error: 'No se pudo emitir la credencial.' });
    }
});

/**
 * POST /nodes/register — el nodo se presenta con su vale.
 *
 * Llega desde la máquina del cliente y sin credencial previa: el token de
 * registro ES la credencial y se consume al usarlo. Lo que el nodo manda es su
 * clave PÚBLICA; si manda una privada por error se rechaza en vez de guardarla.
 */
router.post('/nodes/register', async (req, res) => {
    try {
        const nodo = await credentialIssuance.registrarNodo({
            registrationToken: req.body?.registrationToken,
            publicKey: req.body?.publicKey,
            version: req.body?.version || null,
        });
        res.set('Cache-Control', 'no-store');
        res.status(201).json({ success: true, nodo });
    } catch (error) {
        if (error.code) return res.status(400).json({ error: error.message, code: error.code });
        logger.error(error, 'Node registration failed');
        res.status(500).json({ error: 'No se pudo registrar el nodo.' });
    }
});

/** GET /nodes — los nodos de quien llama. Nunca devuelve tokens ni claves privadas. */
router.get('/nodes', autenticarConPlan, requireScope('contracts', 'wallet'), async (req, res) => {
    try {
        // authenticateGateway acepta también un JWT de usuario, y por esa vía no
        // hay `registeredApp`. Un nodo pertenece a una api-key, no a una sesión
        // de usuario: se dice en claro en lugar de reventar con un 500.
        if (!req.registeredApp?.id) {
            return res.status(400).json({
                error: 'Los nodos se consultan con la api-key de la organización, no con una sesión de usuario.',
                code: 'NODES_REQUIERE_API_KEY',
            });
        }
        res.json({ success: true, nodos: await credentialIssuance.listarNodos(req.registeredApp.id) });
    } catch (error) {
        logger.error(error, 'Node listing failed');
        res.status(500).json({ error: 'No se pudieron listar los nodos.' });
    }
});

// ═══════════════════════════════════════════════════════════
//  PRIVACIDAD — derechos del interesado sobre la telemetría
//
//  RGPD arts. 15 (acceso), 17 (supresión) y 21 (oposición). Van con la api-key
//  del cliente porque es lo que identifica al inquilino cuyos datos son.
//
//  La oposición TIENE que poder ejercerse de forma tan sencilla como se recoge
//  el dato. Por eso es un endpoint y un interruptor en el panel, no un correo a
//  soporte: un derecho que exige abrir un ticket es un derecho con fricción
//  puesta a propósito, y eso no se sostiene ante una inspección.
//
//  Detalle completo: docs/PRIVACIDAD_TELEMETRIA.md
// ═══════════════════════════════════════════════════════════

/** GET /privacy/telemetry — qué se recoge, con qué base y hasta cuándo (art. 13). */
router.get('/privacy/telemetry', autenticarSinCupo, async (req, res) => {
    try {
        if (!req.registeredApp?.id) {
            return res.status(400).json({ error: 'Se consulta con la api-key de la organización.' });
        }
        const [prefs, permiso] = await Promise.all([
            telemetry.obtenerPreferencias(req.registeredApp.id),
            telemetry.permiteRecoger(req.registeredApp.id, req.plan),
        ]);
        res.set('Cache-Control', 'no-store');
        res.json({
            success: true,
            preferencias: prefs,
            recogiendo: { telemetria: permiso.telemetria, episodios: permiso.episodios, motivo: permiso.motivo },
            informacion: {
                finalidad: 'Mejorar el servicio automatizado: detectar huecos de catálogo, descripciones de '
                    + 'herramienta mal entendidas y flujos que merecen empaquetarse.',
                baseJuridica: 'Interés legítimo (art. 6.1.f RGPD), con derecho de oposición (art. 21).',
                queSeRecoge: 'Qué herramienta, la FORMA de los argumentos (nombres y tipos, nunca valores), '
                    + 'latencia, error, reintento y resultado de las aprobaciones.',
                queNoSeRecoge: 'El contenido de tus llamadas, tus documentos, importes, direcciones ni texto libre.',
                plazos: { telemetriaDias: telemetry.DIAS_TELEMETRIA, episodiosMeses: telemetry.MESES_EPISODIOS },
                entrenamiento: 'El contenido de tus operaciones no se usa para entrenar modelos en ningún plan.',
                documento: 'docs/PRIVACIDAD_TELEMETRIA.md',
            },
        });
    } catch (error) {
        logger.error(error, 'Privacy status failed');
        res.status(500).json({ error: 'No se pudo consultar el estado de privacidad.' });
    }
});

/** POST /privacy/telemetry — oposición al tratamiento (art. 21). Efecto inmediato. */
router.post('/privacy/telemetry', autenticarSinCupo, async (req, res) => {
    try {
        if (!req.registeredApp?.id) {
            return res.status(400).json({ error: 'Se configura con la api-key de la organización.' });
        }
        const prefs = await telemetry.fijarPreferencias(req.registeredApp.id, {
            telemetria: req.body?.telemetria !== false,
            episodios: req.body?.episodios !== false,
        });
        res.set('Cache-Control', 'no-store');
        res.json({ success: true, preferencias: prefs });
    } catch (error) {
        logger.error(error, 'Privacy preferences failed');
        res.status(500).json({ error: 'No se pudieron guardar las preferencias.' });
    }
});

/** GET /privacy/telemetry/export — derecho de acceso (art. 15). */
router.get('/privacy/telemetry/export', autenticarSinCupo, async (req, res) => {
    try {
        if (!req.registeredApp?.id) {
            return res.status(400).json({ error: 'Se exporta con la api-key de la organización.' });
        }
        const filas = await telemetry.exportarDe(req.registeredApp.id);
        res.set('Cache-Control', 'no-store');
        res.json({ success: true, total: filas.length, registros: filas });
    } catch (error) {
        logger.error(error, 'Privacy export failed');
        res.status(500).json({ error: 'No se pudo exportar la telemetría.' });
    }
});

/**
 * DELETE /privacy/telemetry — derecho de supresión (art. 17).
 *
 * Borra la telemetría de este inquilino. Los episodios NO se borran y la
 * respuesta lo dice: están agregados por sector y ya no contienen dato que
 * permita identificarlo, así que no son suyos que suprimir. Callarlo sería
 * dejarle creer que borró algo que sigue ahí.
 */
router.delete('/privacy/telemetry', autenticarSinCupo, async (req, res) => {
    try {
        if (!req.registeredApp?.id) {
            return res.status(400).json({ error: 'Se suprime con la api-key de la organización.' });
        }
        const r = await telemetry.suprimirDe(req.registeredApp.id);
        res.set('Cache-Control', 'no-store');
        res.json({
            success: true,
            ...r,
            nota: 'Los episodios agregados por sector no se borran: ya no contienen dato que permita '
                + 'identificar a tu organización, así que no son datos personales tuyos.',
        });
    } catch (error) {
        logger.error(error, 'Privacy deletion failed');
        res.status(500).json({ error: 'No se pudo suprimir la telemetría.' });
    }
});

// ═══════════════════════════════════════════════════════════
//  OUTBOUND WEBHOOKS — signed payment events per registered app
//  Deliveries signed with X-BeZhas-Signature (sha256=<hex HMAC>), the format
//  @bezhas/connect webhooks.verify checks. Retries with exponential backoff.
// ═══════════════════════════════════════════════════════════

const requireAppForWebhooks = (req, res, next) => {
    if (!req.registeredApp) {
        return res.status(401).json({ error: 'Webhook endpoints require API-key auth (x-api-key)' });
    }
    next();
};

/**
 * POST /webhooks/register — subscribe a URL to payment events.
 * The signing secret is returned ONCE; store it to verify deliveries.
 */
router.post('/webhooks/register', autenticarSinCupo, requireAppForWebhooks, [
    body('url').isURL({ protocols: ['https'], require_protocol: true }),
    body('events').optional().isArray({ min: 1, max: 10 }),
], async (req, res) => {
    if (!validate(req, res)) return;
    try {
        await validarDestinoPublico(req.body.url);
    } catch (err) {
        return res.status(400).json({ error: err.message, code: err.code || 'DESTINATION_NOT_ALLOWED' });
    }
    const events = (req.body.events || ['payment.settled']).map(String);
    const secret = paymentWebhooks.generateSecret();
    try {
        const { rows } = await query(
            `INSERT INTO payment_webhooks (app_id, url, secret, events)
             VALUES ($1, $2, $3, $4::jsonb)
             ON CONFLICT (app_id, url) DO UPDATE SET events = $4::jsonb, secret = $3, is_active = TRUE
             RETURNING id, url, events, created_at`,
            [req.registeredApp.id, req.body.url, secret, JSON.stringify(events)]
        );
        res.json({
            success: true,
            webhook: rows[0],
            secret, // shown only on registration — never retrievable again
            signatureHeader: 'X-BeZhas-Signature-V2',
            signatureFormat: 'v1=<hex(hmacSha256(secret, `${X-BeZhas-Timestamp}.${rawBody}`))>',
            timestampHeader: 'X-BeZhas-Timestamp',
            toleranceSeconds: 300,
            legacySignatureHeader: 'X-BeZhas-Signature',
        });
    } catch (error) {
        logger.error(error, 'Webhook registration failed');
        res.status(500).json({ error: 'Failed to register webhook' });
    }
});

/** GET /webhooks — list this app's webhooks (secrets never returned). */
router.get('/webhooks', autenticarSinCupo, requireAppForWebhooks, async (req, res) => {
    try {
        const { rows } = await query(
            `SELECT id, url, events, is_active, created_at
             FROM payment_webhooks WHERE app_id = $1 ORDER BY created_at DESC`,
            [req.registeredApp.id]
        );
        res.json({ success: true, webhooks: rows });
    } catch (error) {
        logger.error(error, 'Webhook list failed');
        res.status(500).json({ error: 'Failed to list webhooks' });
    }
});

/** GET /webhooks/deliveries — recent delivery attempts (incl. dead-letter). */
router.get('/webhooks/deliveries', autenticarSinCupo, requireAppForWebhooks, async (req, res) => {
    try {
        const status = ['pending', 'delivered', 'dead'].includes(req.query.status) ? req.query.status : null;
        const { rows } = await query(
            `SELECT d.id, d.webhook_id, d.event_name, d.status, d.attempts, d.max_attempts,
                    d.last_http_status, d.last_error, d.next_attempt_at, d.created_at, w.url
             FROM payment_webhook_deliveries d
             JOIN payment_webhooks w ON w.id = d.webhook_id
             WHERE w.app_id = $1 ${status ? 'AND d.status = $2' : ''}
             ORDER BY d.created_at DESC LIMIT 100`,
            status ? [req.registeredApp.id, status] : [req.registeredApp.id]
        );
        res.json({ success: true, deliveries: rows });
    } catch (error) {
        logger.error(error, 'Webhook deliveries fetch failed');
        res.status(500).json({ error: 'Failed to fetch deliveries' });
    }
});

/** POST /webhooks/deliveries/:id/retry — re-queue a dead delivery. */
router.post('/webhooks/deliveries/:id/retry', autenticarSinCupo, requireAppForWebhooks, [
    param('id').isInt({ min: 1 }),
], async (req, res) => {
    if (!validate(req, res)) return;
    try {
        const { rows } = await query(
            `UPDATE payment_webhook_deliveries d
             SET status = 'pending', attempts = 0, next_attempt_at = NOW(), updated_at = NOW()
             FROM payment_webhooks w
             WHERE d.id = $1 AND w.id = d.webhook_id AND w.app_id = $2 AND d.status = 'dead'
             RETURNING d.id, d.status`,
            [parseInt(req.params.id, 10), req.registeredApp.id]
        );
        if (rows.length === 0) {
            return res.status(404).json({ error: 'Dead delivery not found for this app' });
        }
        res.json({ success: true, delivery: rows[0] });
    } catch (error) {
        logger.error(error, 'Webhook retry failed');
        res.status(500).json({ error: 'Failed to retry delivery' });
    }
});

/** DELETE /webhooks/:id — deactivate a webhook. */
router.delete('/webhooks/:id', autenticarSinCupo, requireAppForWebhooks, [
    param('id').isInt({ min: 1 }),
], async (req, res) => {
    if (!validate(req, res)) return;
    try {
        const { rows } = await query(
            `UPDATE payment_webhooks SET is_active = FALSE
             WHERE id = $1 AND app_id = $2 RETURNING id`,
            [parseInt(req.params.id, 10), req.registeredApp.id]
        );
        if (rows.length === 0) {
            return res.status(404).json({ error: 'Webhook not found for this app' });
        }
        res.json({ success: true, deactivated: rows[0].id });
    } catch (error) {
        logger.error(error, 'Webhook delete failed');
        res.status(500).json({ error: 'Failed to deactivate webhook' });
    }
});

// ═══════════════════════════════════════════════════════════
//  SUBSCRIPTION & ENTITLEMENTS — plan + active SubApps per registered app
//  Consumed by the @bezhas/connect SDK (subscription module) and the
//  embed widget. Infra surface: never entitlement-gated itself.
// ═══════════════════════════════════════════════════════════

// Subscription is per registered app (API key). JWT-only sessions have no
// app identity to attach a subscription to.
const requireRegisteredApp = (req, res, next) => {
    if (!req.registeredApp) {
        return res.status(401).json({ error: 'Subscription endpoints require API-key auth (x-api-key)' });
    }
    next();
};

async function loadSubscription(appId) {
    const { rows } = await query(
        'SELECT plan_id, subapps, status, renews_at FROM gateway_subscriptions WHERE app_id = $1',
        [appId]
    );
    if (rows.length === 0) {
        return { plan: 'starter', addons: [], status: 'active', renewsAt: null };
    }
    const row = rows[0];
    const addons = Array.isArray(row.subapps) ? row.subapps : [];
    return { plan: row.plan_id, addons, status: row.status, renewsAt: row.renews_at };
}

/**
 * GET /subscription — Current plan + active SubApps (entitlements).
 * Shape matches Entitlements.fromApi in @bezhas/connect: { plan, subapps, ... }.
 */
router.get('/subscription', autenticarSinCupo, requireRegisteredApp, async (req, res) => {
    try {
        const sub = await loadSubscription(req.registeredApp.id);
        res.json({
            success: true,
            plan: sub.plan,
            subapps: [...new Set([...CORE_SUBAPPS, ...sub.addons])],
            addons: sub.addons,
            status: sub.status,
            renewsAt: sub.renewsAt,
        });
    } catch (error) {
        logger.error(error, 'Subscription fetch failed');
        res.status(500).json({ error: 'Failed to fetch subscription' });
    }
});

/**
 * GET /subscription/quote — Price a plan config without committing.
 * Query: plan (o planId), addons (csv), annual (1|true), payWithBez (1|true).
 * Same calculation as the Hub landing (config/plans.js is a mirror of the
 * canonical Hub config).
 */
router.get('/subscription/quote', autenticarSinCupo, requireRegisteredApp, (req, res) => {
    const planId = req.query.plan || req.query.planId;
    const annual = req.query.annual === '1' || req.query.annual === 'true';
    const payWithBez = req.query.payWithBez === '1' || req.query.payWithBez === 'true';
    const addons = String(req.query.addons || '').split(',').map(s => s.trim()).filter(Boolean);

    const unknownAddons = addons.filter(a => !ACTIVATABLE_SUBAPPS.includes(a));
    if (unknownAddons.length > 0) {
        return res.status(400).json({
            error: `Unknown SubApp addon(s): ${unknownAddons.join(', ')}`,
            activatable: ACTIVATABLE_SUBAPPS,
        });
    }

    try {
        const quote = calculateSubscription({ planId, payWithBez, annual });
        res.json({ success: true, ...quote, addons });
    } catch (error) {
        if (error.code === 'UNKNOWN_PLAN') {
            return res.status(404).json({ error: error.message, plans: PLANS.map(p => p.id) });
        }
        logger.error(error, 'Subscription quote failed');
        res.status(500).json({ error: 'Failed to quote subscription' });
    }
});

/**
 * POST /subscription/activate — Activate a SubApp (adds it to the bill +
 * entitlements). Idempotent.
 */
router.post('/subscription/activate', autenticarSinCupo, requireRegisteredApp, [
    body('subapp').isString().notEmpty(),
], async (req, res) => {
    if (!validate(req, res)) return;
    const { subapp } = req.body;
    if (CORE_SUBAPPS.includes(subapp)) {
        const sub = await loadSubscription(req.registeredApp.id).catch(() => ({ addons: [] }));
        return res.json({ success: true, subapp, alreadyIncluded: true, subapps: [...new Set([...CORE_SUBAPPS, ...sub.addons])] });
    }
    if (!ACTIVATABLE_SUBAPPS.includes(subapp)) {
        return res.status(404).json({ error: `Unknown SubApp: ${subapp}`, activatable: ACTIVATABLE_SUBAPPS });
    }

    try {
        const sub = await loadSubscription(req.registeredApp.id);
        const next = [...new Set([...sub.addons, subapp])];
        await query(
            `INSERT INTO gateway_subscriptions (app_id, subapps)
             VALUES ($1, $2::jsonb)
             ON CONFLICT (app_id) DO UPDATE SET subapps = $2::jsonb, updated_at = NOW()`,
            [req.registeredApp.id, JSON.stringify(next)]
        );
        res.json({ success: true, subapp, subapps: [...new Set([...CORE_SUBAPPS, ...next])] });
    } catch (error) {
        logger.error(error, 'Subscription activate failed');
        res.status(500).json({ error: 'Failed to activate SubApp' });
    }
});

/**
 * POST /subscription/starter/subscribe — Alta en el plan Starter (pago por
 * uso). Crea customer + suscripción Stripe con precio medido y 15 días de
 * prueba gratis. El consumo se factura por créditos API (usage-pricing.js).
 */
router.post('/subscription/starter/subscribe', autenticarSinCupo, requireRegisteredApp, [
    body('email').isEmail(),
    body('name').optional().isString(),
], async (req, res) => {
    if (!validate(req, res)) return;
    try {
        const { subscribeStarter } = require('../services/usageBilling');
        const result = await subscribeStarter({
            appId: req.registeredApp.id,
            email: req.body.email,
            name: req.body.name,
        });
        res.json({ success: true, plan: 'starter', billing: 'payg', ...result });
    } catch (error) {
        if (error.code === 'STARTER_PRICE_MISSING') {
            return res.status(503).json({ error: 'Starter pay-per-use price not configured yet' });
        }
        logger.error(error, 'Starter subscribe failed');
        res.status(500).json({ error: 'Failed to subscribe to Starter plan' });
    }
});

/**
 * GET /subscription/credits — Saldo prepago de la API (plan Starter): saldo,
 * paquetes de recarga, modelos disponibles y últimos movimientos.
 */
router.get('/subscription/credits', autenticarSinCupo, requireRegisteredApp, async (req, res) => {
    try {
        const apiCredits = require('../services/apiCredits');
        res.json({ success: true, plan: req.plan, ...(await apiCredits.resumen(req.registeredApp.id)) });
    } catch (error) {
        logger.error(error, 'Credits fetch failed');
        res.status(500).json({ error: 'No se pudo leer el saldo', code: 'CREDITS_UNAVAILABLE' });
    }
});

/**
 * POST /subscription/credits/checkout — Recarga de saldo. Devuelve la URL de
 * Stripe Checkout; el saldo se abona cuando el webhook confirma el cobro.
 * Cuerpo: { packageId } (saldo_10 | saldo_25 | saldo_50 | saldo_100) o { amountEur }.
 */
router.post('/subscription/credits/checkout', autenticarSinCupo, requireRegisteredApp, [
    body('packageId').optional().isString(),
    body('amountEur').optional().isFloat({ gt: 0 }),
    body('email').optional().isEmail(),
], async (req, res) => {
    if (!validate(req, res)) return;
    const apiCredits = require('../services/apiCredits');
    try {
        const out = await apiCredits.crearCheckout({
            appId: req.registeredApp.id,
            packageId: req.body.packageId,
            amountEur: req.body.amountEur,
            email: req.body.email,
        });
        res.json({ success: true, url: out.url, eur: out.eur, credits: out.credits });
    } catch (error) {
        if (error instanceof apiCredits.CreditError) return res.status(error.status).json({ error: error.message, code: error.code });
        logger.error(error, 'Credits checkout failed');
        res.status(502).json({ error: 'No se pudo iniciar el pago', code: 'CHECKOUT_FAILED' });
    }
});

/**
 * GET /subscription/usage — Consumo del ciclo actual (ledger local) y cupo de acciones de IA.
 */
router.get('/subscription/usage', autenticarSinCupo, requireRegisteredApp, async (req, res) => {
    try {
        const { rows } = await query(
            `SELECT COUNT(*)::int AS calls, COALESCE(SUM(credits),0)::int AS credits,
                    COALESCE(SUM(billable_eur),0)::numeric AS billable_eur
             FROM gateway_usage_ledger
             WHERE app_id = $1 AND created_at >= date_trunc('month', NOW())`,
            [req.registeredApp.id]
        );
        const u = rows[0] || { calls: 0, credits: 0, billable_eur: 0 };
        // Cupo de acciones de IA del plan (REST, MCP y chat juntos). limit null = ilimitado.
        const aiActions = await cupoAcciones().consumo({ app: req.registeredApp, plan: req.plan });
        res.json({
            success: true, period: 'current_month', calls: u.calls, credits: u.credits, billableEUR: Number(u.billable_eur),
            plan: req.plan, aiActions,
        });
    } catch (error) {
        logger.error(error, 'Usage fetch failed');
        res.status(500).json({ error: 'Failed to fetch usage' });
    }
});

/**
 * POST /subscription/deactivate — Deactivate a SubApp at the next cycle.
 * Core SubApps cannot be deactivated.
 */
router.post('/subscription/deactivate', autenticarSinCupo, requireRegisteredApp, [
    body('subapp').isString().notEmpty(),
], async (req, res) => {
    if (!validate(req, res)) return;
    const { subapp } = req.body;
    if (CORE_SUBAPPS.includes(subapp)) {
        return res.status(400).json({ error: `SubApp "${subapp}" is included in every subscription and cannot be deactivated` });
    }

    try {
        const sub = await loadSubscription(req.registeredApp.id);
        const next = sub.addons.filter(a => a !== subapp);
        await query(
            `INSERT INTO gateway_subscriptions (app_id, subapps)
             VALUES ($1, $2::jsonb)
             ON CONFLICT (app_id) DO UPDATE SET subapps = $2::jsonb, updated_at = NOW()`,
            [req.registeredApp.id, JSON.stringify(next)]
        );
        res.json({ success: true, subapp, subapps: [...new Set([...CORE_SUBAPPS, ...next])] });
    } catch (error) {
        logger.error(error, 'Subscription deactivate failed');
        res.status(500).json({ error: 'Failed to deactivate SubApp' });
    }
});

// ═══════════════════════════════════════════════════════════
//  NETWORK STATS — Public (used by landing pages)
// ═══════════════════════════════════════════════════════════

router.get('/network/stats', async (req, res) => {
    try {
        const [validators, bridgeVol, txCount, stakingAgg, farmingAgg, tokenPrice, nftCount, latestAnalytics] = await Promise.all([
            query('SELECT COUNT(*) as total, COUNT(*) FILTER (WHERE is_active = true) as active FROM validators').catch(() => ({ rows: [{ total: 0, active: 0 }] })),
            query("SELECT COALESCE(SUM(amount), 0) as total FROM bridge_transfers WHERE status = 'finalized'").catch(() => ({ rows: [{ total: 0 }] })),
            query('SELECT COUNT(*) as total FROM transactions').catch(() => ({ rows: [{ total: 0 }] })),
            query("SELECT COALESCE(SUM(amount_staked), 0) as total_staked, COUNT(*) FILTER (WHERE is_active = true) as active_positions FROM staking_positions").catch(() => ({ rows: [{ total_staked: 0, active_positions: 0 }] })),
            query("SELECT COALESCE(SUM(lp_amount), 0) as tvl, COUNT(*) FILTER (WHERE is_active = true) as active_farms FROM farming_positions").catch(() => ({ rows: [{ tvl: 0, active_farms: 0 }] })),
            query("SELECT price_usd, change_24h FROM token_price_cache WHERE symbol = 'BEZ' LIMIT 1").catch(() => ({ rows: [] })),
            query('SELECT COUNT(*) as total FROM nfts').catch(() => ({ rows: [{ total: 0 }] })),
            query('SELECT * FROM daily_analytics ORDER BY date DESC LIMIT 1').catch(() => ({ rows: [] })),
        ]);

        const { priceUSD, change24h } = bezPublicado(tokenPrice.rows[0]);
        // Supply real de BEZ-Coin en cadena (3.000 M en Polygon). Antes eran 100 M y un 42,8 %
        // «circulante» fijos, así que la capitalización publicada salía 70 veces menor. Sin nodo: null.
        let totalSupply = null;
        try {
            const chainId = cadenaPorDefecto();
            const info = await contractService.getTokenInfo(resolveBEZToken(chainId), chainId);
            totalSupply = parseFloat(info.totalSupply);
        } catch (e) {
            logger.warn({ error: e.message }, 'network/stats: supply on-chain no disponible');
        }
        const totalStaked = parseFloat(stakingAgg.rows[0].total_staked);
        const circulatingSupply = totalSupply;
        const marketCap = totalSupply === null ? null : priceUSD * circulatingSupply;
        const tvl = parseFloat(farmingAgg.rows[0].tvl);
        const analytics = latestAnalytics.rows[0] || {};

        res.json({
            success: true,
            network: {
                validatorsTotal: parseInt(validators.rows[0].total),
                validatorsActive: parseInt(validators.rows[0].active),
                bridgeVolume: bridgeVol.rows[0].total,
                totalTransactions: parseInt(txCount.rows[0].total),
                // Cadena real del despliegue (137 en producción). Antes 2708 fijo: la L2 propia no está en marcha.
                chainId: cadenaPorDefecto(),
                status: 'operational',
                // Nadie mide la disponibilidad todavía: null en vez del 99,99 inventado (la web muestra «—»).
                uptime: null,
            },
            token: {
                priceUSD,
                change24h,
                totalSupply,
                circulatingSupply,
                marketCap,
                symbol: 'BEZ',
            },
            staking: {
                totalStaked,
                activePositions: parseInt(stakingAgg.rows[0].active_positions),
                // Sin contrato de staking leído en cadena no hay APR real: null en vez del 12,4 fijo.
                apr: null,
            },
            defi: {
                tvl: tvl * priceUSD, // TVL in USD
                tvlBEZ: tvl,
                activeFarms: parseInt(farmingAgg.rows[0].active_farms),
            },
            commerce: {
                totalNFTs: parseInt(nftCount.rows[0].total),
                newMints24h: parseInt(analytics.new_nfts_minted || 0),
                dailyTransactions: parseInt(analytics.total_transactions || 0),
                dailyVolume: parseFloat(analytics.total_volume_bez || 0),
                activeUsers: parseInt(analytics.active_users || 0),
            },
        });
    } catch (error) {
        logger.error(error, 'Network stats failed');
        res.status(500).json({ error: 'Failed to fetch network stats' });
    }
});

// ═══════════════════════════════════════════════════════════
//  CHAT / LLM GATEWAY — Internal AI proxy for UnifiedAgent
//  Called by UnifiedAgent._callLLM via AI_GATEWAY_URL
// ═══════════════════════════════════════════════════════════

/**
 * Internal auth for agent-to-gateway calls.
 * Uses INTERNAL_API_KEY (shared secret, NOT the gateway API key).
 */
const requireInternalKey = (req, res, next) => {
    const key = req.headers['authorization']?.replace('Bearer ', '') || req.headers['x-internal-key'];
    // Antes: `process.env.INTERNAL_API_KEY || 'dev-internal-key'`, sin ninguna
    // guarda de producción — si la variable faltaba, esta puerta al gateway de
    // IA quedaba abierta con una clave conocida y publicada en el repositorio.
    if (!INTERNAL_API_KEY || !key || !timingSafeMatch(key, INTERNAL_API_KEY)) {
        return res.status(401).json({ error: 'Internal auth required' });
    }
    next();
};

/**
 * Build a provider-agnostic chat request.
 * Priority: DeepSeek → Gemini → fallback
 */
async function callLLMProvider(messages) {
    const axios = require('axios');

    // ── DeepSeek ──────────────────────────────────────────
    if (process.env.DEEPSEEK_API_KEY) {
        try {
            const res = await axios.post(
                'https://api.deepseek.com/v1/chat/completions',
                { model: 'deepseek-chat', messages, max_tokens: 1024, temperature: 0.7 },
                {
                    headers: {
                        Authorization: `Bearer ${process.env.DEEPSEEK_API_KEY}`,
                        'Content-Type': 'application/json',
                    },
                    timeout: 30000,
                }
            );
            return res.data?.choices?.[0]?.message?.content || null;
        } catch (e) {
            logger.warn({ err: e.message }, 'DeepSeek failed, trying Gemini');
        }
    }

    // ── Gemini ────────────────────────────────────────────
    if (process.env.GEMINI_API_KEY) {
        try {
            // Convert messages to Gemini format (contents array)
            const contents = messages
                .filter(m => m.role !== 'system')
                .map(m => ({
                    role: m.role === 'assistant' ? 'model' : 'user',
                    parts: [{ text: m.content }],
                }));

            const systemInstruction = messages.find(m => m.role === 'system')?.content || '';

            const res = await axios.post(
                `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.0-flash:generateContent?key=${process.env.GEMINI_API_KEY}`,
                {
                    contents,
                    systemInstruction: systemInstruction ? { parts: [{ text: systemInstruction }] } : undefined,
                    generationConfig: { maxOutputTokens: 1024, temperature: 0.7 },
                },
                { timeout: 30000 }
            );
            return res.data?.candidates?.[0]?.content?.parts?.[0]?.text || null;
        } catch (e) {
            logger.warn({ err: e.message }, 'Gemini failed, using fallback');
        }
    }

    return null; // No LLM available
}

/**
 * POST /chat — Sync LLM call from UnifiedAgent (non-streaming).
 */
router.post('/chat', requireInternalKey, async (req, res) => {
    const { messages } = req.body || {};
    if (!Array.isArray(messages) || messages.length === 0) {
        return res.status(400).json({ error: 'messages array required' });
    }

    try {
        const text = await callLLMProvider(messages);
        if (text) {
            return res.json({
                choices: [{ message: { role: 'assistant', content: text } }],
                provider: process.env.DEEPSEEK_API_KEY ? 'deepseek' : 'gemini',
            });
        }
        // Graceful fallback when no LLM is configured
        return res.json({ text: null, fallback: true });
    } catch (err) {
        logger.error({ err: err.message }, 'Gateway /chat error');
        res.status(500).json({ error: 'LLM call failed', message: err.message });
    }
});

/**
 * POST /chat/stream — Streaming LLM call (SSE) from UnifiedAgent.
 * Emits OpenAI-compatible SSE: "data: {choices:[{delta:{content:'...'}}]}\n\n"
 */
router.post('/chat/stream', requireInternalKey, async (req, res) => {
    const { messages } = req.body || {};
    if (!Array.isArray(messages) || messages.length === 0) {
        return res.status(400).json({ error: 'messages array required' });
    }

    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders();

    const sendChunk = (content) => {
        const data = JSON.stringify({ choices: [{ delta: { content } }] });
        res.write(`data: ${data}\n\n`);
        if (typeof res.flush === 'function') res.flush();
    };

    try {
        const axios = require('axios');

        // ── DeepSeek streaming ──────────────────────────────
        if (process.env.DEEPSEEK_API_KEY) {
            try {
                const response = await axios.post(
                    'https://api.deepseek.com/v1/chat/completions',
                    { model: 'deepseek-chat', messages, max_tokens: 1024, temperature: 0.7, stream: true },
                    {
                        headers: {
                            Authorization: `Bearer ${process.env.DEEPSEEK_API_KEY}`,
                            'Content-Type': 'application/json',
                            Accept: 'text/event-stream',
                        },
                        responseType: 'stream',
                        timeout: 60000,
                    }
                );

                let buffer = '';
                response.data.on('data', (chunk) => {
                    buffer += chunk.toString();
                    const lines = buffer.split('\n');
                    buffer = lines.pop(); // Keep incomplete line in buffer

                    for (const line of lines) {
                        if (line.startsWith('data:')) {
                            const json = line.slice(5).trim();
                            if (json === '[DONE]') return;
                            try {
                                const parsed = JSON.parse(json);
                                const token = parsed.choices?.[0]?.delta?.content || '';
                                if (token) sendChunk(token);
                            } catch { /* malformed — skip */ }
                        }
                    }
                });

                await new Promise((resolve, reject) => {
                    response.data.on('end', resolve);
                    response.data.on('error', reject);
                });

                res.write('data: [DONE]\n\n');
                return res.end();
            } catch (e) {
                logger.warn({ err: e.message }, 'DeepSeek stream failed, falling back to Gemini');
            }
        }

        // ── Gemini fallback (non-streaming, but chunked for UX) ──────────
        const text = await callLLMProvider(messages);
        if (text) {
            // Emit word-by-word to simulate streaming
            const words = text.split(' ');
            for (let i = 0; i < words.length; i += 4) {
                sendChunk(words.slice(i, i + 4).join(' ') + (i + 4 < words.length ? ' ' : ''));
                await new Promise(r => setTimeout(r, 20));
            }
        } else {
            sendChunk('Sin LLM configurado. Añade DEEPSEEK_API_KEY o GEMINI_API_KEY al .env.');
        }

        res.write('data: [DONE]\n\n');
        res.end();

    } catch (err) {
        logger.error({ err: err.message }, 'Gateway /chat/stream error');
        res.write(`data: ${JSON.stringify({ error: err.message })}\n\n`);
        res.end();
    }
});

module.exports = router;
