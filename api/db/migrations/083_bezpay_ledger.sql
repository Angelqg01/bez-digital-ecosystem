-- Migration 083: libro de doble partida de BEZ-Pay
--
-- Plan: docs/developer/BEZ_PAY_PLAN_IMPLEMENTACION.md, Fase 2.
--
-- REGISTRO CONTABLE, NO SALDO. Refleja lo que el PSP ha cobrado, devuelto o
-- retenido para cada comercio; el dinero está en la cuenta conectada del comercio
-- en Stripe, nunca en BeZhas. Nada de estas tablas autoriza a mover fondos.
--
-- Reglas que impone la base (no sólo el código):
--   · cada asiento suma cero por moneda y tiene al menos dos líneas (se comprueba
--     al hacer COMMIT, con triggers diferidos);
--   · líneas y asientos no se modifican ni se borran: un error se corrige con un
--     asiento de signo contrario;
--   · cada asiento tiene un source_ref único por organización: reprocesar un
--     webhook no duplica apuntes.
-- Convención de signo: amount_minor > 0 es debe, < 0 es haber.

CREATE TABLE IF NOT EXISTS bezpay_ledger_accounts (
    id               BIGSERIAL PRIMARY KEY,
    organization_id  UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
    code             VARCHAR(40) NOT NULL
                     CHECK (code IN ('psp_receivable', 'sales', 'platform_fee', 'psp_fees',
                                     'refunds', 'disputes', 'settled')),
    currency         CHAR(3) NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
    created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (organization_id, code, currency)
);

CREATE TABLE IF NOT EXISTS bezpay_journal_entries (
    id                 UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    organization_id    UUID NOT NULL REFERENCES organizations(id) ON DELETE RESTRICT,
    payment_intent_id  UUID REFERENCES bezpay_payment_intents(id) ON DELETE RESTRICT,
    entry_type         VARCHAR(30) NOT NULL
                       CHECK (entry_type IN ('payment_captured', 'refund', 'dispute_opened',
                                             'dispute_won', 'psp_fee', 'payout', 'adjustment')),
    source_ref         VARCHAR(255) NOT NULL,
    description        TEXT,
    occurred_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    created_at         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (organization_id, source_ref)
);
CREATE INDEX IF NOT EXISTS idx_bezpay_journal_entries_intent ON bezpay_journal_entries (payment_intent_id);
CREATE INDEX IF NOT EXISTS idx_bezpay_journal_entries_org_time ON bezpay_journal_entries (organization_id, occurred_at DESC);

