-- Migration 082: núcleo de BEZ-Pay para comercios (Stripe Connect)
--
-- Plan: docs/developer/BEZ_PAY_PLAN_IMPLEMENTACION.md, Fase 1.
--
-- Cobros de los COMERCIOS (organizaciones) a sus clientes. El dinero nunca pasa
-- por cuentas de BeZhas: cada organización tiene su cuenta conectada de Stripe,
-- el cargo se crea sobre esa cuenta (direct charge) y Stripe liquida al comercio.
-- Esto convive con payment_transactions (venta del propio BEZ-Coin), que no se toca.
--
-- Reglas:
--   · importes en unidades menores enteras (amount_minor) + moneda ISO 4217;
--   · el estado 'unknown' (timeout, respuesta inconclusa) nunca se convierte solo
--     en 'failed' ni origina un segundo cargo: se resuelve consultando al PSP;
--   · todo cuelga de organization_id, que sale de la sesión, nunca del cuerpo.

CREATE EXTENSION IF NOT EXISTS "uuid-ossp";

-- Cuenta del comercio en cada PSP ------------------------------------------------
CREATE TABLE IF NOT EXISTS bezpay_merchant_accounts (
    id                    UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    organization_id       UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
    provider              VARCHAR(30) NOT NULL,
    provider_account_ref  VARCHAR(255) NOT NULL,
    status                VARCHAR(20) NOT NULL DEFAULT 'onboarding'
                          CHECK (status IN ('onboarding', 'active', 'restricted', 'disabled')),
    charges_enabled       BOOLEAN NOT NULL DEFAULT FALSE,
    payouts_enabled       BOOLEAN NOT NULL DEFAULT FALSE,
    details_submitted     BOOLEAN NOT NULL DEFAULT FALSE,
    livemode              BOOLEAN NOT NULL DEFAULT FALSE,
    default_currency      CHAR(3),
    country               CHAR(2),
    created_at            TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at            TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (organization_id, provider),
    UNIQUE (provider, provider_account_ref)
);

-- Intención comercial de pago ----------------------------------------------------
CREATE TABLE IF NOT EXISTS bezpay_payment_intents (
    id                     UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    organization_id        UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
    merchant_account_id    UUID NOT NULL REFERENCES bezpay_merchant_accounts(id) ON DELETE RESTRICT,
    order_ref              VARCHAR(120),
    description            VARCHAR(300),
    amount_minor           BIGINT NOT NULL CHECK (amount_minor > 0),
    currency               CHAR(3) NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
    application_fee_minor  BIGINT NOT NULL DEFAULT 0 CHECK (application_fee_minor >= 0),
    amount_refunded_minor  BIGINT NOT NULL DEFAULT 0 CHECK (amount_refunded_minor >= 0),
    status                 VARCHAR(30) NOT NULL DEFAULT 'created'
                           CHECK (status IN ('created', 'requires_action', 'processing', 'authorized',
                                             'succeeded', 'failed', 'cancelled', 'expired',
                                             'partially_refunded', 'refunded', 'disputed', 'unknown')),
    return_url             TEXT NOT NULL,
    failure_code           VARCHAR(80),
    created_by             VARCHAR(120),
    expires_at             TIMESTAMPTZ,
    created_at             TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at             TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CHECK (application_fee_minor <= amount_minor),
    CHECK (amount_refunded_minor <= amount_minor)
);

