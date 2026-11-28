const crypto = require('crypto');
const { ethers } = require('ethers');
const pool = require('../../db/pool');
const vault = require('../../services/treasuryVault');

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ADDR = /^0x[0-9a-fA-F]{40}$/;
const CURRENCIES = ['ETH', 'BEZ', 'USD'];
const ROLES = ['admin', 'treasurer', 'operator'];
const MAX_IMPORTE = 1e9;

const err = (code, message, extra = {}) => Object.assign(new Error(message), { code, ...extra });
const txt = (v, max) => (v == null || v === '' ? null : String(v).trim().slice(0, max));

/** Campos bancarios conocidos. Cualquier otra clave se descarta. */
const CAMPOS_BANCO = ['accountName', 'accountNumber', 'bankName', 'swiftCode', 'iban', 'routingNumber', 'country'];
const limpiarBanco = (b) => Object.fromEntries(CAMPOS_BANCO.filter((k) => b && b[k] != null && b[k] !== '').map((k) => [k, String(b[k]).trim().slice(0, 100)]));

/** El panel reenvía la configuración tal como la recibió: el número enmascarado («****1234») NO debe pisar el real. */
const esEnmascarado = (v) => typeof v === 'string' && v.includes('*');
const enmascarar = (v) => (v == null ? v : String(v).replace(/.(?=.{4})/g, '*'));
const bancoPublico = (b) => (b ? { accountName: b.accountName, accountNumber: enmascarar(b.accountNumber), bankName: b.bankName, country: b.country } : null);

/** Huella estable del destino: lo que firman los firmantes (y no se puede cambiar después sin invalidar las firmas). */
const huellaDestino = (w) => (w.destination.type === 'wallet'
    ? `wallet:${w.destination.address.toLowerCase()}`
    : `bank:${crypto.createHash('sha256').update(w.destinationBankEncrypted || '').digest('hex')}`);

/** Mensaje que firma (EIP-191) cada firmante. Incluye todo lo que se aprueba: importe, moneda, destino y solicitante. */
function mensajeFirma(w) {
    return ['BeZhas Treasury Withdrawal', `id:${w.id}`, `amount:${w.amount}`, `currency:${w.currency}`, `destination:${huellaDestino(w)}`, `requestedBy:${w.requestedBy}`].join('\n');
}

class TreasuryPG {
    static isValidId(id) { return typeof id === 'string' && UUID.test(id); }

    // ── Auditoría (sólo añadir) ─────────────────────────────────────────────────────────────────────────────────

    static async audit(action, performedBy, details = {}, db = pool) {
        await db.query('INSERT INTO treasury_audit_log (action, performed_by, details) VALUES ($1,$2,$3::jsonb)', [action, String(performedBy).slice(0, 255), JSON.stringify(details)]);
    }

    static async auditPage({ page = 1, limit = 50 } = {}) {
        const [l, t] = await Promise.all([
            pool.query('SELECT * FROM treasury_audit_log ORDER BY created_at DESC, id DESC LIMIT $1 OFFSET $2', [limit, (page - 1) * limit]),
            pool.query('SELECT COUNT(*)::int AS n FROM treasury_audit_log'),
        ]);
        return { logs: l.rows.map((r) => ({ action: r.action, performedBy: r.performed_by, timestamp: r.created_at, details: r.details })), total: t.rows[0].n };
    }

    // ── Configuración ───────────────────────────────────────────────────────────────────────────────────────────

    static async getConfig(db = pool) {
        await db.query('INSERT INTO treasury_config (id) VALUES (1) ON CONFLICT DO NOTHING');
        const [c, s] = await Promise.all([
            db.query('SELECT * FROM treasury_config WHERE id = 1'),
            db.query('SELECT * FROM treasury_signers ORDER BY added_at, id'),
        ]);
        const r = c.rows[0];
        return {
            treasuryWalletAddress: r.treasury_wallet_address, bankAccountEncrypted: r.bank_account_encrypted, paymentProcessors: r.payment_processors,
            limits: { dailyEthLimit: Number(r.daily_eth_limit), monthlyEthLimit: Number(r.monthly_eth_limit), requireMultiSig: r.require_multisig, minSignatures: r.min_signatures },
            authorizedSigners: s.rows.map((x) => ({ address: x.address, name: x.name, email: x.email, role: x.role, active: x.active, addedAt: x.added_at })),
            updatedBy: r.updated_by, updatedAt: r.updated_at, createdAt: r.created_at,
        };
    }

