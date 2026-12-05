-- 089 · Fase 3 de la arquitectura blockchain.
--
-- 1. Anclaje de documentos ERP: cada documento canónico se resume en una hoja
--    sha256(0x00 ‖ sal ‖ JSON canónico). La sal (32 bytes aleatorios, cifrada con
--    secretVault) impide que alguien que vea la raíz o la hoja adivine el documento
--    probando importes o números. En Polygon sólo va la raíz del lote, con la clave
--    `erp:<id del lote>`: ni el cliente ni el ERP aparecen en cadena.
-- 2. Conciliación del gas patrocinado con lo cobrado por Stripe: la recarga guarda
--    el importe en euros y cada cargo el coste real en wei y el precio de POL usado.

CREATE TABLE IF NOT EXISTS erp_anchor_batches (
    id              UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    app_id          UUID NOT NULL REFERENCES app_registry(id) ON DELETE CASCADE,
    merkle_root     TEXT NOT NULL CHECK (merkle_root ~ '^0x[0-9a-f]{64}$'),
    anchor_key      TEXT NOT NULL,
    leaf_count      INT  NOT NULL CHECK (leaf_count > 0),
    from_ts         TIMESTAMPTZ NOT NULL,
    to_ts           TIMESTAMPTZ NOT NULL,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_erp_batches_root ON erp_anchor_batches (merkle_root);
CREATE INDEX IF NOT EXISTS idx_erp_batches_app ON erp_anchor_batches (app_id, created_at);

CREATE TABLE IF NOT EXISTS erp_anchor_leaves (
    id              UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    app_id          UUID NOT NULL REFERENCES app_registry(id) ON DELETE CASCADE,
    connection_id   UUID NOT NULL REFERENCES erp_connections(id) ON DELETE CASCADE,
    tipo            TEXT NOT NULL,
    doc_ref         TEXT NOT NULL,
    leaf            TEXT NOT NULL CHECK (leaf ~ '^0x[0-9a-f]{64}$'),
    salt_enc        TEXT NOT NULL,
    batch_id        UUID REFERENCES erp_anchor_batches(id) ON DELETE SET NULL,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_erp_leaves_leaf ON erp_anchor_leaves (leaf);
CREATE INDEX IF NOT EXISTS idx_erp_leaves_doc ON erp_anchor_leaves (connection_id, tipo, doc_ref);
CREATE INDEX IF NOT EXISTS idx_erp_leaves_pending ON erp_anchor_leaves (app_id, created_at) WHERE batch_id IS NULL;
CREATE INDEX IF NOT EXISTS idx_erp_leaves_batch ON erp_anchor_leaves (batch_id);

CREATE TABLE IF NOT EXISTS erp_batch_anchors (
    batch_id         UUID NOT NULL REFERENCES erp_anchor_batches(id) ON DELETE CASCADE,
    network          TEXT NOT NULL CHECK (network IN ('polygon', 'amoy')),
    chain_id         INT  NOT NULL,
    contract_address TEXT NOT NULL CHECK (contract_address ~ '^0x[0-9a-fA-F]{40}$'),
    status           TEXT NOT NULL DEFAULT 'pending'
                     CHECK (status IN ('pending', 'sent', 'confirmed', 'failed')),
    tx_hash          TEXT CHECK (tx_hash IS NULL OR tx_hash ~ '^0x[0-9a-fA-F]{64}$'),
    block_number     BIGINT,
    anchor_index     BIGINT,
    attempts         INT NOT NULL DEFAULT 0,
    last_error       TEXT,
    anchored_at      TIMESTAMPTZ,
    updated_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (batch_id, network)
);

CREATE INDEX IF NOT EXISTS idx_erp_anchors_pending ON erp_batch_anchors (status) WHERE status <> 'confirmed';

ALTER TABLE gas_tank_ledger
    ADD COLUMN IF NOT EXISTS amount_eur_cents BIGINT CHECK (amount_eur_cents IS NULL OR amount_eur_cents > 0),
    ADD COLUMN IF NOT EXISTS gas_cost_wei     NUMERIC(78, 0) CHECK (gas_cost_wei IS NULL OR gas_cost_wei >= 0),
    ADD COLUMN IF NOT EXISTS pol_eur          NUMERIC(20, 8) CHECK (pol_eur IS NULL OR pol_eur > 0),
    ADD COLUMN IF NOT EXISTS fee_credits      BIGINT CHECK (fee_credits IS NULL OR fee_credits >= 0);

-- 3. Auditoría de llamadas a herramientas MCP. No es telemetría de producto (esa
--    respeta la oposición del cliente): es el registro de seguridad de quién pidió
--    qué. Por minimización, de los argumentos solo se guarda su sha256 canónico.
--    Solo inserción: UPDATE, DELETE y TRUNCATE los rechaza bezhas_append_only() (058).
CREATE TABLE IF NOT EXISTS mcp_tool_audit (
    id              BIGSERIAL PRIMARY KEY,
    at              TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    app_id          UUID NOT NULL,
    auth            TEXT NOT NULL CHECK (auth IN ('api_key', 'oauth')),
    tool            TEXT NOT NULL,
    scope           TEXT,
    nivel_riesgo    SMALLINT NOT NULL DEFAULT 0,
    resultado       TEXT NOT NULL CHECK (resultado IN ('ok', 'error', 'denegado')),
    codigo_error    TEXT,
    args_sha256     TEXT CHECK (args_sha256 IS NULL OR args_sha256 ~ '^[0-9a-f]{64}$'),
    latencia_ms     INT
);

CREATE INDEX IF NOT EXISTS idx_mcp_audit_app ON mcp_tool_audit (app_id, at DESC);

DROP TRIGGER IF EXISTS mcp_tool_audit_append_only ON mcp_tool_audit;
CREATE TRIGGER mcp_tool_audit_append_only BEFORE UPDATE OR DELETE ON mcp_tool_audit
    FOR EACH ROW EXECUTE FUNCTION bezhas_append_only();
DROP TRIGGER IF EXISTS mcp_tool_audit_no_truncate ON mcp_tool_audit;
CREATE TRIGGER mcp_tool_audit_no_truncate BEFORE TRUNCATE ON mcp_tool_audit
    FOR EACH STATEMENT EXECUTE FUNCTION bezhas_append_only();
