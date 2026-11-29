/**
 * BeZhas Universal Bridge - API Routes
 * Endpoints para integración con plataformas externas (Vinted, Amazon, Maersk, etc.)
 *
 * Estas rutas permiten que plataformas externas se sincronicen con BeZhas
 * siguiendo NUESTRO estándar (ellas se adaptan a nosotros)
 *
 * Persistencia: PostgreSQL (migración 029 y modelos en models/pg/Bridge*).
 *
 * SEGURIDAD (lo que cambió al migrar desde Mongo):
 *  - La clave sólo viaja en la cabecera X-API-Key (antes también en `?apiKey=`, que acaba en los logs de acceso y de los proxies).
 *  - Cada ruta exige el permiso de la clave que le corresponde (inventory, logistics, payments, orders). Antes `permissions` se
 *    guardaba pero no se comprobaba en ninguna ruta.
 *  - La plataforma sale de la propia clave. Antes la cabecera X-Platform-Name permitía a cualquier clave hacerse pasar por otra.
 *    Sólo una clave de plataforma `other` puede declarar la suya.
 *  - Si la clave tiene `ipWhitelist`, sólo se acepta desde esas IP.
 *  - Un envío pertenece a la clave que lo creó: otra clave no puede reescribirlo.
 *  - Los errores 500 no devuelven el mensaje interno.
 */

const express = require('express');
const crypto = require('crypto');
const router = express.Router();
const logger = require('../utils/logger');

// Modelos
const BridgeApiKey = require('../models/pg/BridgeApiKey');
const BridgeSyncedItem = require('../models/pg/BridgeSyncedItem');
const BridgeShipment = require('../models/pg/BridgeShipment');
const BridgeOrder = require('../models/pg/BridgeOrder');

// Rate limiting específico para Bridge API
const rateLimit = require('express-rate-limit');
const bridgeLimiter = rateLimit({
    windowMs: 1 * 60 * 1000, // 1 minuto
    max: 100, // 100 requests por minuto
    message: { error: 'Too many bridge requests, please try again later.' },
    standardHeaders: true,
    legacyHeaders: false,
});

const MAX_ITEMS_POR_SYNC = 500;
const MAX_EVENTOS_POR_ENVIO = 100;
const PLATAFORMAS_DE_PEDIDO = ['vinted', 'amazon', 'ebay']; // el enum bridge_platform de la tabla; el resto se guarda como 'other'
const ESTADOS_DE_ENVIO = ['pending', 'picked_up', 'in_transit', 'out_for_delivery', 'delivered', 'exception', 'cancelled'];

const esObjeto = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const numeroNoNegativo = (v) => typeof v === 'number' && Number.isFinite(v) && v >= 0;
const textoNoVacio = (v, max = 255) => typeof v === 'string' && v.trim().length > 0 && v.length <= max;

function falloInterno(res, error, contexto, titulo) {
    logger.error({ err: error, ...contexto }, `Bridge: ${titulo}`);
    return res.status(500).json({ success: false, error: titulo, message: 'Internal error' });
}

/** Cuenta la petición sin bloquear la respuesta ni romperla si falla el contador. */
function contar(req, ok, mensajeError = null) {
    if (!req.apiKey) return;
    BridgeApiKey.recordRequest(req.apiKey.id, ok, mensajeError).catch((err) => {
        logger.warn({ err: err.message }, 'Bridge: no se pudo contar la petición');
    });
}

