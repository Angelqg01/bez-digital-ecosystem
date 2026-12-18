-- Migration 084: enlaces de pago y devoluciones con doble aprobación (BEZ-Pay, Fase 3)
--
-- Plan: docs/developer/BEZ_PAY_PLAN_IMPLEMENTACION.md, Fase 3.
--
-- · Enlaces de pago: el token sólo se guarda como hash SHA-256. Quien tenga la URL
--   puede pagar ese importe a ese comercio, nada más. Sustituyen, para comercios, a
--   los Payment Links estáticos de Stripe.
-- · Devoluciones: las pide un miembro con rol financiero y, por encima del umbral
--   (BEZPAY_REFUND_APPROVAL_THRESHOLD_MINOR, decisión D4), las aprueba OTRA persona
--   antes de llegar al PSP.

CREATE TABLE IF NOT EXISTS bezpay_payment_links (
    id               UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    organization_id  UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
    token_hash       CHAR(64) NOT NULL UNIQUE,
    token_hint       VARCHAR(8) NOT NULL,
    amount_minor     BIGINT NOT NULL CHECK (amount_minor > 0),
    currency         CHAR(3) NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
    description      VARCHAR(300),
    order_ref        VARCHAR(120),
    max_uses         INTEGER CHECK (max_uses IS NULL OR max_uses > 0),
    status           VARCHAR(20) NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'cancelled')),
    expires_at       TIMESTAMPTZ,
    created_by       VARCHAR(120),
    cancelled_by     VARCHAR(120),
    cancelled_at     TIMESTAMPTZ,
    created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at       TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_bezpay_links_org_created ON bezpay_payment_links (organization_id, created_at DESC, id DESC);

ALTER TABLE bezpay_payment_intents
    ADD COLUMN IF NOT EXISTS payment_link_id UUID REFERENCES bezpay_payment_links(id) ON DELETE RESTRICT;
CREATE INDEX IF NOT EXISTS idx_bezpay_intents_link ON bezpay_payment_intents (payment_link_id) WHERE payment_link_id IS NOT NULL;

-- Devoluciones: estados de aprobación y clave de idempotencia estable hacia el PSP.
ALTER TABLE bezpay_refunds DROP CONSTRAINT IF EXISTS bezpay_refunds_status_check;
ALTER TABLE bezpay_refunds ADD CONSTRAINT bezpay_refunds_status_check
    CHECK (status IN ('pending_approval', 'rejected', 'requested', 'pending', 'succeeded', 'failed', 'cancelled', 'unknown'));
ALTER TABLE bezpay_refunds ADD COLUMN IF NOT EXISTS organization_id UUID REFERENCES organizations(id) ON DELETE RESTRICT;
ALTER TABLE bezpay_refunds ADD COLUMN IF NOT EXISTS provider_idempotency_key VARCHAR(255);
ALTER TABLE bezpay_refunds ADD COLUMN IF NOT EXISTS failure_code VARCHAR(80);
CREATE UNIQUE INDEX IF NOT EXISTS idx_bezpay_refunds_idem
    ON bezpay_refunds (provider_idempotency_key) WHERE provider_idempotency_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_bezpay_refunds_intent ON bezpay_refunds (payment_intent_id);
CREATE INDEX IF NOT EXISTS idx_bezpay_refunds_org_status ON bezpay_refunds (organization_id, status, created_at DESC);

-- Decisiones de aprobación (una por sujeto). Quien decide no puede ser quien pidió.
CREATE TABLE IF NOT EXISTS bezpay_approvals (
    id               UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    organization_id  UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
    subject_type     VARCHAR(20) NOT NULL CHECK (subject_type IN ('refund')),
    subject_id       UUID NOT NULL,
    requested_by     VARCHAR(120) NOT NULL,
    decided_by       VARCHAR(120) NOT NULL,
    decision         VARCHAR(10) NOT NULL CHECK (decision IN ('approved', 'rejected')),
    note             VARCHAR(300),
    created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (subject_type, subject_id),
    CHECK (decided_by <> requested_by)
);
