'use strict';

/**
 * Guardado de ítems sincronizados por los adaptadores (Vinted, Airbnb…) en `bridge_synced_items`.
 *
 * Reemplaza al `BridgeSyncedItem.findOneAndUpdate(…, { upsert: true })` de Mongoose, que los modelos pg no tienen: el alta o la
 * actualización es un solo INSERT … ON CONFLICT por `bezhas_id` (BEZ_<plataforma>_<idExterno>).
 */
const BridgeSyncedItem = require('../../models/pg/BridgeSyncedItem');

async function guardarItemSincronizado(platform, externalId, transformado) {
    const t = transformado || {};
    return BridgeSyncedItem.upsert({
        beZhasId: `BEZ_${platform}_${externalId}`,
        externalId: String(externalId),
        platform,
        title: t.title || `${platform} ${externalId}`,
        description: t.description,
        price: { amount: Number.isFinite(t.price) ? t.price : null, currency: t.currency || 'EUR' },
        metadata: {
            ...(t.metadata || {}),
            images: t.images || [],
            category: t.category,
            condition: t.condition,
            originalData: t.originalData
        }
    });
}

module.exports = { guardarItemSincronizado };
