-- 092 · Certificados de análisis de lote (suplementos, péptidos, alimentos) verificables.
--
-- El laboratorio firma la huella sha256 del PDF junto con producto y lote. BeZhas no recibe
-- el PDF. La hoja entra en los lotes Merkle de 089, así que la ancla el mismo proceso
-- (scripts/erp-anchor.js); en cadena sólo va la raíz. Una hoja de certificado no tiene
-- conexión ERP.
ALTER TABLE erp_anchor_leaves ALTER COLUMN connection_id DROP NOT NULL;

CREATE TABLE IF NOT EXISTS lab_certificates (
    id          UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    app_id      UUID NOT NULL REFERENCES app_registry(id) ON DELETE CASCADE,
    sha256      TEXT NOT NULL CHECK (sha256 ~ '^0x[0-9a-f]{64}$'),
    producto    TEXT NOT NULL,
    lote        TEXT NOT NULL,
    firmante    TEXT NOT NULL CHECK (firmante ~ '^0x[0-9a-fA-F]{40}$'),
    firma       TEXT NOT NULL,
    leaf_id     UUID NOT NULL REFERENCES erp_anchor_leaves(id) ON DELETE CASCADE,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (sha256, firmante, producto, lote)
);
