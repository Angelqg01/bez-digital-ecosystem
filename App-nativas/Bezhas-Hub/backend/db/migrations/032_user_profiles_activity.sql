-- Migration 032: perfil de usuario completo y actividad persistida (antes, un `User` en memoria y tres `Map` en users.routes.js).
--
-- /api/users/* guardaba los perfiles en una base en memoria (`mockModels` + `database/inMemoryDB`) y la actividad en `Map` de proceso: todo se perdía
-- al reiniciar y crecía sin límite (cada petición añadía una entrada que nadie borraba). Ahora el perfil son columnas de `users`, las estadísticas son
-- contadores atómicos (`user_stats`) y el historial es una tabla con tope por usuario (el modelo borra lo que pase de 500 entradas).
-- Revertir: DROP TABLE user_activity; DROP TABLE user_stats; ALTER TABLE users DROP COLUMN first_name, DROP COLUMN last_name, DROP COLUMN interests;

ALTER TABLE users ADD COLUMN IF NOT EXISTS first_name VARCHAR(50);
ALTER TABLE users ADD COLUMN IF NOT EXISTS last_name VARCHAR(50);
ALTER TABLE users ADD COLUMN IF NOT EXISTS interests JSONB NOT NULL DEFAULT '[]'::jsonb;

CREATE TABLE IF NOT EXISTS user_stats (
    user_id UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    total_visits INTEGER NOT NULL DEFAULT 0 CHECK (total_visits >= 0),
    sections_viewed INTEGER NOT NULL DEFAULT 0 CHECK (sections_viewed >= 0),
    total_time_spent BIGINT NOT NULL DEFAULT 0 CHECK (total_time_spent >= 0),   -- segundos
    total_interactions INTEGER NOT NULL DEFAULT 0 CHECK (total_interactions >= 0),
    last_visit TIMESTAMP WITH TIME ZONE
);

CREATE TABLE IF NOT EXISTS user_activity (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    type VARCHAR(20) NOT NULL CHECK (type IN ('page_visit', 'activity_sync', 'interaction')),
    page VARCHAR(100),
    action VARCHAR(100),
    section_id VARCHAR(100),
    data JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_user_activity_user_time ON user_activity (user_id, created_at DESC);

-- Un nombre de usuario no puede repetirse (ni con otras mayúsculas): dos cuentas «Admin» y «admin» permitían suplantar a alguien. La tabla de la
-- migración 001 lo tenía UNIQUE y la de la 009 no, así que según el historial de cada base hay o no restricción. Si ya hay duplicados, el índice no se
-- crea y se avisa (hay que resolverlos a mano antes de reintentarlo): la migración no debe fallar por eso.
DO $$
BEGIN
    CREATE UNIQUE INDEX IF NOT EXISTS uq_users_username_lower ON users (lower(username)) WHERE username IS NOT NULL;
EXCEPTION WHEN unique_violation THEN
    RAISE NOTICE 'uq_users_username_lower NO creado: hay nombres de usuario duplicados; resuélvelos y vuelve a ejecutar esta migración';
END $$;
