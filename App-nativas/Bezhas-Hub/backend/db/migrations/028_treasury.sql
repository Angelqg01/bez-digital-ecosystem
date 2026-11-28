-- Migration 028: tesorería (antes, `TreasuryConfig` y `WithdrawalRequest`, modelos de Mongoose definidos DENTRO de routes/treasury.routes.js).
--
-- Cambios de fondo respecto a Mongo, todos de seguridad:
--  * Firmantes y firmas son filas propias. Cada firma es una firma EIP-191 verificada (la recupera el servidor) de un firmante autorizado;
--    UNIQUE (retirada, firmante) impide firmar dos veces y la aprobación se calcula contando firmas distintas.
--  * La cuenta bancaria se guarda CIFRADA (AES-256-GCM, services/treasuryVault.js): antes se guardaba en claro con un comentario que decía «encrypted».
--  * El registro de auditoría es de SÓLO AÑADIR: un trigger impide modificar o borrar filas (antes era un array dentro del documento de configuración,
--    que cualquier PUT /config podía reescribir) y no guarda los datos bancarios.
--  * Un mismo hash de transacción sólo puede cerrar UNA retirada.
-- Revertir: DROP TABLE treasury_audit_log, treasury_withdrawal_signatures, treasury_withdrawals, treasury_signers, treasury_config;

-- Una sola fila de configuración (id = 1).
CREATE TABLE IF NOT EXISTS treasury_config (
    id SMALLINT PRIMARY KEY DEFAULT 1 CHECK (id = 1),
    treasury_wallet_address VARCHAR(42) CHECK (treasury_wallet_address ~ '^0x[0-9a-fA-F]{40}$'),
    bank_account_encrypted TEXT,                                  -- JSON cifrado: accountName, accountNumber, bankName, swiftCode, iban, routingNumber, country
    payment_processors JSONB NOT NULL DEFAULT '{"stripe": {"enabled": false}, "paypal": {"enabled": false}}'::jsonb,
    daily_eth_limit NUMERIC(20, 8) NOT NULL DEFAULT 10 CHECK (daily_eth_limit > 0),
    monthly_eth_limit NUMERIC(20, 8) NOT NULL DEFAULT 100 CHECK (monthly_eth_limit > 0),
    require_multisig BOOLEAN NOT NULL DEFAULT TRUE,
    min_signatures SMALLINT NOT NULL DEFAULT 2 CHECK (min_signatures >= 1),
    updated_by VARCHAR(255),
    created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
    -- Con multifirma exigida hacen falta al menos dos firmas distintas.
    CONSTRAINT treasury_multisig_min CHECK (NOT require_multisig OR min_signatures >= 2)
);

CREATE TABLE IF NOT EXISTS treasury_signers (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    address VARCHAR(42) NOT NULL CHECK (address ~ '^0x[0-9a-fA-F]{40}$'),
    name VARCHAR(255),
    email VARCHAR(320),
    role VARCHAR(10) NOT NULL CHECK (role IN ('admin', 'treasurer', 'operator')),
    active BOOLEAN NOT NULL DEFAULT TRUE,
    added_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_treasury_signers_address ON treasury_signers (LOWER(address));

CREATE TABLE IF NOT EXISTS treasury_withdrawals (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    amount NUMERIC(36, 18) NOT NULL CHECK (amount > 0),
    currency VARCHAR(3) NOT NULL CHECK (currency IN ('ETH', 'BEZ', 'USD')),
    destination_type VARCHAR(6) NOT NULL CHECK (destination_type IN ('wallet', 'bank')),
    destination_address VARCHAR(42) CHECK (destination_address ~ '^0x[0-9a-fA-F]{40}$'),
    destination_bank_encrypted TEXT,                              -- datos bancarios del destino, cifrados
    requested_by VARCHAR(255) NOT NULL,                           -- identidad del administrador que la creó
    reason TEXT NOT NULL,
    status VARCHAR(10) NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected', 'completed', 'failed')),
    required_signatures SMALLINT NOT NULL CHECK (required_signatures >= 1),
    tx_hash VARCHAR(255),                                         -- hash en cadena (ETH/BEZ) o referencia bancaria (USD)
    completed_at TIMESTAMP WITH TIME ZONE,
    notes TEXT,
    created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT treasury_withdrawal_destination CHECK (
        (destination_type = 'wallet' AND destination_address IS NOT NULL) OR
        (destination_type = 'bank' AND destination_bank_encrypted IS NOT NULL)
    ),
    CONSTRAINT treasury_withdrawal_completed CHECK (status <> 'completed' OR (tx_hash IS NOT NULL AND completed_at IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS idx_treasury_withdrawals_status ON treasury_withdrawals (status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_treasury_withdrawals_created ON treasury_withdrawals (created_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS uq_treasury_withdrawals_tx ON treasury_withdrawals (LOWER(tx_hash)) WHERE tx_hash IS NOT NULL;

CREATE TABLE IF NOT EXISTS treasury_withdrawal_signatures (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    withdrawal_id UUID NOT NULL REFERENCES treasury_withdrawals(id) ON DELETE CASCADE,
    signer_address VARCHAR(42) NOT NULL CHECK (signer_address ~ '^0x[0-9a-fA-F]{40}$'),
    signature TEXT NOT NULL,
    signed_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_treasury_signature_signer ON treasury_withdrawal_signatures (withdrawal_id, LOWER(signer_address));

-- Auditoría de sólo añadir.
CREATE TABLE IF NOT EXISTS treasury_audit_log (
    id BIGSERIAL PRIMARY KEY,
    action VARCHAR(64) NOT NULL,
    performed_by VARCHAR(255) NOT NULL,
    details JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_treasury_audit_created ON treasury_audit_log (created_at DESC);

CREATE OR REPLACE FUNCTION treasury_audit_inmutable() RETURNS trigger AS $$
BEGIN
    RAISE EXCEPTION 'treasury_audit_log es de sólo añadir: no se puede modificar ni borrar';
END;
$$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS treasury_audit_no_update ON treasury_audit_log;
CREATE TRIGGER treasury_audit_no_update BEFORE UPDATE OR DELETE ON treasury_audit_log FOR EACH ROW EXECUTE FUNCTION treasury_audit_inmutable();
DROP TRIGGER IF EXISTS treasury_audit_no_truncate ON treasury_audit_log;
CREATE TRIGGER treasury_audit_no_truncate BEFORE TRUNCATE ON treasury_audit_log FOR EACH STATEMENT EXECUTE FUNCTION treasury_audit_inmutable();
