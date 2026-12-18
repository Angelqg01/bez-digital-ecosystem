-- Migration 029: claves del Universal Bridge y clientes de OpenClaw (antes, colecciones `bridgeapikeys` y `openclawclients` de Mongo).
--
-- SEGURIDAD: la clave del Bridge ya NO se guarda. Mongo la guardaba en claro (y el listado de admin sólo la enmascaraba al mostrarla): una
-- copia de la base daba acceso a todas las integraciones. Aquí se guarda sha256(clave) — la clave tiene 256 bits de entropía, así que un hash
-- rápido y sin sal basta y permite buscar por índice — y los 12 primeros caracteres para que el admin reconozca cuál es. La clave completa
-- sólo se ve al crearla o regenerarla.
--
-- Las credenciales de OpenClaw (apiKey y webhookSecret por plataforma) van cifradas con AES-256-GCM (services/treasuryVault.js). El secreto del
-- webhook tiene que poder recuperarse (se usa para firmar), por eso se cifra en vez de hacer hash.
--
-- Las estadísticas son contadores numéricos que se incrementan de forma atómica (`SET total = total + 1`); con Mongoose eran
-- leer-modificar-guardar y perdían cuentas con peticiones simultáneas.
-- Revertir: DROP TABLE openclaw_clients; DROP TABLE bridge_api_keys;
--           ALTER TABLE bridge_synced_items DROP COLUMN api_key_id, DROP COLUMN synced_by;
--           ALTER TABLE bridge_shipments DROP COLUMN api_key_id, DROP COLUMN current_location;

CREATE TABLE IF NOT EXISTS bridge_api_keys (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    key_hash CHAR(64) NOT NULL UNIQUE CHECK (key_hash ~ '^[0-9a-f]{64}$'),
    key_prefix VARCHAR(12) NOT NULL,
    name VARCHAR(255) NOT NULL,
    description TEXT,
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    platform VARCHAR(16) NOT NULL CHECK (platform IN ('vinted', 'amazon', 'ebay', 'maersk', 'fedex', 'dhl', 'stripe', 'paypal', 'other')),
    permissions JSONB NOT NULL DEFAULT '{"inventory": false, "logistics": false, "payments": false, "orders": false}'::jsonb,
    requests_per_minute INTEGER NOT NULL DEFAULT 100 CHECK (requests_per_minute > 0),
    requests_per_day INTEGER NOT NULL DEFAULT 10000 CHECK (requests_per_day > 0),
    active BOOLEAN NOT NULL DEFAULT TRUE,
    last_used_at TIMESTAMP WITH TIME ZONE,
    total_requests BIGINT NOT NULL DEFAULT 0,
    successful_requests BIGINT NOT NULL DEFAULT 0,
    failed_requests BIGINT NOT NULL DEFAULT 0,
    last_error TEXT,
    ip_whitelist TEXT[] NOT NULL DEFAULT '{}',
    expires_at TIMESTAMP WITH TIME ZONE,
    metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_bridge_api_keys_user_platform ON bridge_api_keys (user_id, platform);
CREATE INDEX IF NOT EXISTS idx_bridge_api_keys_active ON bridge_api_keys (active, expires_at);
CREATE INDEX IF NOT EXISTS idx_bridge_api_keys_created ON bridge_api_keys (created_at DESC);

CREATE TABLE IF NOT EXISTS openclaw_clients (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    wallet_address VARCHAR(42) NOT NULL UNIQUE CHECK (wallet_address = lower(wallet_address)),
    client_id VARCHAR(64) NOT NULL UNIQUE,
    plan VARCHAR(12) NOT NULL DEFAULT 'starter' CHECK (plan IN ('starter', 'pro', 'enterprise', 'vip')),
    platforms TEXT[] NOT NULL DEFAULT '{}',
    credentials_enc TEXT,                                      -- v1.<iv>.<tag>.<cifrado> (AES-256-GCM); JSON { plataforma: { apiKey, webhookSecret, ... } }
    tx_hash VARCHAR(80),
    status VARCHAR(8) NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'revoked', 'expired', 'pending')),
    webhook_url TEXT,
    requests_today INTEGER NOT NULL DEFAULT 0,
    webhooks_today INTEGER NOT NULL DEFAULT 0,
    last_used TIMESTAMP WITH TIME ZONE,
    provisioned_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
    expires_at TIMESTAMP WITH TIME ZONE,
    revoked_at TIMESTAMP WITH TIME ZONE,
    revoke_reason TEXT,
    created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_openclaw_clients_status ON openclaw_clients (status);
CREATE INDEX IF NOT EXISTS idx_openclaw_clients_expiry ON openclaw_clients (expires_at, status);
CREATE INDEX IF NOT EXISTS idx_openclaw_clients_tx ON openclaw_clients (tx_hash);

-- Quién sincronizó cada ítem y qué clave actualizó cada envío (el router los rellenaba en Mongo y las tablas de 008 no tenían dónde guardarlos).
-- Sin FK a bridge_api_keys: borrar una clave no debe borrar el histórico de lo que sincronizó.
ALTER TABLE bridge_synced_items ADD COLUMN IF NOT EXISTS api_key_id UUID;
ALTER TABLE bridge_synced_items ADD COLUMN IF NOT EXISTS synced_by UUID;
ALTER TABLE bridge_shipments ADD COLUMN IF NOT EXISTS api_key_id UUID;
ALTER TABLE bridge_shipments ADD COLUMN IF NOT EXISTS current_location JSONB;
CREATE INDEX IF NOT EXISTS idx_bridge_items_api_key ON bridge_synced_items (api_key_id);
