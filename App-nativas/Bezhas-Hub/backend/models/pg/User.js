const pool = require('../../db/pool');

// Nombres que el código heredado (Mongoose) usa para columnas que en Postgres se llaman distinto.
const ALIAS_COLUMNAS = {
    walletAddress: 'wallet_address',
    accountType: 'account_type',
    isEmailVerified: 'is_email_verified',
    isVIP: 'is_vip',
    vipTier: 'vip_tier',
    encryptedPrivateKey: 'encrypted_private_key',
    smartAccountAddress: 'smart_account_address'
};
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const igual = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
const aSnake = (k) => k.replace(/[A-Z]/g, (l) => `_${l.toLowerCase()}`);

/** Copia sin funciones (lo que devuelve `.lean()` en Mongoose). */
const plano = (u) => (u ? Object.fromEntries(Object.entries(u).filter(([, v]) => typeof v !== 'function')) : u);

/**
 * `.select()` de Mongoose sobre un usuario ya cargado:
 *   '-password -x'  → quita esos campos          'email walletAddress' → deja sólo esos (más _id/id)
 *   '+twoFactorSecret' → no hace nada (aquí todas las columnas se cargan siempre)
 */
function aplicarSelect(user, spec) {
    if (!user) return user;
    const fichas = String(spec || '').split(/\s+/).filter(Boolean);
    const incluir = fichas.filter((f) => !/^[+-]/.test(f));
    const quitar = fichas.filter((f) => f.startsWith('-')).map((f) => f.slice(1));
    if (incluir.length) {
        const permitidos = new Set(['id', '_id', ...incluir, ...incluir.map(aSnake)]);
        return Object.fromEntries(Object.entries(plano(user)).filter(([k]) => permitidos.has(k)));
    }
    for (const campo of quitar) { delete user[campo]; delete user[aSnake(campo)]; }
    return user;
}

const COLUMNAS_PERFIL = `id, wallet_address, username, first_name, last_name, bio, email, profile_image, cover_image, interests,
                    roles, subscription, is_email_verified, created_at, updated_at`;

class UserPG {
    static hydrate(row) {
        if (!row) return null;
        const original = { ...row };
        const user = {
            ...row,
            _id: row.id,
            walletAddress: row.wallet_address,
            encryptedPrivateKey: row.encrypted_private_key,
            smartAccountAddress: row.smart_account_address,
            accountType: row.account_type,
            isEmailVerified: row.is_email_verified,
            is2FAEnabled: row.is_2fa_enabled || row.two_factor_enabled || false,
            select() {
                return this;
            },
            /**
             * Guarda SÓLO lo que cambió y que es una columna real. Antes volcaba todos los campos del objeto (incluidos alias como `is2FAEnabled`,
             * que se convertía en la columna inexistente `is2_f_a_enabled`), así que cualquier `user.save()` fallaba con un error SQL: por ejemplo el
             * alta automática de administradores de `ensureSuperAdminRole` rompía el inicio de sesión de esas cuentas. Los campos de Mongoose que no
             * existen en Postgres (`isVerified`, `isBanned`…) se ignoran en vez de romper.
             */
            async save() {
                const updates = {};
                for (const [key, value] of Object.entries(this)) {
                    if (typeof value === 'function') continue;
                    if (['_id', 'id'].includes(key)) continue;
                    const columna = Object.prototype.hasOwnProperty.call(original, key) ? key : ALIAS_COLUMNAS[key];
                    if (!columna || !Object.prototype.hasOwnProperty.call(original, columna)) continue;
                    if (igual(value, original[columna])) continue;
                    updates[columna] = value;
                }
                const guardado = await UserPG.update(this.id || this._id, updates);
                if (guardado) Object.assign(original, updates);
                return guardado;
            }
        };
        return user;
    }