// Middleware de validación de API Key
const validateApiKey = async (req, res, next) => {
    try {
        const apiKeyString = req.headers['x-api-key'];

        if (!apiKeyString) {
            return res.status(401).json({
                success: false,
                error: 'API key required',
                message: 'Include the X-API-Key header'
            });
        }

        // Validar formato
        if (!BridgeApiKey.isValidKeyFormat(apiKeyString)) {
            return res.status(401).json({
                success: false,
                error: 'Invalid API key format',
                message: 'API key must start with "bez_" and be at least 32 characters'
            });
        }

        // Buscar en base de datos (por hash: la clave no se guarda)
        const apiKey = await BridgeApiKey.findByKey(apiKeyString);

        if (!apiKey) {
            return res.status(401).json({
                success: false,
                error: 'Invalid API key',
                message: 'API key not found'
            });
        }

        // Verificar si está activa
        if (!apiKey.isActive()) {
            return res.status(403).json({
                success: false,
                error: 'API key inactive or expired',
                message: apiKey.isExpired() ? 'API key has expired' : 'API key is disabled'
            });
        }

        // Lista blanca de IP (opcional por clave)
        if (apiKey.ipWhitelist.length > 0 && !apiKey.ipWhitelist.includes(req.ip)) {
            logger.warn({ apiKeyId: apiKey.id, ip: req.ip }, 'Bridge: IP fuera de la lista blanca de la clave');
            return res.status(403).json({
                success: false,
                error: 'IP not allowed',
                message: 'This API key cannot be used from this IP address'
            });
        }

        // La plataforma la fija la clave. Sólo una clave `other` puede declarar la suya, y con un formato acotado.
        let plataforma = apiKey.platform;
        if (plataforma === 'other') {
            const declarada = String(req.headers['x-platform-name'] || '').toLowerCase();
            if (/^[a-z0-9_-]{2,30}$/.test(declarada)) plataforma = declarada;
        }

        req.apiKey = apiKey;
        req.externalPlatform = plataforma;

        next();
    } catch (error) {
        logger.error({ err: error }, 'Bridge: API key validation error');
        res.status(500).json({
            success: false,
            error: 'API key validation failed',
            message: 'Internal error'
        });
    }
};

/** Exige que la clave tenga el permiso indicado. Va después de validateApiKey. */
const requirePermission = (permiso) => (req, res, next) => {
    if (!req.apiKey?.hasPermission(permiso)) {
        return res.status(403).json({
            success: false,
            error: 'Permission denied',
            message: `This API key does not have the "${permiso}" permission`
        });
    }
    next();
};

/**
 * POST /api/v1/bridge/inventory/sync
 * Sincronizar inventario desde plataforma externa
 *
 * Body:
 * {
 *   "items": [
 *     {
 *       "externalId": "vinted_123456",
 *       "title": "Nike Air Max",
 *       "description": "Zapatillas usadas en buen estado",
 *       "price": 45.00,
 *       "currency": "EUR",
 *       "images": ["url1", "url2"],
 *       "category": "shoes",
 *       "condition": "used_good",
 *       "metadata": {
 *         "brand": "Nike",
 *         "size": "42",
 *         "color": "black"
 *       }
 *     }
 *   ]
 * }
 */
