/**
 * Script para crear una API Key de prueba para el Bridge (Postgres, migración 029).
 *
 * La clave NO se guarda en la base (sólo su hash): se imprime aquí una única vez. Sólo para desarrollo local.
 * Uso:  node scripts/createTestApiKey.js
 */

require('dotenv').config();
const BridgeApiKey = require('../models/pg/BridgeApiKey');
const User = require('../models/pg/User');
const pool = require('../db/pool');

async function createTestApiKey() {
    try {
        // Buscar un usuario admin
        const adminUser = await User.findOne({ role: 'admin' });
        if (!adminUser) {
            console.error('❌ No se encontró un usuario admin');
            process.exit(1);
        }
        console.log(`✅ Usuario admin encontrado: ${adminUser.username} (${adminUser._id})`);

        const { record: apiKey, key } = await BridgeApiKey.create({
            name: 'Test Bridge API Key',
            description: 'API key de prueba para testing del Bridge Universal',
            userId: adminUser._id,
            platform: 'other',
            permissions: {
                inventory: true,
                logistics: true,
                payments: true,
                orders: true
            },
            rateLimit: {
                requestsPerMinute: 100,
                requestsPerDay: 10000
            }
        });

        console.log('✅ API Key creada exitosamente!');
        console.log('');
        console.log('===== DETALLES DE LA API KEY =====');
        console.log(`ID: ${apiKey._id}`);
        console.log(`Name: ${apiKey.name}`);
        console.log(`Key: ${key}`);
        console.log(`Platform: ${apiKey.platform}`);
        console.log(`User: ${adminUser.username}`);
        console.log(`Permissions: ${JSON.stringify(apiKey.permissions)}`);
        console.log(`Rate Limit: ${apiKey.rateLimit.requestsPerMinute}/min, ${apiKey.rateLimit.requestsPerDay}/día`);
        console.log('==================================');
        console.log('');
        console.log('💡 Esta es la única vez que se ve completa. Úsala en la cabecera:');
        console.log(`   X-API-Key: ${key}`);
        console.log('');

        process.exit(0);
    } catch (error) {
        console.error('❌ Error:', error.message);
        process.exit(1);
    } finally {
        await pool.end?.().catch(() => {});
    }
}

createTestApiKey();