CREATE TABLE IF NOT EXISTS bezpay_journal_lines (
    id            BIGSERIAL PRIMARY KEY,
    entry_id      UUID NOT NULL REFERENCES bezpay_journal_entries(id) ON DELETE RESTRICT,
    account_id    BIGINT NOT NULL REFERENCES bezpay_ledger_accounts(id) ON DELETE RESTRICT,
    currency      CHAR(3) NOT NULL,
    amount_minor  BIGINT NOT NULL CHECK (amount_minor <> 0),
    created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_bezpay_journal_lines_entry ON bezpay_journal_lines (entry_id);
CREATE INDEX IF NOT EXISTS idx_bezpay_journal_lines_account ON bezpay_journal_lines (account_id);

-- Inmutabilidad ----------------------------------------------------------------------
CREATE OR REPLACE FUNCTION bezpay_ledger_immutable() RETURNS trigger AS $$
BEGIN
    RAISE EXCEPTION 'BEZ-Pay: % de % no permitido; corregir con un asiento de signo contrario', TG_OP, TG_TABLE_NAME
        USING ERRCODE = 'integrity_constraint_violation';
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_bezpay_journal_lines_immutable ON bezpay_journal_lines;
CREATE TRIGGER trg_bezpay_journal_lines_immutable
    BEFORE UPDATE OR DELETE ON bezpay_journal_lines
    FOR EACH ROW EXECUTE FUNCTION bezpay_ledger_immutable();

DROP TRIGGER IF EXISTS trg_bezpay_journal_entries_immutable ON bezpay_journal_entries;
CREATE TRIGGER trg_bezpay_journal_entries_immutable
    BEFORE UPDATE OR DELETE ON bezpay_journal_entries
    FOR EACH ROW EXECUTE FUNCTION bezpay_ledger_immutable();

DROP TRIGGER IF EXISTS trg_bezpay_ledger_accounts_immutable ON bezpay_ledger_accounts;
CREATE TRIGGER trg_bezpay_ledger_accounts_immutable
    BEFORE UPDATE OR DELETE ON bezpay_ledger_accounts
    FOR EACH ROW EXECUTE FUNCTION bezpay_ledger_immutable();

-- Línea coherente con su cuenta y su asiento ---------------------------------------
CREATE OR REPLACE FUNCTION bezpay_journal_line_check() RETURNS trigger AS $$
DECLARE
    acc_org UUID; acc_cur CHAR(3); entry_org UUID;
BEGIN
    SELECT organization_id, currency INTO acc_org, acc_cur FROM bezpay_ledger_accounts WHERE id = NEW.account_id;
    SELECT organization_id INTO entry_org FROM bezpay_journal_entries WHERE id = NEW.entry_id;
    IF acc_cur IS DISTINCT FROM NEW.currency THEN
        RAISE EXCEPTION 'BEZ-Pay: la línea es en % y la cuenta en %', NEW.currency, acc_cur
            USING ERRCODE = 'check_violation';
    END IF;
    IF acc_org IS DISTINCT FROM entry_org THEN
        RAISE EXCEPTION 'BEZ-Pay: la cuenta no es de la organización del asiento'
            USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_bezpay_journal_line_check ON bezpay_journal_lines;
CREATE TRIGGER trg_bezpay_journal_line_check
    BEFORE INSERT ON bezpay_journal_lines
    FOR EACH ROW EXECUTE FUNCTION bezpay_journal_line_check();

-- Cuadre: al COMMIT, cada asiento tocado suma cero por moneda y tiene >= 2 líneas ---
CREATE OR REPLACE FUNCTION bezpay_journal_balance_check() RETURNS trigger AS $$
DECLARE
    eid UUID;
    bad_currency CHAR(3);
    n INT;
BEGIN
    -- IF y no CASE: plpgsql sólo resuelve el campo de NEW de la rama que se ejecuta.
    IF TG_TABLE_NAME = 'bezpay_journal_entries' THEN
        eid := NEW.id;
    ELSE
        eid := NEW.entry_id;
    END IF;
    SELECT COUNT(*) INTO n FROM bezpay_journal_lines WHERE entry_id = eid;
    IF n < 2 THEN
        RAISE EXCEPTION 'BEZ-Pay: el asiento % tiene % línea(s); mínimo 2', eid, n
            USING ERRCODE = 'check_violation';
    END IF;
    SELECT currency INTO bad_currency FROM bezpay_journal_lines
        WHERE entry_id = eid GROUP BY currency HAVING SUM(amount_minor) <> 0 LIMIT 1;
    IF bad_currency IS NOT NULL THEN
        RAISE EXCEPTION 'BEZ-Pay: el asiento % no cuadra en %', eid, bad_currency
            USING ERRCODE = 'check_violation';
    END IF;
    RETURN NULL;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_bezpay_journal_lines_balanced ON bezpay_journal_lines;
CREATE CONSTRAINT TRIGGER trg_bezpay_journal_lines_balanced
    AFTER INSERT ON bezpay_journal_lines
    DEFERRABLE INITIALLY DEFERRED
    FOR EACH ROW EXECUTE FUNCTION bezpay_journal_balance_check();

DROP TRIGGER IF EXISTS trg_bezpay_journal_entries_balanced ON bezpay_journal_entries;
CREATE CONSTRAINT TRIGGER trg_bezpay_journal_entries_balanced
    AFTER INSERT ON bezpay_journal_entries
    DEFERRABLE INITIALLY DEFERRED
    FOR EACH ROW EXECUTE FUNCTION bezpay_journal_balance_check();