    /** Lo que ve el panel: la cuenta bancaria enmascarada y nunca el blob cifrado. */
    static async publicConfig() {
        const c = await TreasuryPG.getConfig();
        let banco = null;
        if (c.bankAccountEncrypted && vault.disponible()) {
            try { banco = bancoPublico(vault.descifrar(c.bankAccountEncrypted)); } catch (_) { banco = null; }
        }
        const { bankAccountEncrypted, ...resto } = c;
        return { ...resto, bankAccount: banco, bankAccountConfigured: !!bankAccountEncrypted };
    }

    /**
     * Actualiza la configuración en una transacción y la audita (sólo los NOMBRES de los campos cambiados, nunca los datos bancarios).
     * Se ignoran las claves desconocidas y los números de cuenta enmascarados. La multifirma exige al menos 2 firmas distintas.
     */
    static async updateConfig(patch, adminId) {
        const p = patch || {};
        const cambios = [];
        const client = await pool.getClient();
        try {
            await client.query('BEGIN');
            await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', ['treasury:config']);
            const actual = await TreasuryPG.getConfig(client);

            const sets = ['updated_by = $1', 'updated_at = NOW()']; const params = [String(adminId).slice(0, 255)];
            const poner = (col, val, nombre) => { params.push(val); sets.push(`${col} = $${params.length}`); cambios.push(nombre); };

            if (p.treasuryWalletAddress !== undefined && p.treasuryWalletAddress !== actual.treasuryWalletAddress) {
                if (!ADDR.test(String(p.treasuryWalletAddress))) throw err('BAD_ADDRESS', 'Dirección de la tesorería inválida');
                poner('treasury_wallet_address', p.treasuryWalletAddress, 'treasuryWalletAddress');
            }
            if (p.bankAccount && typeof p.bankAccount === 'object') {
                const previo = actual.bankAccountEncrypted ? vault.descifrar(actual.bankAccountEncrypted) : {};
                const entrante = Object.fromEntries(Object.entries(limpiarBanco(p.bankAccount)).filter(([, v]) => !esEnmascarado(v)));
                const nuevo = { ...previo, ...entrante };
                if (JSON.stringify(nuevo) !== JSON.stringify(previo)) {
                    for (const k of ['accountName', 'accountNumber', 'bankName', 'country']) if (!nuevo[k]) throw err('BAD_BANK', `Falta el campo bancario ${k}`);
                    poner('bank_account_encrypted', vault.cifrar(nuevo), 'bankAccount');
                }
            }
            if (p.paymentProcessors && typeof p.paymentProcessors === 'object') {
                const pp = {
                    stripe: { enabled: !!(p.paymentProcessors.stripe && p.paymentProcessors.stripe.enabled), accountId: txt(p.paymentProcessors.stripe && p.paymentProcessors.stripe.accountId, 100), publishableKey: txt(p.paymentProcessors.stripe && p.paymentProcessors.stripe.publishableKey, 200) },
                    paypal: { enabled: !!(p.paymentProcessors.paypal && p.paymentProcessors.paypal.enabled), email: txt(p.paymentProcessors.paypal && p.paymentProcessors.paypal.email, 320), merchantId: txt(p.paymentProcessors.paypal && p.paymentProcessors.paypal.merchantId, 100) },
                };
                // Se compara contra el valor ACTUAL normalizado igual: el panel reenvía la configuración tal como la recibió y eso no es un cambio.
                const ap = actual.paymentProcessors || {};
                const actualNormalizado = {
                    stripe: { enabled: !!(ap.stripe && ap.stripe.enabled), accountId: txt(ap.stripe && ap.stripe.accountId, 100), publishableKey: txt(ap.stripe && ap.stripe.publishableKey, 200) },
                    paypal: { enabled: !!(ap.paypal && ap.paypal.enabled), email: txt(ap.paypal && ap.paypal.email, 320), merchantId: txt(ap.paypal && ap.paypal.merchantId, 100) },
                };
                if (JSON.stringify(pp) !== JSON.stringify(actualNormalizado)) { params.push(JSON.stringify(pp)); sets.push(`payment_processors = $${params.length}::jsonb`); cambios.push('paymentProcessors'); }
            }
            if (p.limits && typeof p.limits === 'object') {
                const l = { ...actual.limits, ...Object.fromEntries(['dailyEthLimit', 'monthlyEthLimit', 'requireMultiSig', 'minSignatures'].filter((k) => p.limits[k] !== undefined).map((k) => [k, p.limits[k]])) };
                const diario = Number(l.dailyEthLimit); const mensual = Number(l.monthlyEthLimit); const firmas = Math.round(Number(l.minSignatures)); const multi = !!l.requireMultiSig;
                if (!(diario > 0) || !(mensual > 0) || mensual < diario) throw err('BAD_LIMITS', 'Límites inválidos (positivos y el mensual no menor que el diario)');
                if (!(firmas >= 1) || firmas > 20 || (multi && firmas < 2)) throw err('BAD_LIMITS', 'Con multifirma exigida hacen falta al menos 2 firmas');
                if (diario !== actual.limits.dailyEthLimit) poner('daily_eth_limit', diario, 'limits.dailyEthLimit');
                if (mensual !== actual.limits.monthlyEthLimit) poner('monthly_eth_limit', mensual, 'limits.monthlyEthLimit');
                if (multi !== actual.limits.requireMultiSig) poner('require_multisig', multi, 'limits.requireMultiSig');
                if (firmas !== actual.limits.minSignatures) poner('min_signatures', firmas, 'limits.minSignatures');
            }
            if (Array.isArray(p.authorizedSigners)) {
                const nuevos = p.authorizedSigners.map((s) => ({ address: String(s.address || ''), name: txt(s.name, 255), email: txt(s.email, 320), role: s.role }));
                for (const s of nuevos) {
                    if (!ADDR.test(s.address)) throw err('BAD_SIGNER', `Dirección de firmante inválida: ${s.address}`);
                    if (!ROLES.includes(s.role)) throw err('BAD_SIGNER', `Rol de firmante inválido: ${s.role}`);
                }
                if (new Set(nuevos.map((s) => s.address.toLowerCase())).size !== nuevos.length) throw err('BAD_SIGNER', 'Firmantes repetidos');
                const antes = actual.authorizedSigners.filter((s) => s.active).map((s) => `${s.address.toLowerCase()}:${s.role}`).sort().join();
                const despues = nuevos.map((s) => `${s.address.toLowerCase()}:${s.role}`).sort().join();
                if (antes !== despues) {
                    // Los firmantes retirados se DESACTIVAN (sus firmas históricas siguen siendo válidas como prueba) y los nuevos se añaden.
                    await client.query('UPDATE treasury_signers SET active = FALSE');
                    for (const s of nuevos) {
                        await client.query(
                            `INSERT INTO treasury_signers (address, name, email, role, active) VALUES ($1,$2,$3,$4,TRUE)
                             ON CONFLICT (LOWER(address)) DO UPDATE SET name = EXCLUDED.name, email = EXCLUDED.email, role = EXCLUDED.role, active = TRUE`, [s.address, s.name, s.email, s.role]);
                    }
                    cambios.push('authorizedSigners');
                }
            }
            if (cambios.length) {
                await client.query(`UPDATE treasury_config SET ${sets.join(', ')} WHERE id = 1`, params);
                await TreasuryPG.audit('UPDATE_CONFIG', adminId, { changed: cambios, treasuryWalletAddress: cambios.includes('treasuryWalletAddress') ? p.treasuryWalletAddress : undefined }, client);
            }
            await client.query('COMMIT');
            return { changed: cambios };
        } catch (e) {
            await client.query('ROLLBACK').catch(() => {});
            throw e;
        } finally {
            client.release();
        }
    }