CREATE INDEX IF NOT EXISTS idx_bezpay_intents_org_created
    ON bezpay_payment_intents (organization_id, created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_bezpay_intents_unknown
    ON bezpay_payment_intents (updated_at)
    WHERE status IN ('unknown', 'created', 'requires_action', 'processing');

-- Cada intento en un proveedor ---------------------------------------------------
CREATE TABLE IF NOT EXISTS bezpay_payment_attempts (
    id                    UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    payment_intent_id     UUID NOT NULL REFERENCES bezpay_payment_intents(id) ON DELETE RESTRICT,
    provider              VARCHAR(30) NOT NULL,
    provider_account_ref  VARCHAR(255) NOT NULL,
    -- Clave que recibe el PSP: estable por intento, para que repetir la llamada
    -- tras un timeout devuelva el mismo objeto en vez de crear otro.
    provider_idempotency_key VARCHAR(120) NOT NULL UNIQUE,
    provider_ref          VARCHAR(255),          -- p. ej. cs_... (Checkout Session)
    provider_payment_ref  VARCHAR(255),          -- p. ej. pi_... (PaymentIntent de Stripe)
    method                VARCHAR(40),
    status                VARCHAR(30) NOT NULL DEFAULT 'created'
                          CHECK (status IN ('created', 'requires_action', 'processing', 'authorized',
                                            'succeeded', 'failed', 'cancelled', 'expired',
                                            'partially_refunded', 'refunded', 'disputed', 'unknown')),
    redirect_url          TEXT,
    failure_code          VARCHAR(80),
    created_at            TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at            TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_bezpay_attempts_provider_ref
    ON bezpay_payment_attempts (provider, provider_ref) WHERE provider_ref IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_bezpay_attempts_payment_ref
    ON bezpay_payment_attempts (provider, provider_payment_ref) WHERE provider_payment_ref IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_bezpay_attempts_intent ON bezpay_payment_attempts (payment_intent_id, created_at);

-- Inbox de webhooks del PSP (datos minimizados) ---------------------------------
CREATE TABLE IF NOT EXISTS bezpay_provider_events (
    id                 BIGSERIAL PRIMARY KEY,
    provider           VARCHAR(30) NOT NULL,
    provider_event_id  VARCHAR(255) NOT NULL,
    event_type         VARCHAR(100) NOT NULL,
    account_ref        VARCHAR(255),
    object_ref         VARCHAR(255),
    livemode           BOOLEAN NOT NULL DEFAULT FALSE,
    payload_redacted   JSONB NOT NULL DEFAULT '{}'::jsonb,
    status             VARCHAR(20) NOT NULL DEFAULT 'pending'
                       CHECK (status IN ('pending', 'processed', 'ignored', 'dead')),
    attempts           INTEGER NOT NULL DEFAULT 0,
    next_attempt_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    last_error         TEXT,
    received_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    processed_at       TIMESTAMPTZ,
    UNIQUE (provider, provider_event_id)
);

CREATE INDEX IF NOT EXISTS idx_bezpay_events_pending
    ON bezpay_provider_events (next_attempt_at) WHERE status = 'pending';

-- Idempotencia de la API propia ---------------------------------------------------
CREATE TABLE IF NOT EXISTS bezpay_idempotency_keys (
    organization_id  UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
    endpoint         VARCHAR(80) NOT NULL,
    idempotency_key  VARCHAR(120) NOT NULL,
    request_hash     CHAR(64) NOT NULL,
    status           VARCHAR(20) NOT NULL DEFAULT 'in_progress'
                     CHECK (status IN ('in_progress', 'completed')),
    response_status  INTEGER,
    response_body    JSONB,
    created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (organization_id, endpoint, idempotency_key)
);

-- Devoluciones y disputas (la ruta de devolución con aprobación llega en la Fase 3)
CREATE TABLE IF NOT EXISTS bezpay_refunds (
    id                 UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    payment_intent_id  UUID NOT NULL REFERENCES bezpay_payment_intents(id) ON DELETE RESTRICT,
    amount_minor       BIGINT NOT NULL CHECK (amount_minor > 0),
    currency           CHAR(3) NOT NULL,
    status             VARCHAR(20) NOT NULL DEFAULT 'requested'
                       CHECK (status IN ('requested', 'pending', 'succeeded', 'failed', 'cancelled', 'unknown')),
    reason             VARCHAR(300),
    provider_ref       VARCHAR(255),
    requested_by       VARCHAR(120),
    created_at         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at         TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_bezpay_refunds_provider_ref
    ON bezpay_refunds (provider_ref) WHERE provider_ref IS NOT NULL;

CREATE TABLE IF NOT EXISTS bezpay_disputes (
    id                 UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    payment_intent_id  UUID NOT NULL REFERENCES bezpay_payment_intents(id) ON DELETE RESTRICT,
    provider_ref       VARCHAR(255) NOT NULL UNIQUE,
    status             VARCHAR(40) NOT NULL,
    amount_minor       BIGINT,
    currency           CHAR(3),
    due_at             TIMESTAMPTZ,
    created_at         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at         TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