router.post('/inventory/sync', bridgeLimiter, validateApiKey, requirePermission('inventory'), async (req, res) => {
    try {
        const { items } = req.body;

        if (!items || !Array.isArray(items) || items.length === 0) {
            return res.status(400).json({
                success: false,
                error: 'Invalid request',
                message: 'items array is required and must not be empty'
            });
        }
        if (items.length > MAX_ITEMS_POR_SYNC) {
            return res.status(400).json({
                success: false,
                error: 'Too many items',
                message: `At most ${MAX_ITEMS_POR_SYNC} items per request`
            });
        }

        // Validar estructura de cada item
        const invalidItems = [];
        const validItems = [];

        items.forEach((item, index) => {
            const { externalId, title, price, currency } = item || {};

            if (!textoNoVacio(externalId, 200) || !textoNoVacio(title, 500) || !numeroNoNegativo(price) || !textoNoVacio(currency, 10)) {
                invalidItems.push({
                    index,
                    item: (item && item.externalId) || `item_${index}`,
                    error: 'Missing or invalid fields: externalId, title, price (number >= 0), currency'
                });
            } else {
                validItems.push(item);
            }
        });

        // Guardar items válidos (alta o actualización atómica por beZhasId)
        const savedItems = [];
        const saveErrors = [];

        for (const item of validItems) {
            try {
                const syncedItem = await BridgeSyncedItem.upsert({
                    beZhasId: `BEZ_${req.externalPlatform}_${item.externalId}`, // ID interno BeZhas
                    externalId: item.externalId,
                    platform: req.externalPlatform,
                    title: item.title,
                    description: typeof item.description === 'string' ? item.description : null,
                    price: { amount: item.price, currency: String(item.currency).toUpperCase() },
                    stock: item.stock,
                    metadata: {
                        ...(esObjeto(item.metadata) ? item.metadata : {}),
                        images: Array.isArray(item.images) ? item.images : [],
                        category: item.category,
                        condition: item.condition
                    },
                    apiKeyId: req.apiKey.id,
                    syncedBy: req.apiKey.userId
                });

                savedItems.push({
                    externalId: syncedItem.external_id,
                    beZhasId: syncedItem.bezhas_id,
                    _id: syncedItem.id
                });
            } catch (saveError) {
                logger.warn({ err: saveError.message, externalId: item.externalId }, 'Bridge: no se pudo guardar un ítem');
                saveErrors.push({
                    externalId: item.externalId,
                    error: 'Could not be saved'
                });
            }
        }

        contar(req, saveErrors.length === 0);

        logger.info({
            platform: req.externalPlatform,
            totalItems: items.length,
            validItems: validItems.length,
            savedItems: savedItems.length,
            invalidItems: invalidItems.length,
            saveErrors: saveErrors.length
        }, 'Bridge: Inventory sync request processed');

        res.status(200).json({
            success: true,
            message: 'Inventory sync completed',
            data: {
                processed: items.length,
                synced: savedItems.length,
                failed: invalidItems.length + saveErrors.length,
                invalidItems: invalidItems.length > 0 ? invalidItems : undefined,
                saveErrors: saveErrors.length > 0 ? saveErrors : undefined,
                syncedItems: savedItems
            }
        });

    } catch (error) {
        contar(req, false, error.message);
        return falloInterno(res, error, { platform: req.externalPlatform }, 'Inventory sync failed');
    }
});

/**
 * POST /api/v1/bridge/logistics/update
 * Actualizar estado de envío desde proveedor logístico
 *
 * Body:
 * {
 *   "trackingNumber": "MAERSK-123456789",
 *   "status": "in_transit",
 *   "location": {
 *     "city": "Rotterdam",
 *     "country": "Netherlands",
 *     "latitude": 51.9225,
 *     "longitude": 4.47917
 *   },
 *   "estimatedDelivery": "2026-01-10T14:00:00Z",
 *   "events": [
 *     {
 *       "timestamp": "2026-01-04T10:30:00Z",
 *       "status": "departed",
 *       "location": "Hamburg Port",
 *       "description": "Container departed from port"
 *     }
 *   ]
 * }
 */