    // ── Retiradas ───────────────────────────────────────────────────────────────────────────────────────────────

    static hydrate(r, signatures = []) {
        if (!r) return null;
        return {
            _id: r.id, id: r.id, amount: Number(r.amount), currency: r.currency,
            destination: { type: r.destination_type, address: r.destination_address, bankAccount: r.destination_type === 'bank' ? { configured: true } : undefined },
            destinationBankEncrypted: r.destination_bank_encrypted, requestedBy: r.requested_by, reason: r.reason, status: r.status,
            signatures: signatures.map((s) => ({ signer: s.signer_address, signedAt: s.signed_at })), requiredSignatures: r.required_signatures,
            txHash: r.tx_hash, completedAt: r.completed_at, notes: r.notes, createdAt: r.created_at, updatedAt: r.updated_at,
            amountText: String(r.amount),
        };
    }

    /** Vista para la API: sin el blob cifrado del destino bancario. */
    static publicWithdrawal(w) {
        if (!w) return null;
        const { destinationBankEncrypted, amountText, ...resto } = w;
        // `signingMessage`: lo que debe firmar (EIP-191) cada firmante para aprobar esta retirada.
        return { ...resto, signingMessage: w.status === 'pending' ? mensajeFirma(w) : undefined };
    }

    static async findById(id, db = pool) {
        if (!TreasuryPG.isValidId(id)) return null;
        const w = await db.query('SELECT * FROM treasury_withdrawals WHERE id = $1', [id]);
        if (!w.rows[0]) return null;
        const s = await db.query('SELECT * FROM treasury_withdrawal_signatures WHERE withdrawal_id = $1 ORDER BY signed_at, id', [id]);
        return TreasuryPG.hydrate(w.rows[0], s.rows);
    }

