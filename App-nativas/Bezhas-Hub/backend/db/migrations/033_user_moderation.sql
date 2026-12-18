-- Migration 033: baneo y verificación de usuarios como columnas (antes, campos del `User` en memoria de `mockModels`).
--
-- `users` no tenía dónde guardar «baneado» ni «verificado» (la verificación del perfil, que no es la del email): las rutas de administración
-- de usuarios y el aviso de cuenta baneada de requireAuth leían campos que el usuario de Postgres no tiene. Los roles ya son `users.roles`.
-- Revertir: ALTER TABLE users DROP COLUMN is_banned, DROP COLUMN banned_at, DROP COLUMN ban_reason, DROP COLUMN banned_by, DROP COLUMN is_verified;

ALTER TABLE users ADD COLUMN IF NOT EXISTS is_banned BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE users ADD COLUMN IF NOT EXISTS banned_at TIMESTAMP WITH TIME ZONE;
ALTER TABLE users ADD COLUMN IF NOT EXISTS ban_reason VARCHAR(500);
ALTER TABLE users ADD COLUMN IF NOT EXISTS banned_by UUID REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE users ADD COLUMN IF NOT EXISTS is_verified BOOLEAN NOT NULL DEFAULT FALSE;

CREATE INDEX IF NOT EXISTS idx_users_banned ON users (is_banned) WHERE is_banned;
CREATE INDEX IF NOT EXISTS idx_users_created ON users (created_at DESC);