router.post('/logistics/update', bridgeLimiter, validateApiKey, requirePermission('logistics'), async (req, res) => {
    try {
        const { trackingNumber, status, location, estimatedDelivery, events } = req.body;

        if (!textoNoVacio(trackingNumber, 100) || !status) {
            return res.status(400).json({
                success: false,
                error: 'Invalid request',
                message: 'trackingNumber and status are required'
            });
        }

        if (!ESTADOS_DE_ENVIO.includes(status)) {
            return res.status(400).json({
                success: false,
                error: 'Invalid status',
                message: `Status must be one of: ${ESTADOS_DE_ENVIO.join(', ')}`
            });
        }
        if (location !== undefined && location !== null && !esObjeto(location)) {
            return res.status(400).json({ success: false, error: 'Invalid location', message: 'location must be an object' });
        }
        if (estimatedDelivery && Number.isNaN(new Date(estimatedDelivery).getTime())) {
            return res.status(400).json({ success: false, error: 'Invalid estimatedDelivery', message: 'estimatedDelivery must be a date' });
        }
        if (events !== undefined && (!Array.isArray(events) || events.length > MAX_EVENTOS_POR_ENVIO || events.some((e) => !esObjeto(e)))) {
            return res.status(400).json({
                success: false,
                error: 'Invalid events',
                message: `events must be a list of at most ${MAX_EVENTOS_POR_ENVIO} objects`
            });
        }

        const { envio, conflicto } = await BridgeShipment.upsertStatus({
            trackingNumber: trackingNumber.toUpperCase(),
            carrier: req.externalPlatform,
            status,
            location,
            estimatedDelivery,
            events: events || [],
            apiKeyId: req.apiKey.id
        });

        if (conflicto) {
            contar(req, false, 'shipment owned by another key');
            return res.status(403).json({
                success: false,
                error: 'Shipment belongs to another API key',
                message: 'This tracking number was created by a different integration'
            });
        }

        // TODO: Notificar al comprador/vendedor vía WebSocket si está conectado
        // wss.notifyShipmentUpdate(trackingNumber, shipment);

        contar(req, true);

        logger.info({
            trackingNumber,
            status,
            provider: req.externalPlatform,
            shipmentId: envio.id
        }, 'Bridge: Logistics update processed');

        res.status(200).json({
            success: true,
            message: 'Shipment status updated',
            data: {
                trackingNumber: envio.tracking_number,
                status: envio.status,
                currentLocation: envio.current_location,
                estimatedDelivery: envio.estimated_delivery,
                updatedAt: envio.updated_at
            }
        });

    } catch (error) {
        contar(req, false, error.message);
        return falloInterno(res, error, { platform: req.externalPlatform }, 'Logistics update failed');
    }
});

/**
 * POST /api/v1/bridge/payments/webhook
 * Webhook para notificaciones de pagos (Stripe, PayPal, etc.)
 *
 * Body:
 * {
 *   "eventType": "payment.succeeded",
 *   "paymentId": "pi_1234567890",
 *   "orderId": "ORDER-123",
 *   "amount": 45.00,
 *   "currency": "EUR",
 *   "paymentMethod": "card",
 *   "customer": {
 *     "email": "buyer@example.com",
 *     "name": "John Doe"
 *   },
 *   "metadata": {
 *     "productId": "BEZ_vinted_123456",
 *     "platform": "vinted"
 *   }
 * }
 */
router.post('/payments/webhook', bridgeLimiter, validateApiKey, requirePermission('payments'), async (req, res) => {
    try {
        const { eventType, paymentId, orderId, amount, currency } = req.body;

        if (!eventType || !paymentId || !amount || !currency) {
            return res.status(400).json({
                success: false,
                error: 'Invalid request',
                message: 'eventType, paymentId, amount, and currency are required'
            });
        }

        const validEvents = [
            'payment.succeeded',
            'payment.failed',
            'payment.pending',
            'payment.refunded',
            'payment.cancelled'
        ];

        if (!validEvents.includes(eventType)) {
            return res.status(400).json({
                success: false,
                error: 'Invalid event type',
                message: `eventType must be one of: ${validEvents.join(', ')}`
            });
        }

        const receivedAt = new Date();

        // TODO: Procesar el pago según el tipo de evento. Hoy sólo se registra: el pedido NO se marca como pagado desde aquí.
        // if (eventType === 'payment.succeeded') {
        //     const pedido = await BridgeOrder.findByOrderId(orderId);
        //     if (pedido) await BridgeOrder.markPaid(pedido.id);
        //     // Liberar fondos del escrow, notificar vendedor, etc.
        // }

        logger.info({
            eventType,
            paymentId,
            orderId,
            amount,
            currency,
            provider: req.externalPlatform
        }, 'Bridge: Payment webhook processed');

        contar(req, true);

        res.status(200).json({
            success: true,
            message: 'Payment webhook processed',
            data: {
                paymentId,
                eventType,
                processedAt: receivedAt
            }
        });

    } catch (error) {
        contar(req, false, error.message);
        return falloInterno(res, error, { platform: req.externalPlatform }, 'Payment webhook processing failed');
    }
});

