-- 090 · Guardián de BEZEmissionController.
--
-- Registro de solo inserción de lo que el SuperAdmin hace con el controlador de emisión desde el
-- panel: pausas y vetos firmados por el guardián (clave en Cloud KMS) y calldata preparado para
-- que lo firme el Safe. La API nunca firma como Safe: solo prepara la transacción.

CREATE TABLE IF NOT EXISTS emission_guardian_actions (
    id              UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    accion          TEXT NOT NULL CHECK (accion IN ('pausar', 'cancelar', 'calldata_safe')),
    operacion_id    BIGINT,
    detalle         JSONB NOT NULL DEFAULT '{}'::jsonb,
    motivo          TEXT NOT NULL CHECK (length(motivo) >= 10),
    actor           TEXT NOT NULL,
    controlador     TEXT NOT NULL CHECK (controlador ~ '^0x[0-9a-fA-F]{40}$'),
    estado          TEXT NOT NULL CHECK (estado IN ('enviando', 'enviada', 'confirmada', 'fallida', 'preparada')),
    tx_hash         TEXT CHECK (tx_hash IS NULL OR tx_hash ~ '^0x[0-9a-f]{64}$'),
    error           TEXT,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_emission_guardian_actions_created ON emission_guardian_actions (created_at DESC);

-- Solo cambian estado, tx_hash, error y updated_at; el resto no se edita ni se borra.
CREATE OR REPLACE FUNCTION emission_guardian_actions_inmutable() RETURNS trigger AS $$
BEGIN
    IF TG_OP = 'DELETE' THEN
        RAISE EXCEPTION 'emission_guardian_actions es de solo inserción';
    END IF;
    IF NEW.accion IS DISTINCT FROM OLD.accion OR NEW.operacion_id IS DISTINCT FROM OLD.operacion_id
       OR NEW.detalle IS DISTINCT FROM OLD.detalle OR NEW.motivo IS DISTINCT FROM OLD.motivo
       OR NEW.actor IS DISTINCT FROM OLD.actor OR NEW.controlador IS DISTINCT FROM OLD.controlador
       OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
        RAISE EXCEPTION 'emission_guardian_actions: solo cambian estado, tx_hash y error';
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_emission_guardian_actions_inmutable ON emission_guardian_actions;
CREATE TRIGGER trg_emission_guardian_actions_inmutable
    BEFORE UPDATE OR DELETE ON emission_guardian_actions
    FOR EACH ROW EXECUTE FUNCTION emission_guardian_actions_inmutable();
