-- Migration 088: eventos de BEZ-Pay para los comercios (Fase 7)
--
-- Plan: docs/developer/BEZ_PAY_PLAN_IMPLEMENTACION.md, Fase 7.
--
-- Buzón de salida transaccional: cada cambio que interesa al comercio (pago cobrado,
-- fallido o devuelto, devolución, liquidación, excepción de conciliación) deja una fila
-- aquí EN LA MISMA TRANSACCIÓN que el cambio. El worker de BEZ-Pay la reparte después
-- a los webhooks de las apps de la organización (payment_webhooks, firma HMAC y
-- reintentos ya existentes).
--
--   - Si el cambio se confirma, el evento existe; si se deshace, tampoco hay evento.
--   - event_key único por organización: reprocesar un webhook del PSP, un barrido o una
--     conciliación no genera el mismo evento dos veces.
--   - data no lleva datos personales: identificadores, importes, estados y la
--     referencia de pedido del propio comercio.

CREATE TABLE IF NOT EXISTS bezpay_event_outbox (
    id               BIGSERIAL PRIMARY KEY,
    organization_id  UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
    event_key        VARCHAR(200) NOT NULL,
    event_name       VARCHAR(60) NOT NULL,
    data             JSONB NOT NULL,
    created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    dispatched_at    TIMESTAMPTZ,
    deliveries       INTEGER NOT NULL DEFAULT 0,   -- envíos encolados (uno por webhook suscrito)
    UNIQUE (organization_id, event_key)
);
CREATE INDEX IF NOT EXISTS idx_bezpay_outbox_pending ON bezpay_event_outbox (created_at) WHERE dispatched_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_bezpay_outbox_org ON bezpay_event_outbox (organization_id, created_at DESC);

-- Cada envío de un evento de BEZ-Pay apunta a su fila del buzón (para verlo y reenviarlo desde el panel).
ALTER TABLE payment_webhook_deliveries ADD COLUMN IF NOT EXISTS bezpay_event_id BIGINT REFERENCES bezpay_event_outbox(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS idx_payment_webhook_deliveries_bezpay ON payment_webhook_deliveries (bezpay_event_id) WHERE bezpay_event_id IS NOT NULL;