    static async list({ status = null, page = 1, limit = 10 } = {}) {
        const params = []; let where = '';
        if (status) { params.push(status); where = 'WHERE status = $1'; }
        const [l, t] = await Promise.all([
            pool.query(`SELECT * FROM treasury_withdrawals ${where} ORDER BY created_at DESC, id LIMIT $${params.length + 1} OFFSET $${params.length + 2}`, [...params, limit, (page - 1) * limit]),
            pool.query(`SELECT COUNT(*)::int AS n FROM treasury_withdrawals ${where}`, params),
        ]);
        const ids = l.rows.map((r) => r.id);
        const sigs = ids.length ? (await pool.query('SELECT * FROM treasury_withdrawal_signatures WHERE withdrawal_id = ANY($1::uuid[]) ORDER BY signed_at', [ids])).rows : [];
        return { withdrawals: l.rows.map((r) => TreasuryPG.hydrate(r, sigs.filter((s) => s.withdrawal_id === r.id))), total: t.rows[0].n };
    }

    /**
     * Crea la solicitud. Los límites de ETH son ACUMULADOS (antes sólo se miraba cada petición por separado: bastaba pedir muchas veces
     * menos del tope diario): lo ya pedido y no rechazado en 24 h y 30 días, más esta solicitud, no puede pasar de los límites.
     */
    static async createWithdrawal({ amount, currency, destination, reason, requestedBy }) {
        const importe = Number(amount);
        if (!Number.isFinite(importe) || importe <= 0 || importe > MAX_IMPORTE) throw err('BAD_AMOUNT', 'Importe inválido');
        if (!CURRENCIES.includes(currency)) throw err('BAD_CURRENCY', 'Moneda inválida (ETH, BEZ o USD)');
        const motivo = txt(reason, 2000);
        if (!motivo) throw err('REASON_REQUIRED', 'El motivo es obligatorio');
        const d = destination && typeof destination === 'object' ? destination : {};
        let direccion = null; let bancoCifrado = null;
        if (d.type === 'wallet') {
            if (!ADDR.test(String(d.address))) throw err('BAD_ADDRESS', 'Dirección de destino inválida');
            if (currency === 'USD') throw err('BAD_DESTINATION', 'Una retirada en USD va a una cuenta bancaria');
            direccion = d.address;
        } else if (d.type === 'bank') {
            if (currency !== 'USD') throw err('BAD_DESTINATION', 'Una cuenta bancaria sólo recibe USD');
            const b = limpiarBanco(d.bankAccount);
            for (const k of ['accountName', 'accountNumber', 'bankName', 'country']) if (!b[k]) throw err('BAD_BANK', `Falta el campo bancario ${k}`);
            bancoCifrado = vault.cifrar(b);
        } else {
            throw err('BAD_DESTINATION', 'Destino inválido (wallet o bank)');
        }

        const client = await pool.getClient();
        try {
            await client.query('BEGIN');
            await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', ['treasury:limits']);
            const cfg = await TreasuryPG.getConfig(client);
            if (currency === 'ETH') {
                const { rows } = await client.query(
                    `SELECT COALESCE(SUM(amount) FILTER (WHERE created_at >= NOW() - INTERVAL '24 hours'), 0)::float AS dia,
                            COALESCE(SUM(amount) FILTER (WHERE created_at >= NOW() - INTERVAL '30 days'), 0)::float AS mes
                       FROM treasury_withdrawals WHERE currency = 'ETH' AND status IN ('pending', 'approved', 'completed')`);
                if (rows[0].dia + importe > cfg.limits.dailyEthLimit) throw err('DAILY_LIMIT', `Supera el límite diario de ${cfg.limits.dailyEthLimit} ETH (ya solicitado en 24 h: ${rows[0].dia})`);
                if (rows[0].mes + importe > cfg.limits.monthlyEthLimit) throw err('MONTHLY_LIMIT', `Supera el límite mensual de ${cfg.limits.monthlyEthLimit} ETH (ya solicitado en 30 días: ${rows[0].mes})`);
            }
            const firmas = cfg.limits.requireMultiSig ? Math.max(2, cfg.limits.minSignatures) : Math.max(1, cfg.limits.minSignatures);
            const { rows } = await client.query(
                `INSERT INTO treasury_withdrawals (amount, currency, destination_type, destination_address, destination_bank_encrypted, requested_by, reason, required_signatures)
                 VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`, [importe, currency, d.type, direccion, bancoCifrado, String(requestedBy).slice(0, 255), motivo, firmas]);
            await TreasuryPG.audit('CREATE_WITHDRAWAL_REQUEST', requestedBy, { withdrawalId: rows[0].id, amount: importe, currency, destinationType: d.type }, client);
            await client.query('COMMIT');
            return TreasuryPG.hydrate(rows[0]);
        } catch (e) {
            await client.query('ROLLBACK').catch(() => {});
            throw e;
        } finally {
            client.release();
        }
    }

