'use strict';

/**
 * gasTank/ledger — saldo prepago por organización.
 *
 *   ensureAccount(orgId)                  crea la cuenta si no existe
 *   getBalance(orgId)                     saldo disponible + reservado en vuelo
 *   credit(orgId, credits, {...})         recarga/bono/ajuste; idempotente por externalRef
 *   reserve(orgId, maxCredits, {opHash})  retira el máximo de una operación; null si no hay saldo
 *   settle(opHash, actualCredits, {...})  cobra el coste real y devuelve el resto
 *   getReservation(opHash)                reserva con su estado y metadatos
 *   release(opHash)                       devuelve una reserva entera (operación no enviada/caducada)
 *   releaseExpired()                      libera las reservas vencidas SIN firma emitida
 *   releaseSignedBefore(chainTs)          libera patrocinios firmados que ya no pueden incluirse (lo llama el conciliador)
 *   activity(orgId, {limit, before})      libro de movimientos
 *
 * Todo ocurre dentro de una transacción con el saldo bloqueado por UPDATE: dos
 * reservas simultáneas nunca dejan el saldo en negativo (además lo impide un CHECK).
 */

const db = require('../../db/pool');

async function tx(fn) {
    const client = await db.getClient();
    try {
        await client.query('BEGIN');
        const out = await fn(client);
        await client.query('COMMIT');
        return out;
    } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        throw err;
    } finally {
        client.release();
    }
}

async function ensureAccount(orgId) {
    await db.query(
        `INSERT INTO gas_tank_accounts (organization_id) VALUES ($1) ON CONFLICT (organization_id) DO NOTHING`,
        [orgId]
    );
}

async function getBalance(orgId) {
    await ensureAccount(orgId);
    const { rows } = await db.query(
        `SELECT a.status, a.balance_credits::bigint AS balance, a.auto_recharge_enabled, a.threshold_credits::bigint AS threshold,
                a.recharge_credits::bigint AS recharge, a.monthly_cap_credits::bigint AS monthly_cap, a.last_auto_error,
                COALESCE((SELECT SUM(max_cost_credits) FROM gas_tank_reservations
                           WHERE organization_id = a.organization_id AND status = 'reserved'), 0)::bigint AS reserved
           FROM gas_tank_accounts a WHERE a.organization_id = $1`,
        [orgId]
    );
    const r = rows[0];
    return {
        status: r.status,
        balanceCredits: Number(r.balance),
        reservedCredits: Number(r.reserved),
        autoRecharge: { enabled: r.auto_recharge_enabled, thresholdCredits: Number(r.threshold), rechargeCredits: Number(r.recharge) },
        monthlyCapCredits: r.monthly_cap == null ? null : Number(r.monthly_cap),
        lastAutoError: r.last_auto_error || null,
    };
}

