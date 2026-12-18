-- Migration 085: conciliación y liquidaciones de BEZ-Pay (Fase 4)
--
-- Plan: docs/developer/BEZ_PAY_PLAN_IMPLEMENTACION.md, Fase 4.
--
-- Cada día se descargan de Stripe, por cuenta conectada, los movimientos de saldo
-- (balance transactions) y las liquidaciones al banco (payouts). Cada movimiento se
-- casa con el pago de BEZ-Pay que lo originó; lo que no cuadra queda como excepción
-- para revisión humana. Es lectura: la conciliación nunca mueve dinero.

-- Ejecuciones ------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS bezpay_reconciliation_runs (
    id                   UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    organization_id      UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
    merchant_account_id  UUID NOT NULL REFERENCES bezpay_merchant_accounts(id) ON DELETE RESTRICT,
    window_start         TIMESTAMPTZ NOT NULL,
    window_end           TIMESTAMPTZ NOT NULL,
    status               VARCHAR(20) NOT NULL DEFAULT 'running' CHECK (status IN ('running', 'completed', 'failed')),
    trigger              VARCHAR(20) NOT NULL DEFAULT 'schedule' CHECK (trigger IN ('schedule', 'manual')),
    items_total          INTEGER NOT NULL DEFAULT 0,
    items_matched        INTEGER NOT NULL DEFAULT 0,
    items_exceptions     INTEGER NOT NULL DEFAULT 0,
    payouts_total        INTEGER NOT NULL DEFAULT 0,
    error                TEXT,
    started_by           VARCHAR(120),
    started_at           TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    finished_at          TIMESTAMPTZ,
    CHECK (window_end > window_start)
);
CREATE INDEX IF NOT EXISTS idx_bezpay_recon_runs_account ON bezpay_reconciliation_runs (merchant_account_id, started_at DESC);
-- Una sola ejecución en marcha por cuenta.
CREATE UNIQUE INDEX IF NOT EXISTS idx_bezpay_recon_runs_running
    ON bezpay_reconciliation_runs (merchant_account_id) WHERE status = 'running';

-- Movimientos del PSP y su casación --------------------------------------------------
CREATE TABLE IF NOT EXISTS bezpay_reconciliation_items (
    id                     UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    organization_id        UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
    merchant_account_id    UUID NOT NULL REFERENCES bezpay_merchant_accounts(id) ON DELETE RESTRICT,
    last_run_id            UUID REFERENCES bezpay_reconciliation_runs(id) ON DELETE SET NULL,
    provider_ref           VARCHAR(255) NOT NULL,   -- txn_… (movimiento de saldo)
    source_ref             VARCHAR(255),            -- ch_…, re_…, du_…, po_…
    category               VARCHAR(30) NOT NULL,    -- charge | refund | dispute | dispute_reversal | payout | fee | other
    payment_intent_id      UUID REFERENCES bezpay_payment_intents(id) ON DELETE RESTRICT,
    amount_minor           BIGINT NOT NULL,
    fee_minor              BIGINT NOT NULL DEFAULT 0,      -- comisión del PSP
    application_fee_minor  BIGINT NOT NULL DEFAULT 0,      -- comisión de BeZhas
    net_minor              BIGINT NOT NULL,
    currency               CHAR(3) NOT NULL,
    occurred_at            TIMESTAMPTZ NOT NULL,
    payout_ref             VARCHAR(255),
    status                 VARCHAR(20) NOT NULL CHECK (status IN ('matched', 'exception', 'external')),
    exception_code         VARCHAR(60),
    exception_detail       VARCHAR(500),
    resolved_at            TIMESTAMPTZ,
    resolved_by            VARCHAR(120),
    resolution_note        VARCHAR(500),
    created_at             TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at             TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (merchant_account_id, provider_ref),
    CHECK ((status = 'exception') = (exception_code IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS idx_bezpay_recon_items_open
    ON bezpay_reconciliation_items (organization_id, created_at DESC) WHERE status = 'exception' AND resolved_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_bezpay_recon_items_intent ON bezpay_reconciliation_items (payment_intent_id);

-- Liquidaciones al banco del comercio -----------------------------------------------
CREATE TABLE IF NOT EXISTS bezpay_settlement_batches (
    id                   UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    organization_id      UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
    merchant_account_id  UUID NOT NULL REFERENCES bezpay_merchant_accounts(id) ON DELETE RESTRICT,
    provider_ref         VARCHAR(255) NOT NULL,   -- po_…
    amount_minor         BIGINT NOT NULL,         -- lo que el PSP dice que envía al banco
    currency             CHAR(3) NOT NULL,
    status               VARCHAR(20) NOT NULL,    -- pending | in_transit | paid | failed | canceled
    arrival_date         TIMESTAMPTZ,
    lines_net_minor      BIGINT,                  -- suma de los netos de sus movimientos
    bezpay_net_minor     BIGINT,                  -- parte que corresponde a pagos de BEZ-Pay
    lines_count          INTEGER NOT NULL DEFAULT 0,
    created_at           TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at           TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (merchant_account_id, provider_ref)
);
CREATE INDEX IF NOT EXISTS idx_bezpay_settlements_org ON bezpay_settlement_batches (organization_id, arrival_date DESC NULLS LAST);

CREATE TABLE IF NOT EXISTS bezpay_settlement_lines (
    batch_id           UUID NOT NULL REFERENCES bezpay_settlement_batches(id) ON DELETE RESTRICT,
    provider_ref       VARCHAR(255) NOT NULL,     -- txn_…
    category           VARCHAR(30) NOT NULL,
    payment_intent_id  UUID REFERENCES bezpay_payment_intents(id) ON DELETE RESTRICT,
    net_minor          BIGINT NOT NULL,
    PRIMARY KEY (batch_id, provider_ref)
);

-- Webhooks rechazados (firma o formato): sólo para alertas, sin contenido -------------
CREATE TABLE IF NOT EXISTS bezpay_webhook_rejections (
    id           BIGSERIAL PRIMARY KEY,
    provider     VARCHAR(30) NOT NULL,
    reason       VARCHAR(60) NOT NULL,
    received_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_bezpay_webhook_rejections_time ON bezpay_webhook_rejections (received_at DESC);