    /**
     * Registra una firma EIP-191 de un firmante autorizado. El servidor RECUPERA la dirección de la firma (la identidad no se declara) y
     * comprueba: firmante activo, no es quien pidió la retirada, no ha firmado ya. Al llegar al nº exigido de firmas distintas la retirada
     * pasa a `approved`, todo bajo bloqueo de la fila para que dos firmas simultáneas no se pisen.
     */
    static async sign(id, { signature }, adminId) {
        if (!TreasuryPG.isValidId(id)) throw err('NOT_FOUND', 'Retirada no encontrada');
        const client = await pool.getClient();
        try {
            await client.query('BEGIN');
            const w = await client.query('SELECT * FROM treasury_withdrawals WHERE id = $1 FOR UPDATE', [id]);
            if (!w.rows[0]) throw err('NOT_FOUND', 'Retirada no encontrada');
            if (w.rows[0].status !== 'pending') throw err('NOT_PENDING', 'La retirada no está pendiente');
            const retirada = TreasuryPG.hydrate(w.rows[0]);

            let firmante;
            try { firmante = ethers.verifyMessage(mensajeFirma(retirada), String(signature)); } catch (_) { throw err('BAD_SIGNATURE', 'Firma inválida'); }
            const autorizado = await client.query('SELECT address, role FROM treasury_signers WHERE LOWER(address) = LOWER($1) AND active', [firmante]);
            if (!autorizado.rows[0]) throw err('NOT_AUTHORIZED_SIGNER', 'La firma no corresponde a un firmante autorizado');
            if (String(retirada.requestedBy).toLowerCase() === firmante.toLowerCase()) throw err('SELF_SIGN', 'Quien solicita la retirada no puede firmarla');

            try {
                await client.query('INSERT INTO treasury_withdrawal_signatures (withdrawal_id, signer_address, signature) VALUES ($1,$2,$3)', [id, firmante, String(signature)]);
            } catch (e) {
                if (e.code === '23505') throw err('ALREADY_SIGNED', 'Este firmante ya firmó');
                throw e;
            }
            const n = (await client.query('SELECT COUNT(*)::int AS n FROM treasury_withdrawal_signatures WHERE withdrawal_id = $1', [id])).rows[0].n;
            const aprobada = n >= retirada.requiredSignatures;
            if (aprobada) await client.query(`UPDATE treasury_withdrawals SET status = 'approved', updated_at = NOW() WHERE id = $1`, [id]);
            await TreasuryPG.audit('SIGN_WITHDRAWAL', adminId, { withdrawalId: id, signer: firmante, signatures: n, required: retirada.requiredSignatures, approved: aprobada }, client);
            await client.query('COMMIT');
            return { signer: firmante, signatures: n, approved: aprobada };
        } catch (e) {
            await client.query('ROLLBACK').catch(() => {});
            throw e;
        } finally {
            client.release();
        }
    }