/**
 * POST /api/v1/bridge/orders/create
 * Crear orden desde plataforma externa
 *
 * Body:
 * {
 *   "externalOrderId": "VINTED-ORD-123456",
 *   "buyer": {
 *     "externalId": "vinted_buyer_789",
 *     "email": "buyer@example.com",
 *     "username": "johndoe"
 *   },
 *   "seller": {
 *     "externalId": "vinted_seller_456",
 *     "email": "seller@example.com",
 *     "username": "janedoe"
 *   },
 *   "items": [
 *     {
 *       "externalId": "vinted_123456",
 *       "title": "Nike Air Max",
 *       "quantity": 1,
 *       "price": 45.00,
 *       "currency": "EUR"
 *     }
 *   ],
 *   "shippingAddress": {
 *     "street": "123 Main St",
 *     "city": "Madrid",
 *     "postalCode": "28001",
 *     "country": "Spain"
 *   },
 *   "totalAmount": 50.00,
 *   "shippingCost": 5.00
 * }
 */
router.post('/orders/create', bridgeLimiter, validateApiKey, requirePermission('orders'), async (req, res) => {
    try {
        const { externalOrderId, buyer, seller, items, shippingAddress, totalAmount, shippingCost } = req.body;

        if (!textoNoVacio(externalOrderId) || !buyer || !seller || !items || !totalAmount) {
            return res.status(400).json({
                success: false,
                error: 'Invalid request',
                message: 'externalOrderId, buyer, seller, items, and totalAmount are required'
            });
        }

        if (!esObjeto(buyer) || !esObjeto(seller) || !textoNoVacio(buyer.externalId, 200) || !textoNoVacio(seller.externalId, 200)) {
            return res.status(400).json({
                success: false,
                error: 'Invalid parties',
                message: 'buyer and seller must be objects with an externalId'
            });
        }

        if (!Array.isArray(items) || items.length === 0 || items.length > MAX_ITEMS_POR_SYNC) {
            return res.status(400).json({
                success: false,
                error: 'Invalid items',
                message: 'items must be a non-empty array'
            });
        }
        const itemsValidos = items.every((i) => esObjeto(i) && textoNoVacio(i.externalId, 200) && textoNoVacio(i.title, 500)
            && Number.isInteger(i.quantity) && i.quantity >= 1 && numeroNoNegativo(i.price));
        if (!itemsValidos) {
            return res.status(400).json({
                success: false,
                error: 'Invalid items',
                message: 'each item needs externalId, title, quantity (integer >= 1) and price (number >= 0)'
            });
        }
        if (typeof totalAmount !== 'number' || !Number.isFinite(totalAmount) || totalAmount <= 0) {
            return res.status(400).json({ success: false, error: 'Invalid totalAmount', message: 'totalAmount must be a positive number' });
        }
        if (shippingCost !== undefined && !numeroNoNegativo(shippingCost)) {
            return res.status(400).json({ success: false, error: 'Invalid shippingCost', message: 'shippingCost must be a number >= 0' });
        }

        const plataformaPedido = PLATAFORMAS_DE_PEDIDO.includes(req.externalPlatform) ? req.externalPlatform : 'other';
        // El sufijo aleatorio evita que dos pedidos en el mismo milisegundo choquen con la restricción única.
        const beZhasOrderId = `BEZ_ORD_${req.externalPlatform}_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
        const moneda = String(items[0].currency || 'EUR').toUpperCase().slice(0, 10);

        const savedOrder = await BridgeOrder.create({
            beZhasOrderId,
            externalOrderId,
            platform: plataformaPedido,
            buyer: {
                ...buyer,
                beZhasId: `BEZ_USER_${req.externalPlatform}_${buyer.externalId}`
            },
            seller: {
                ...seller,
                beZhasId: `BEZ_USER_${req.externalPlatform}_${seller.externalId}`
            },
            items: items.map(item => ({
                ...item,
                beZhasId: `BEZ_${req.externalPlatform}_${item.externalId}`,
                currency: item.currency || 'EUR'
            })),
            shippingAddress: esObjeto(shippingAddress) ? shippingAddress : {},
            totalAmount,
            shippingCost: shippingCost || 0,
            currency: moneda,
            status: 'pending',
            paymentStatus: 'pending',
            apiKey: req.apiKey.id,
            escrowStatus: 'pending'
        });

        // TODO: Crear escrow para la transacción
        // const escrow = await createEscrow({
        //     orderId: beZhasOrderId,
        //     amount: totalAmount,
        //     buyer: buyer beZhasId,
        //     seller: seller beZhasId
        // });

        contar(req, true);

        logger.info({
            beZhasOrderId,
            externalOrderId,
            platform: req.externalPlatform,
            totalAmount,
            orderId: savedOrder.id
        }, 'Bridge: Order created');

        res.status(201).json({
            success: true,
            message: 'Order created successfully',
            data: {
                beZhasOrderId: savedOrder.bezhas_order_id,
                externalOrderId: savedOrder.external_order_id,
                status: savedOrder.status,
                paymentStatus: savedOrder.payment_status,
                escrowStatus: savedOrder.escrow_status,
                totalAmount: Number(savedOrder.total_amount) + Number(savedOrder.shipping_cost || 0),
                currency: savedOrder.currency,
                createdAt: savedOrder.created_at
            }
        });

    } catch (error) {
        // 23505 = violación de la restricción única (plataforma, pedido externo): el pedido ya existe.
        if (error.code === '23505') {
            contar(req, false, 'duplicate order');
            return res.status(409).json({
                success: false,
                error: 'Order already exists',
                message: 'An order with this externalOrderId was already created for this platform'
            });
        }
        contar(req, false, error.message);
        return falloInterno(res, error, { platform: req.externalPlatform }, 'Order creation failed');
    }
});

/**
 * GET /api/v1/bridge/status
 * Health check del Bridge API
 */
router.get('/status', (req, res) => {
    res.status(200).json({
        success: true,
        service: 'BeZhas Universal Bridge',
        version: '1.0.0',
        status: 'operational',
        endpoints: {
            inventorySync: 'POST /api/v1/bridge/inventory/sync',
            logisticsUpdate: 'POST /api/v1/bridge/logistics/update',
            paymentWebhook: 'POST /api/v1/bridge/payments/webhook',
            orderCreate: 'POST /api/v1/bridge/orders/create'
        },
        documentation: 'https://docs.bezhas.com/bridge-api',
        timestamp: new Date()
    });
});

/**
 * GET /api/v1/bridge/platforms
 * Lista de plataformas soportadas
 */
router.get('/platforms', (req, res) => {
    res.status(200).json({
        success: true,
        platforms: [
            {
                name: 'vinted',
                displayName: 'Vinted',
                category: 'marketplace',
                supported: true,
                features: ['inventory', 'orders', 'payments']
            },
            {
                name: 'amazon',
                displayName: 'Amazon Marketplace',
                category: 'marketplace',
                supported: true,
                features: ['inventory', 'orders', 'payments', 'logistics']
            },
            {
                name: 'ebay',
                displayName: 'eBay',
                category: 'marketplace',
                supported: true,
                features: ['inventory', 'orders', 'payments']
            },
            {
                name: 'maersk',
                displayName: 'Maersk Line',
                category: 'logistics',
                supported: true,
                features: ['logistics', 'tracking']
            },
            {
                name: 'fedex',
                displayName: 'FedEx',
                category: 'logistics',
                supported: true,
                features: ['logistics', 'tracking']
            },
            {
                name: 'dhl',
                displayName: 'DHL',
                category: 'logistics',
                supported: true,
                features: ['logistics', 'tracking']
            },
            {
                name: 'stripe',
                displayName: 'Stripe',
                category: 'payment',
                supported: true,
                features: ['payments', 'webhooks']
            },
            {
                name: 'paypal',
                displayName: 'PayPal',
                category: 'payment',
                supported: true,
                features: ['payments', 'webhooks']
            }
        ],
        totalPlatforms: 8,
        timestamp: new Date()
    });
});

module.exports = router;