    static async create(data) {
        const query = `
            INSERT INTO users (
                username, email, password, wallet_address, account_type, 
                roles, is_email_verified, affiliate_referral_code,
                encrypted_private_key, smart_account_address
            ) VALUES (
                $1, $2, $3, $4, $5, 
                $6::jsonb, $7, $8, $9, $10
            ) RETURNING *;
        `;
        const values = [
            data.username,
            data.email,
            data.password,
            data.walletAddress || data.wallet_address,
            data.accountType || data.account_type || 'individual',
            JSON.stringify(data.roles || ['USER']),
            data.isEmailVerified || data.is_email_verified || false,
            data.affiliate?.referralCode || data.affiliate_referral_code,
            data.encryptedPrivateKey || data.encrypted_private_key,
            data.smartAccountAddress || data.smart_account_address
        ];
        
        try {
            const result = await pool.query(query, values);
            return this.hydrate(result.rows[0]);
        } catch (error) {
            throw error;
        }
    }

    /**
     * Devuelve una consulta «perezosa» (se ejecuta al hacer `await`/`.then`, como un Query de Mongoose) con los métodos encadenables que el código
     * heredado usa sobre `findById`: `.select()`, `.lean()` y `.populate()` (que aquí no hace nada). Sin ellos, `await User.findById(id).select('-password')`
     * —el middleware de autenticación, entre otros— lanzaba «select is not a function» y TODA petición autenticada devolvía 500.
     */
    static findById(id) {
        const cargar = async () => {
            if (!UUID.test(String(id))) return null; // un id que no es UUID (p. ej. de Mongo) es «no existe», no un error de Postgres
            const result = await pool.query('SELECT * FROM users WHERE id = $1', [id]);
            return UserPG.hydrate(result.rows[0]);
        };
        const consulta = {
            _pasos: [],
            select(spec) { this._pasos.push((u) => aplicarSelect(u, spec)); return this; },
            lean() { this._pasos.push(plano); return this; },
            populate() { return this; },
            then(resolver, rechazar) { return cargar().then((u) => this._pasos.reduce((acc, f) => f(acc), u)).then(resolver, rechazar); },
            catch(rechazar) { return this.then(undefined, rechazar); }
        };
        return consulta;
    }

    /** Perfil de una wallet (sin contraseña ni claves). `null` si no existe. La búsqueda no distingue mayúsculas. */
    static async findProfileByWallet(walletAddress) {
        const { rows } = await pool.query(`SELECT ${COLUMNAS_PERFIL} FROM users WHERE lower(wallet_address) = lower($1)`, [String(walletAddress)]);
        return rows[0] || null;
    }

    static async findProfileById(id) {
        if (!UUID.test(String(id))) return null;
        const { rows } = await pool.query(`SELECT ${COLUMNAS_PERFIL} FROM users WHERE id = $1::uuid`, [id]);
        return rows[0] || null;
    }

    /**
     * Actualiza el perfil con una lista cerrada de campos. Cambiar el email lo deja sin verificar. Una colisión de username o email (UNIQUE)
     * lanza un error con `code: 'CONFLICT'` y el campo en `field`.
     */
    static async updateProfile(id, fields = {}) {
        if (!UUID.test(String(id))) return null;
        const mapa = { username: 'username', firstName: 'first_name', lastName: 'last_name', bio: 'bio', email: 'email', avatarUrl: 'profile_image', coverUrl: 'cover_image' };
        const sets = [];
        const params = [];
        for (const [campo, columna] of Object.entries(mapa)) {
            if (fields[campo] === undefined) continue;
            params.push(fields[campo] === '' ? null : fields[campo]);
            sets.push(`${columna} = $${params.length}::text`);
            // En un UPDATE la parte derecha ve la fila ANTERIOR: comparar `email` con el valor nuevo detecta el cambio.
            if (campo === 'email') sets.push(`is_email_verified = CASE WHEN email IS DISTINCT FROM $${params.length}::text THEN false ELSE is_email_verified END`);
        }
        if (fields.interests !== undefined) {
            params.push(JSON.stringify(fields.interests));
            sets.push(`interests = $${params.length}::jsonb`);
        }
        if (!sets.length) return UserPG.findProfileById(id);
        params.push(id);
        try {
            const { rows } = await pool.query(`UPDATE users SET ${sets.join(', ')}, updated_at = CURRENT_TIMESTAMP WHERE id = $${params.length}::uuid RETURNING id`, params);
            return rows[0] ? UserPG.findProfileById(id) : null;
        } catch (err) {
            if (err.code === '23505') {
                const field = /email/.test(`${err.constraint || ''} ${err.detail || ''}`) ? 'email' : 'username';
                throw Object.assign(new Error(`${field} ya está en uso`), { code: 'CONFLICT', field });
            }
            throw err;
        }
    }

