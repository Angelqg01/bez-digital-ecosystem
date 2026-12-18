const pool = require('../../db/pool');

/**
 * Estadísticas y actividad de cada usuario (migración 032). Los contadores se actualizan con UPDATE atómico (`x = x + $n`) y el historial
 * guarda como mucho las últimas 500 entradas por usuario: antes eran `Map` en memoria sin límite, que nadie vaciaba.
 */

const MAX_ENTRADAS = 500;
const TIPOS = ['page_visit', 'activity_sync', 'interaction'];
const MAX_METADATA_BYTES = 2048;

function error(mensaje) {
    return Object.assign(new Error(mensaje), { code: 'VALIDATION' });
}

function texto(valor, nombre, max, obligatorio = false) {
    if (valor === undefined || valor === null || valor === '') {
        if (obligatorio) throw error(`${nombre} es obligatorio`);
        return null;
    }
    if (typeof valor !== 'string' || valor.length > max) throw error(`${nombre} debe ser un texto de hasta ${max} caracteres`);
    return valor;
}

function entero(valor, nombre, max) {
    if (valor === undefined || valor === null) return 0;
    if (!Number.isInteger(valor) || valor < 0 || valor > max) throw error(`${nombre} debe ser un entero entre 0 y ${max}`);
    return valor;
}

function objetoAcotado(valor, nombre) {
    if (valor === undefined || valor === null) return {};
    if (typeof valor !== 'object' || Array.isArray(valor)) throw error(`${nombre} debe ser un objeto`);
    if (Buffer.byteLength(JSON.stringify(valor)) > MAX_METADATA_BYTES) throw error(`${nombre} es demasiado grande (máximo ${MAX_METADATA_BYTES} bytes)`);
    return valor;
}

function hydrateStats(row) {
    return {
        totalVisits: row ? row.total_visits : 0,
        sectionsViewed: row ? row.sections_viewed : 0,
        totalTimeSpent: row ? Number(row.total_time_spent) : 0,
        totalInteractions: row ? row.total_interactions : 0,
        lastVisit: row ? row.last_visit : null
    };
}

class UserActivityPG {
    static get MAX_ENTRADAS() { return MAX_ENTRADAS; }

    /**
     * Registra una entrada y mueve los contadores en UNA transacción. `kind`:
     *   visit        { page }
     *   sync         { sectionsViewed, timeSpent, interactions }   (sectionsViewed es un máximo, no una suma)
     *   interaction  { action, sectionId, metadata }
     * Valida y acota todo (tipos, longitudes y cantidades por llamada) antes de tocar la base.
     */
    static async record(userId, kind, input = {}) {
        let tipo; let page = null; let action = null; let sectionId = null; let data = {};
        let visitas = 0; let secciones = 0; let tiempo = 0; let interacciones = 0;
        if (kind === 'visit') {
            tipo = 'page_visit'; page = texto(input.page, 'page', 100) || 'about'; visitas = 1;
        } else if (kind === 'sync') {
            tipo = 'activity_sync';
            secciones = entero(input.sectionsViewed, 'sectionsViewed', 1000);
            tiempo = entero(input.timeSpent, 'timeSpent', 86400);        // segundos por llamada: un día como máximo
            interacciones = entero(input.interactions, 'interactions', 1000);
            data = { sectionsViewed: secciones, timeSpent: tiempo, interactions: interacciones };
        } else if (kind === 'interaction') {
            tipo = 'interaction';
            action = texto(input.action, 'action', 100, true);
            sectionId = texto(input.sectionId, 'sectionId', 100);
            data = objetoAcotado(input.metadata, 'metadata');
            interacciones = 1;
        } else {
            throw error('Tipo de actividad desconocido');
        }

        const cn = await pool.getClient();
        try {
            await cn.query('BEGIN');
            await cn.query('INSERT INTO user_activity (user_id, type, page, action, section_id, data) VALUES ($1, $2, $3, $4, $5, $6::jsonb)', [userId, tipo, page, action, sectionId, JSON.stringify(data)]);
            const { rows } = await cn.query(
                `INSERT INTO user_stats (user_id, total_visits, sections_viewed, total_time_spent, total_interactions, last_visit)
                 VALUES ($1, $2, $3, $4, $5, CASE WHEN $2 > 0 THEN CURRENT_TIMESTAMP END)
                 ON CONFLICT (user_id) DO UPDATE SET
                    total_visits = user_stats.total_visits + EXCLUDED.total_visits,
                    sections_viewed = GREATEST(user_stats.sections_viewed, EXCLUDED.sections_viewed),
                    total_time_spent = user_stats.total_time_spent + EXCLUDED.total_time_spent,
                    total_interactions = user_stats.total_interactions + EXCLUDED.total_interactions,
                    last_visit = COALESCE(EXCLUDED.last_visit, user_stats.last_visit)
                 RETURNING *`,
                [userId, visitas, secciones, tiempo, interacciones]
            );
            // Tope por usuario: se queda con las últimas MAX_ENTRADAS (el índice (user_id, created_at DESC) lo hace barato).
            await cn.query(
                `DELETE FROM user_activity WHERE id IN (
                    SELECT id FROM user_activity WHERE user_id = $1 ORDER BY created_at DESC, id OFFSET $2)`,
                [userId, MAX_ENTRADAS]
            );
            await cn.query('COMMIT');
            return hydrateStats(rows[0]);
        } catch (err) {
            await cn.query('ROLLBACK').catch(() => {});
            throw err;
        } finally {
            cn.release();
        }
    }

    static async getStats(userId) {
        const [stats, porTipo] = await Promise.all([
            pool.query('SELECT * FROM user_stats WHERE user_id = $1', [userId]),
            pool.query('SELECT type, COUNT(*)::int AS n FROM user_activity WHERE user_id = $1 GROUP BY type', [userId])
        ]);
        const base = hydrateStats(stats.rows[0]);
        return {
            ...base,
            totalActivities: porTipo.rows.reduce((t, r) => t + r.n, 0),
            activityByType: Object.fromEntries(porTipo.rows.map((r) => [r.type, r.n])),
            avgTimePerVisit: base.totalVisits > 0 ? Math.round(base.totalTimeSpent / base.totalVisits) : 0
        };
    }

    static async list(userId, { limit = 50, type } = {}) {
        if (type !== undefined && !TIPOS.includes(type)) throw error(`type debe ser uno de: ${TIPOS.join(', ')}`);
        const tam = Math.min(Math.max(parseInt(limit, 10) || 50, 1), 200);
        const { rows } = await pool.query(
            `SELECT id, type, page, action, section_id, data, created_at FROM user_activity
              WHERE user_id = $1 AND ($2::text IS NULL OR type = $2) ORDER BY created_at DESC, id LIMIT $3`,
            [userId, type || null, tam]
        );
        return rows.map((r) => ({ id: r.id, type: r.type, page: r.page, action: r.action, sectionId: r.section_id, data: r.data, timestamp: r.created_at }));
    }

    static async statsOnly(userId) {
        const { rows } = await pool.query('SELECT * FROM user_stats WHERE user_id = $1', [userId]);
        return hydrateStats(rows[0]);
    }
}

module.exports = UserActivityPG;