    static async reject(id, adminId, reason) {
        if (!TreasuryPG.isValidId(id)) throw err('NOT_FOUND', 'Retirada no encontrada');
        const { rows } = await pool.query(
            `UPDATE treasury_withdrawals SET status = 'rejected', notes = COALESCE($2, notes), updated_at = NOW() WHERE id = $1 AND status IN ('pending', 'approved') RETURNING id`, [id, txt(reason, 2000)]);
        if (!rows[0]) {
            const existe = await pool.query('SELECT 1 FROM treasury_withdrawals WHERE id = $1', [id]);
            throw existe.rowCount ? err('NOT_REJECTABLE', 'Sólo se rechazan retiradas pendientes o aprobadas') : err('NOT_FOUND', 'Retirada no encontrada');
        }
        await TreasuryPG.audit('REJECT_WITHDRAWAL', adminId, { withdrawalId: id, reason: txt(reason, 500) });
        return TreasuryPG.findById(id);
    }

    /**
     * Cierra una retirada APROBADA con su hash (ya verificado por quien llama). Atómico: sólo pasa una vez de `approved` a `completed`, y un
     * mismo hash no puede cerrar dos retiradas (índice único).
     */
    static async complete(id, { txHash, notes }, adminId) {
        if (!TreasuryPG.isValidId(id)) throw err('NOT_FOUND', 'Retirada no encontrada');
        try {
            const { rows } = await pool.query(
                `UPDATE treasury_withdrawals SET status = 'completed', tx_hash = $2, completed_at = NOW(), notes = COALESCE($3, notes), updated_at = NOW()
                  WHERE id = $1 AND status = 'approved' RETURNING id`, [id, String(txHash).trim().slice(0, 255), txt(notes, 2000)]);
            if (!rows[0]) {
                const existe = await pool.query('SELECT 1 FROM treasury_withdrawals WHERE id = $1', [id]);
                throw existe.rowCount ? err('NOT_APPROVED', 'La retirada no está aprobada') : err('NOT_FOUND', 'Retirada no encontrada');
            }
        } catch (e) {
            if (e.code === '23505') throw err('TX_ALREADY_USED', 'Ese hash ya cerró otra retirada');
            throw e;
        }
        await TreasuryPG.audit('EXECUTE_WITHDRAWAL', adminId, { withdrawalId: id, txHash: String(txHash).slice(0, 255) });
        return TreasuryPG.findById(id);
    }

    /** Estadísticas reales de la base (antes eran cifras fijas inventadas). El saldo en cadena lo añade la ruta si hay RPC. */
    static async stats() {
        const { rows } = await pool.query(
            `SELECT currency, COALESCE(SUM(amount) FILTER (WHERE status = 'completed'), 0)::float AS retirado,
                    COALESCE(SUM(amount) FILTER (WHERE status IN ('pending', 'approved')), 0)::float AS comprometido,
                    COUNT(*) FILTER (WHERE status = 'pending')::int AS pendientes
               FROM treasury_withdrawals GROUP BY currency`);
        return Object.fromEntries(rows.map((r) => [r.currency, { withdrawn: r.retirado, committed: r.comprometido, pending: r.pendientes }]));
    }
}

TreasuryPG.mensajeFirma = mensajeFirma;
module.exports = TreasuryPG;