    static async findByWallet(walletAddress) {
        const result = await pool.query('SELECT * FROM users WHERE wallet_address = $1', [walletAddress]);
        return this.hydrate(result.rows[0]);
    }

    static async findByEmail(email) {
        const result = await pool.query('SELECT * FROM users WHERE email = $1', [email]);
        return this.hydrate(result.rows[0]);
    }

    /**
     * Código de referido del usuario; lo genera la primera vez. Atómico: `WHERE affiliate_referral_code IS NULL` evita pisar
     * el código si dos peticiones lo piden a la vez, y una colisión del UNIQUE se reintenta con otro código.
     */
    static async ensureReferralCode(id, generate) {
        for (let intento = 0; intento < 5; intento += 1) {
            const actual = await pool.query('SELECT affiliate_referral_code AS code FROM users WHERE id = $1', [id]);
            if (!actual.rows[0]) return null;
            if (actual.rows[0].code) return actual.rows[0].code;
            try {
                const up = await pool.query('UPDATE users SET affiliate_referral_code = $2 WHERE id = $1 AND affiliate_referral_code IS NULL RETURNING affiliate_referral_code AS code', [id, generate()]);
                if (up.rows[0]) return up.rows[0].code;
            } catch (err) {
                if (err.code !== '23505') throw err;
            }
        }
        throw new Error('No se pudo generar un código de referido único');
    }

    /** Usuario cuyo email o teléfono (ya hasheados por el cliente) coinciden. Lo usa la sincronización de contactos. */
    static async findByContactHashes({ emailHash, phoneHash }) {
        if (!emailHash && !phoneHash) return null;
        const { rows } = await pool.query(
            `SELECT id FROM users
              WHERE (email_hash IS NOT NULL AND email_hash = $1) OR (phone_hash IS NOT NULL AND phone_hash = $2)
              LIMIT 1`, [emailHash || null, phoneHash || null]);
        return rows[0] || null;
    }

    static async findOne(filter = {}) {
        if (filter.email) return this.findByEmail(filter.email);
        if (filter.walletAddress || filter.wallet_address) {
            return this.findByWallet(filter.walletAddress || filter.wallet_address);
        }
        if (filter.id || filter._id) return this.findById(filter.id || filter._id);
        return null;
    }

    static async update(id, updates) {
        const setClauses = [];
        const values = [];
        let paramIdx = 1;

        for (const [key, value] of Object.entries(updates)) {
            let dbKey = key.replace(/[A-Z]/g, letter => `_${letter.toLowerCase()}`);
            
            if (value === undefined) continue;
            
            if (typeof value === 'object' && value !== null) {
                setClauses.push(`${dbKey} = $${paramIdx}::jsonb`);
                values.push(JSON.stringify(value));
            } else {
                setClauses.push(`${dbKey} = $${paramIdx}`);
                values.push(value);
            }
            paramIdx++;
        }

        if (setClauses.length === 0) return this.findById(id);

        setClauses.push(`updated_at = CURRENT_TIMESTAMP`);
        values.push(id);
        
        const query = `
            UPDATE users 
            SET ${setClauses.join(', ')} 
            WHERE id = $${paramIdx} RETURNING *;
        `;
        
        const result = await pool.query(query, values);
        return this.hydrate(result.rows[0]);
    }
}

module.exports = UserPG;
