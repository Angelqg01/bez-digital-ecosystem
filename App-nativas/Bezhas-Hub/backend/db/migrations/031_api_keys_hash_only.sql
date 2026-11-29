-- Migration 031: las claves de API dejan de guardarse en claro.
--
-- `api_keys.key` guardaba la clave COMPLETA (UNIQUE NOT NULL) además de su hash. Ningún código la lee para autenticar —el gateway
-- (middleware/apiKeyTenant.js) busca por `key_hash`—, así que una copia de la tabla daba acceso a todas las integraciones sin necesidad.
-- Se conserva el prefijo (`key_prefix`) para que el panel reconozca cada clave, se borra el valor en claro y la columna deja de ser obligatoria.
--
-- Las claves siguen funcionando: se validan por hash, que no cambia. La clave completa sólo se ve al crearla o rotarla.
-- Revertir: no es posible recuperar las claves borradas (es el objetivo); ALTER TABLE api_keys DROP COLUMN key_prefix.

ALTER TABLE api_keys ADD COLUMN IF NOT EXISTS key_prefix VARCHAR(20);
UPDATE api_keys SET key_prefix = left(key, 16) WHERE key IS NOT NULL AND key_prefix IS NULL;
ALTER TABLE api_keys ALTER COLUMN key DROP NOT NULL;
UPDATE api_keys SET key = NULL WHERE key IS NOT NULL;

-- El gateway busca por hash en cada petición: índice único (antes sólo había índice por la clave en claro).
CREATE UNIQUE INDEX IF NOT EXISTS uq_api_keys_key_hash ON api_keys (key_hash);
