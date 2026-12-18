-- Migration 087: proveedor DEMO de BEZ-Pay (Fase 6, entorno de desarrollo)
--
-- Plan: docs/developer/BEZ_PAY_PLAN_IMPLEMENTACION.md, Fase 6.
--
-- El proveedor «demo» (services/bezpay/adapters/demo.js) imita a Stripe Connect sin
-- salir de la máquina: cuentas, sesiones de pago, devoluciones, movimientos de saldo y
-- liquidaciones se guardan aquí para que sobrevivan a un reinicio de la API y para que
-- el script de la cuenta demo (scripts/dev/bezpay-demo.sh) y la API vean lo mismo.
--
-- Sólo se usa con BEZPAY_DEMO_ENABLED=true y nunca en Cloud Run: en producción la
-- tabla existe y está vacía. No guarda datos de tarjeta ni de personas.

CREATE TABLE IF NOT EXISTS bezpay_demo_psp_objects (
    ref              VARCHAR(80) PRIMARY KEY,              -- demo_acct_… | demo_cs_… | demo_re_… | demo_txn_… | demo_po_…
    kind             VARCHAR(20) NOT NULL CHECK (kind IN ('account', 'payment', 'refund', 'txn', 'payout')),
    account_ref      VARCHAR(80),
    idempotency_key  VARCHAR(160) UNIQUE,
    data             JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at       TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_bezpay_demo_psp_kind ON bezpay_demo_psp_objects (kind, account_ref, created_at);
