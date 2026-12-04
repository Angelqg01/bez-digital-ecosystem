-- Migration 086: BEZ-Pay por MCP (Fase 5)
--
-- Plan: docs/developer/BEZ_PAY_PLAN_IMPLEMENTACION.md, Fase 5.
--
-- Un agente con api-key puede PREPARAR, nunca cobrar ni devolver por su cuenta:
--   - los enlaces de pago que crea nacen en 'draft' y no admiten pagos hasta que una
--     persona de la organización los activa en el panel;
--   - las devoluciones que pide quedan siempre en 'pending_approval' (eso ya lo admite
--     la 084; aquí no hace falta tocar bezpay_refunds).

ALTER TABLE bezpay_payment_links DROP CONSTRAINT IF EXISTS bezpay_payment_links_status_check;
ALTER TABLE bezpay_payment_links ADD CONSTRAINT bezpay_payment_links_status_check
    CHECK (status IN ('draft', 'active', 'cancelled'));

ALTER TABLE bezpay_payment_links
    ADD COLUMN IF NOT EXISTS created_via   VARCHAR(10) NOT NULL DEFAULT 'panel' CHECK (created_via IN ('panel', 'api', 'mcp')),
    ADD COLUMN IF NOT EXISTS activated_by  VARCHAR(120),
    ADD COLUMN IF NOT EXISTS activated_at  TIMESTAMPTZ;

-- Un borrador sólo pasa a activo con quien lo activa anotado.
ALTER TABLE bezpay_payment_links DROP CONSTRAINT IF EXISTS bezpay_payment_links_draft_activation;
ALTER TABLE bezpay_payment_links ADD CONSTRAINT bezpay_payment_links_draft_activation
    CHECK (created_via <> 'mcp' OR status <> 'active' OR activated_by IS NOT NULL);

CREATE INDEX IF NOT EXISTS idx_bezpay_links_drafts ON bezpay_payment_links (organization_id, created_at DESC) WHERE status = 'draft';