/** Suma créditos al saldo. Devuelve { applied, balance }; applied=false si externalRef ya estaba. */
async function credit(orgId, credits, { kind = 'recharge', externalRef = null, appId = null, userRef = null, amountEurCents = null } = {}) {
    if (amountEurCents !== null && !(Number.isInteger(amountEurCents) && amountEurCents > 0)) throw new Error('amountEurCents debe ser un entero positivo');
    if (!Number.isInteger(credits) || credits <= 0) throw new Error('credits debe ser un entero positivo');
    if (!['recharge', 'bonus', 'adjustment', 'refund'].includes(kind)) throw new Error(`kind no válido: ${kind}`);
    await ensureAccount(orgId);
    return tx(async (c) => {
        if (externalRef) {
            const dup = await c.query('SELECT 1 FROM gas_tank_ledger WHERE external_ref = $1', [externalRef]);
            if (dup.rows.length) {
                const b = await c.query('SELECT balance_credits FROM gas_tank_accounts WHERE organization_id = $1', [orgId]);
                return { applied: false, balance: Number(b.rows[0].balance_credits) };
            }
        }
        const upd = await c.query(
            `UPDATE gas_tank_accounts SET balance_credits = balance_credits + $2, updated_at = NOW()
              WHERE organization_id = $1 RETURNING balance_credits`,
            [orgId, credits]
        );
        const balance = Number(upd.rows[0].balance_credits);
        await c.query(
            `INSERT INTO gas_tank_ledger (organization_id, kind, credits, balance_after, external_ref, app_id, user_ref, amount_eur_cents)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
            [orgId, kind, credits, balance, externalRef, appId, userRef, amountEurCents]
        );
        return { applied: true, balance };
    });
}

class LedgerLimit extends Error {
    constructor(code, message) { super(message); this.code = code; this.status = 403; }
}

const HOY_UTC = `date_trunc('day', NOW() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC'`;

/** Comprueba los topes diarios antes de retirar `extra` créditos. Debe llamarse con el candado de topes tomado. */
async function exigirTopes(c, orgId, extra, caps) {
    if (caps.orgDaily != null) {
        const { rows } = await c.query(
            `SELECT COALESCE((SELECT -SUM(credits) FROM gas_tank_ledger
                               WHERE organization_id = $1 AND kind = 'charge' AND created_at >= ${HOY_UTC}), 0)::bigint
                  + COALESCE((SELECT SUM(max_cost_credits) FROM gas_tank_reservations
                               WHERE organization_id = $1 AND status = 'reserved'), 0)::bigint AS n`, [orgId]);
        if (Number(rows[0].n) + extra > caps.orgDaily) throw new LedgerLimit('DAILY_CAP', 'Se superaría el tope diario de la organización');
    }
    if (caps.globalDaily != null) {
        const { rows } = await c.query(
            `SELECT COALESCE((SELECT -SUM(credits) FROM gas_tank_ledger
                               WHERE kind = 'charge' AND op_type LIKE 'sponsoredUserOp%' AND created_at >= ${HOY_UTC}), 0)::bigint
                  + COALESCE((SELECT SUM(max_cost_credits) FROM gas_tank_reservations
                               WHERE status = 'reserved' AND meta->>'signed' = 'true'), 0)::bigint AS n`);
        if (Number(rows[0].n) + extra > caps.globalDaily) throw new LedgerLimit('GLOBAL_DAILY_CAP', 'El patrocinio ha alcanzado su tope diario global');
    }
}

/**
 * Reserva el coste máximo de una operación. Devuelve null si la cuenta no puede cubrirla.
 *
 * `replace` (patrocinio): si ya hay una reserva abierta para el opHash no se libera —la firma anterior
 * sigue siendo válida en cadena—, sino que se amplía al mayor de los dos máximos. Con otra comisión
 * devuelve { conflict: 'FEE_CHANGED' }. `caps` aplica topes diarios dentro de la misma transacción.
 */
async function reserve(orgId, maxCredits, { opHash, appId = null, sender = null, ttlSeconds = 600, meta = {}, replace = false, caps = null } = {}) {
    if (!opHash) throw new Error('opHash obligatorio');
    if (!Number.isInteger(maxCredits) || maxCredits <= 0) throw new Error('maxCredits debe ser un entero positivo');
    await ensureAccount(orgId);
    return tx(async (c) => {
        // Un solo candado para todos los patrocinios: contar lo gastado y reservar es atómico.
        if (caps) await c.query(`SELECT pg_advisory_xact_lock(hashtext('gas-tank-sponsor-caps'))`);
        const prev = await c.query('SELECT organization_id, max_cost_credits, status, meta FROM gas_tank_reservations WHERE op_hash = $1 FOR UPDATE', [opHash]);
        const reactivate = prev.rows.length > 0 && prev.rows[0].status === 'released';
        if (prev.rows.length) {
            const p = prev.rows[0];
            if (p.organization_id !== orgId) throw new Error('opHash ya usado por otra organización');
            // Una reserva LIBERADA no cuenta como existente: el saldo ya se devolvió, así que hay que volver a retirarlo.
            if (!reactivate && !(replace && p.status === 'reserved')) return { opHash, maxCredits: Number(p.max_cost_credits), status: p.status, reused: true };
            if (!reactivate) {
                const antes = p.meta || {};
                if (String(antes.feeBez || '0') !== String(meta.feeBez || '0')) return { opHash, status: p.status, reused: true, conflict: 'FEE_CHANGED' };
                const anterior = Number(p.max_cost_credits);
                const nuevo = Math.max(anterior, maxCredits);
                const extra = nuevo - anterior;
                if (extra > 0) {
                    if (caps) await exigirTopes(c, orgId, extra, caps);
                    const upd = await c.query(
                        `UPDATE gas_tank_accounts SET balance_credits = balance_credits - $2, updated_at = NOW()
                          WHERE organization_id = $1 AND status = 'active' AND balance_credits >= $2 RETURNING balance_credits`,
                        [orgId, extra]);
                    if (!upd.rows.length) return null;
                }
                const unida = { ...meta, polEur: Math.max(Number(antes.polEur) || 0, Number(meta.polEur) || 0) || meta.polEur };
                await c.query(
                    `UPDATE gas_tank_reservations SET max_cost_credits = $2, app_id = $3, sender = $4,
                            valid_until = GREATEST(valid_until, NOW() + ($5 || ' seconds')::interval), meta = $6::jsonb, updated_at = NOW()
                      WHERE op_hash = $1`,
                    [opHash, nuevo, appId, sender, String(ttlSeconds), JSON.stringify(unida)]);
                return { opHash, maxCredits: nuevo, status: 'reserved', reused: true, replaced: true };
            }
        }
        if (caps) await exigirTopes(c, orgId, maxCredits, caps);
        const upd = await c.query(
            `UPDATE gas_tank_accounts SET balance_credits = balance_credits - $2, updated_at = NOW()
              WHERE organization_id = $1 AND status = 'active' AND balance_credits >= $2
              RETURNING balance_credits`,
            [orgId, maxCredits]
        );
        if (!upd.rows.length) return null;
        if (reactivate) {
            await c.query(
                `UPDATE gas_tank_reservations SET status = 'reserved', max_cost_credits = $2, app_id = $3, sender = $4,
                        valid_until = NOW() + ($5 || ' seconds')::interval, meta = $6::jsonb, updated_at = NOW()
                  WHERE op_hash = $1`,
                [opHash, maxCredits, appId, sender, String(ttlSeconds), JSON.stringify(meta)]
            );
            return { opHash, maxCredits, status: 'reserved', reused: false };
        }
        await c.query(
            `INSERT INTO gas_tank_reservations (op_hash, organization_id, app_id, sender, max_cost_credits, valid_until, meta)
             VALUES ($1, $2, $3, $4, $5, NOW() + ($6 || ' seconds')::interval, $7::jsonb)`,
            [opHash, orgId, appId, sender, maxCredits, String(ttlSeconds), JSON.stringify(meta)]
        );
        return { opHash, maxCredits, status: 'reserved', reused: false };
    });
}

/** Cobra el coste real (tope: lo reservado) y devuelve la diferencia. Idempotente. */
async function settle(opHash, actualCredits, { txHash = null, chainId = null, userRef = null, opType = null, gasUsed = null, gasCostWei = null, polEur = null, feeCredits = null } = {}) {
    if (!Number.isInteger(actualCredits) || actualCredits <= 0) throw new Error('actualCredits debe ser un entero positivo');
    return tx(async (c) => {
        const r = await c.query('SELECT * FROM gas_tank_reservations WHERE op_hash = $1 FOR UPDATE', [opHash]);
        if (!r.rows.length) throw new Error('Reserva inexistente');
        const res = r.rows[0];
        if (res.status === 'settled') return { alreadySettled: true };
        if (res.status === 'released') throw new Error('La reserva ya fue liberada');
        const max = Number(res.max_cost_credits);
        const charge = Math.min(actualCredits, max);
        const back = max - charge;
        const upd = await c.query(
            `UPDATE gas_tank_accounts SET balance_credits = balance_credits + $2, updated_at = NOW()
              WHERE organization_id = $1 RETURNING balance_credits`,
            [res.organization_id, back]
        );
        await c.query(
            `INSERT INTO gas_tank_ledger (organization_id, kind, credits, balance_after, op_hash, tx_hash, chain_id, app_id, user_ref, op_type, gas_used,
                                         gas_cost_wei, pol_eur, fee_credits)
             VALUES ($1, 'charge', $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)`,
            [res.organization_id, -charge, Number(upd.rows[0].balance_credits), opHash, txHash, chainId, res.app_id, userRef, opType, gasUsed,
                gasCostWei === null ? null : String(gasCostWei), polEur, feeCredits]
        );
        await c.query(`UPDATE gas_tank_reservations SET status = 'settled', updated_at = NOW() WHERE op_hash = $1`, [opHash]);
        return { charged: charge, refunded: back, capped: actualCredits > max };
    });
}

async function getReservation(opHash) {
    const { rows } = await db.query(
        `SELECT op_hash, organization_id, app_id, sender, max_cost_credits::bigint AS max_cost_credits, status, valid_until, meta
           FROM gas_tank_reservations WHERE op_hash = $1`, [opHash]);
    return rows[0] ? { ...rows[0], max_cost_credits: Number(rows[0].max_cost_credits) } : null;
}

async function release(opHash) {
    return tx(async (c) => {
        const r = await c.query('SELECT * FROM gas_tank_reservations WHERE op_hash = $1 FOR UPDATE', [opHash]);
        if (!r.rows.length || r.rows[0].status !== 'reserved') return { released: false };
        const res = r.rows[0];
        await c.query(
            `UPDATE gas_tank_accounts SET balance_credits = balance_credits + $2, updated_at = NOW() WHERE organization_id = $1`,
            [res.organization_id, Number(res.max_cost_credits)]
        );
        await c.query(`UPDATE gas_tank_reservations SET status = 'released', updated_at = NOW() WHERE op_hash = $1`, [opHash]);
        return { released: true, credits: Number(res.max_cost_credits) };
    });
}

async function releaseExpired() {
    // Un patrocinio firmado no caduca por el reloj del servidor: si el conciliador va atrasado, la
    // operación puede estar ya en cadena sin liquidar. De esos se ocupa releaseSignedBefore.
    const { rows } = await db.query(
        `SELECT op_hash FROM gas_tank_reservations
          WHERE status = 'reserved' AND valid_until < NOW() AND COALESCE(meta->>'signed', 'false') <> 'true' LIMIT 200`);
    let n = 0;
    for (const r of rows) if ((await release(r.op_hash)).released) n += 1;
    return n;
}

/**
 * Libera patrocinios firmados cuya validez terminó antes de `chainTs` (segundos): la marca de un bloque
 * hasta el que ya se han liquidado todos los eventos. Después de ese bloque la firma no sirve.
 */
async function releaseSignedBefore(chainTs) {
    if (!(Number(chainTs) > 0)) throw new Error('chainTs obligatorio');
    const { rows } = await db.query(
        `SELECT op_hash FROM gas_tank_reservations
          WHERE status = 'reserved' AND meta->>'signed' = 'true' AND valid_until < to_timestamp($1) LIMIT 500`, [Number(chainTs)]);
    let n = 0;
    for (const r of rows) if ((await release(r.op_hash)).released) n += 1;
    return n;
}

async function activity(orgId, { limit = 50, before = null } = {}) {
    const lim = Math.min(Math.max(parseInt(limit, 10) || 50, 1), 200);
    const { rows } = await db.query(
        `SELECT id, kind, credits::bigint AS credits, balance_after::bigint AS balance_after, op_hash, tx_hash, chain_id,
                app_id, op_type, gas_used, external_ref, created_at
           FROM gas_tank_ledger
          WHERE organization_id = $1 AND ($2::timestamptz IS NULL OR created_at < $2)
          ORDER BY created_at DESC LIMIT $3`,
        [orgId, before, lim]
    );
    return rows.map((r) => ({ ...r, credits: Number(r.credits), balance_after: Number(r.balance_after) }));
}

module.exports = { ensureAccount, getBalance, credit, reserve, settle, release, releaseExpired, releaseSignedBefore, activity, getReservation, LedgerLimit };
