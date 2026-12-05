'use strict';

/**
 * emission/guardianSigner — firmante de transacciones del guardián de BEZEmissionController sobre KMS.
 *
 * La clave nace y vive en Google Cloud KMS (EC_SIGN_SECP256K1_SHA256, HSM): al proceso solo llegan firmas.
 * Solo firma llamadas a `pause()` y `cancel(id)` del controlador configurado: cualquier otra transacción
 * se rechaza aquí, aunque la pida código de la propia API.
 */

const { ethers } = require('ethers');
const { createKmsSigner } = require('../gasTank/kmsSigner');
const { iface } = require('./state');

const PERMITIDAS = new Set([iface.getFunction('pause').selector, iface.getFunction('cancel').selector]);

class GuardianSigner extends ethers.AbstractSigner {
    constructor({ kms, controller }, provider = null) {
        super(provider);
        this.kms = kms;
        this.controller = ethers.getAddress(controller);
    }

    connect(provider) { return new GuardianSigner({ kms: this.kms, controller: this.controller }, provider); }

    getAddress() { return this.kms.getAddress(); }

    async signTransaction(req) {
        // AbstractSigner.sendTransaction entrega un ethers.Transaction; una llamada directa, un objeto plano.
        let t; let from = null;
        if (req instanceof ethers.Transaction) {
            t = req.clone();
            from = req.from;
        } else {
            const tx = await ethers.resolveProperties(req);
            from = tx.from || null;
            const { from: _f, ...resto } = tx;
            if (resto.to) resto.to = await ethers.resolveAddress(resto.to, this.provider);
            t = ethers.Transaction.from(resto);
        }
        const to = t.to ? ethers.getAddress(t.to) : null;
        if (to !== this.controller || !PERMITIDAS.has(t.data.slice(0, 10).toLowerCase()) || t.value !== 0n) {
            throw Object.assign(new Error('El guardián solo firma pause() o cancel(id) del controlador de emisión'), { code: 'GUARDIAN_TX_NO_PERMITIDA' });
        }
        if (from && ethers.getAddress(from) !== ethers.getAddress(await this.getAddress())) {
            throw Object.assign(new Error('Remitente distinto del guardián'), { code: 'GUARDIAN_TX_NO_PERMITIDA' });
        }
        t.signature = await this.kms.signDigest(t.unsignedHash);
        return t.serialized;
    }

    async signMessage() { throw Object.assign(new Error('El guardián no firma mensajes'), { code: 'GUARDIAN_TX_NO_PERMITIDA' }); }

    async signTypedData() { throw Object.assign(new Error('El guardián no firma datos tipados'), { code: 'GUARDIAN_TX_NO_PERMITIDA' }); }
}

/** Firmante a partir de la configuración. `kms` se inyecta en las pruebas. */
function crearFirmante({ cfg, provider, kms = null }) {
    if (!cfg.controller || !cfg.kmsKey) {
        throw Object.assign(new Error('El guardián no está configurado (EMISSION_CONTROLLER_ADDRESS y EMISSION_GUARDIAN_KMS_KEY)'), { code: 'GUARDIAN_NO_CONFIGURADO', status: 503 });
    }
    return new GuardianSigner({ kms: kms || createKmsSigner({ keyVersion: cfg.kmsKey }), controller: cfg.controller }, provider);
}

module.exports = { GuardianSigner, crearFirmante };
