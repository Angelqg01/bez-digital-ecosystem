'use strict';

/**
 * services/openapi/gateway.js — OpenAPI 3.1 de la superficie de integración (fase 3).
 *
 * Una sola fuente de verdad: las herramientas MCP salen de config/mcp-tools.js (nombre,
 * scope, plan, nivel de riesgo y esquema de entrada zod → JSON Schema) y los scopes OAuth
 * de services/oauthConsent.js. Si se añade una herramienta, aparece aquí sin tocar nada.
 * Las rutas REST se describen a mano: son pocas y estables.
 *
 * El MCP es JSON-RPC sobre un único POST; cada herramienta va en `x-mcp-tools` con su
 * esquema, y también en components.schemas para que los generadores de clientes la vean.
 */

const { z } = require('zod');
const { TOOLS } = require('../../config/mcp-tools');
const { SCOPES_MAXIMOS } = require('../oauthConsent');

const VERSION = '1.0.0';

const DESCRIPCION_SCOPES = {
    token: 'Token BEZ, precios y DEX (lectura y preparación sin firma)',
    contracts: 'Red, contratos, RWA y conectores ERP',
    wallet: 'Saldos y preparación de transacciones de la wallet (nunca firma)',
    'bezpay.read': 'BEZ-Pay: lectura (solo api-key)',
    'bezpay.prepare': 'BEZ-Pay: borradores que aprueba una persona (solo api-key)',
};

function esquemaDeEntrada(tool) {
    if (!tool.inputSchema) return { type: 'object', properties: {}, additionalProperties: false };
    try {
        const s = z.toJSONSchema(z.object(tool.inputSchema).strict(), { unrepresentable: 'any' });
        delete s.$schema;
        return s;
    } catch {
        return { type: 'object', description: 'Esquema no representable en JSON Schema; ver tools/list del MCP.' };
    }
}

function herramientas() {
    return TOOLS.map((t) => ({
        name: t.name,
        title: t.title || t.name,
        description: t.description,
        scope: t.scope,
        planMinimo: t.planMinimo,
        nivelRiesgo: t.nivelRiesgo ?? 0,
        // Ninguna herramienta firma ni envía: las de nivel ≥ 1 preparan algo que aprueba una persona.
        firma: false,
        inputSchema: esquemaDeEntrada(t),
    }));
}

const err = (descripcion) => ({
    description: descripcion,
    content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } },
});

function documento({ servidor = process.env.PUBLIC_API_URL || 'https://api.bezhas.com', issuer = process.env.OAUTH_ISSUER || servidor } = {}) {
    const tools = herramientas();
    const scopesOAuth = Object.fromEntries(SCOPES_MAXIMOS.map((s) => [s, DESCRIPCION_SCOPES[s] || s]));
    const scopesApiKey = [...new Set(tools.map((t) => t.scope))];
    const schemas = {
        Error: { type: 'object', required: ['error'], properties: { error: { type: 'string' }, code: { type: 'string' } } },
        JsonRpcRequest: {
            type: 'object', required: ['jsonrpc', 'method'],
            properties: {
                jsonrpc: { const: '2.0' }, id: { type: ['string', 'integer'] },
                method: { enum: ['initialize', 'tools/list', 'tools/call', 'notifications/initialized'] },
                params: { type: 'object' },
            },
        },
        ErpAnclaje: {
            type: 'object',
            properties: {
                leafId: { type: 'string', format: 'uuid' },
                tipo: { type: 'string' },
                docRef: { type: 'string' },
                leaf: { type: 'string', pattern: '^0x[0-9a-f]{64}$' },
                salt: { type: 'string', pattern: '^0x[0-9a-f]{64}$', description: 'Guárdala: sin ella no se puede demostrar el documento.' },
                estado: { enum: ['pendiente', 'en_lote'] },
                reutilizada: { type: 'boolean' },
            },
        },
        VerificacionPublica: {
            type: 'object', required: ['leaf', 'proof'],
            properties: {
                leaf: { type: 'string', pattern: '^0x[0-9a-f]{64}$' },
                proof: { type: 'array', maxItems: 32, items: { type: 'string', pattern: '^0x[0-9a-f]{64}$' } },
            },
        },
        WebhookEntrega: {
            type: 'object',
            description: 'Cuerpo de una entrega. Verificar X-BeZhas-Signature-V2 = v1=hex(HMAC-SHA256(secret, `${X-BeZhas-Timestamp}.${cuerpo}`)) con tolerancia de 300 s.',
            properties: { event: { type: 'string' }, data: { type: 'object' }, createdAt: { type: 'string', format: 'date-time' }, deliveryId: { type: 'integer' } },
        },
    };
    for (const t of tools) schemas[`mcp_${t.name}_input`] = t.inputSchema;

    const apiKey = [{ ApiKey: [] }];
    return {
        openapi: '3.1.0',
        info: {
            title: 'BeZhas Gateway, MCP y ERP',
            version: VERSION,
            description: 'Superficie de integración de BeZhas. Las herramientas MCP nunca firman ni mueven fondos: '
                + 'las de nivel de riesgo ≥ 1 devuelven una preparación que aprueba una persona. '
                + 'Generado desde config/mcp-tools.js.',
        },
        servers: [{ url: servidor }],
        components: {
            securitySchemes: {
                BearerJwt: { type: 'http', scheme: 'bearer', bearerFormat: 'JWT', description: 'Sesión de usuario del panel' },
                ApiKey: { type: 'apiKey', in: 'header', name: 'X-API-Key', description: `Scopes por api-key: ${scopesApiKey.join(', ')}` },
                OAuth2: {
                    type: 'oauth2',
                    description: 'OAuth 2.1: solo authorization_code con PKCE S256; sin implicit ni plain. Refresh con rotación.',
                    flows: {
                        authorizationCode: {
                            authorizationUrl: `${issuer}/oauth/authorize`,
                            tokenUrl: `${issuer}/oauth/token`,
                            refreshUrl: `${issuer}/oauth/token`,
                            scopes: scopesOAuth,
                        },
                    },
                },
            },
            schemas,
        },
        paths: {
            '/api/mcp': {
                post: {
                    summary: 'MCP (JSON-RPC 2.0, Streamable HTTP)',
                    description: 'tools/list devuelve solo las herramientas que permiten el scope y el plan de la credencial. Ver x-mcp-tools.',
                    security: [{ ApiKey: [] }, { OAuth2: SCOPES_MAXIMOS }],
                    requestBody: { required: true, content: { 'application/json': { schema: { $ref: '#/components/schemas/JsonRpcRequest' } } } },
                    responses: { 200: { description: 'Respuesta JSON-RPC' }, 401: err('Sin credencial'), 429: err('Límite de llamadas') },
                },
            },
            '/api/erp/connections/{id}/documents/{tipo}': {
                post: {
                    summary: 'Escribir un documento en el ERP del cliente',
                    security: apiKey,
                    parameters: [
                        { name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } },
                        { name: 'tipo', in: 'path', required: true, schema: { type: 'string' } },
                        { name: 'Idempotency-Key', in: 'header', required: true, schema: { type: 'string', maxLength: 200 }, description: 'Obligatoria: un reintento con la misma clave no duplica el documento.' },
                    ],
                    responses: { 201: { description: 'Escrito' }, 200: { description: 'Reintento: ya estaba escrito' }, 400: err('Falta Idempotency-Key'), 409: err('Clave reutilizada con otro contenido'), 429: err('Límite de llamadas al ERP') },
                },
            },
            '/api/erp/connections/{id}/anchor/{tipo}/{docId}': {
                post: {
                    summary: 'Registrar la prueba de existencia de un documento ERP',
                    description: 'Hoja = sha256(0x00 ‖ sal ‖ documento canónico). En Polygon solo va la raíz del lote. Idempotente por contenido.',
                    security: apiKey,
                    parameters: ['id', 'tipo', 'docId'].map((n) => ({ name: n, in: 'path', required: true, schema: { type: 'string' } })),
                    responses: {
                        201: { description: 'Registrado', content: { 'application/json': { schema: { type: 'object', properties: { anclaje: { $ref: '#/components/schemas/ErpAnclaje' } } } } } },
                        200: { description: 'El mismo documento ya estaba registrado' },
                        404: err('Conexión o documento no encontrado'),
                    },
                },
            },
            '/api/erp/anchor/leaves/{leafId}': {
                get: {
                    summary: 'Prueba de inclusión y transacción de anclaje',
                    security: apiKey,
                    parameters: [{ name: 'leafId', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } }],
                    responses: { 200: { description: 'Prueba' }, 404: err('No encontrada') },
                },
            },
            '/api/public/erp-anchor/verify': {
                post: {
                    summary: 'Verificación pública sin datos personales',
                    description: 'Recibe solo hoja y prueba. No devuelve cliente, tipo ni referencia del documento.',
                    security: [],
                    requestBody: { required: true, content: { 'application/json': { schema: { $ref: '#/components/schemas/VerificacionPublica' } } } },
                    responses: { 200: { description: 'Resultado' }, 400: err('Entrada mal formada'), 429: err('Límite de verificaciones') },
                },
            },
            '/api/organizations/{orgId}/gas-tank/reconciliation': {
                get: {
                    summary: 'Conciliación de euros cobrados con gas patrocinado',
                    description: 'Sesión de usuario con rol owner, admin, financial o auditor.',
                    security: [{ BearerJwt: [] }],
                    parameters: [
                        { name: 'orgId', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } },
                        { name: 'desde', in: 'query', schema: { type: 'string', format: 'date-time' } },
                        { name: 'hasta', in: 'query', schema: { type: 'string', format: 'date-time' } },
                    ],
                    responses: { 200: { description: 'Informe' }, 400: err('Rango no válido') },
                },
            },
            '/api/gateway/v1/webhooks/register': {
                post: {
                    summary: 'Registrar un webhook firmado',
                    security: apiKey,
                    responses: { 200: { description: 'Secreto (se muestra una vez) y formato de firma V2' } },
                },
            },
        },
        webhooks: {
            'payment.settled': {
                post: {
                    summary: 'Entrega de un evento',
                    parameters: [
                        { name: 'X-BeZhas-Timestamp', in: 'header', required: true, schema: { type: 'string' } },
                        { name: 'X-BeZhas-Signature-V2', in: 'header', required: true, schema: { type: 'string' } },
                        { name: 'X-BeZhas-Delivery', in: 'header', required: true, schema: { type: 'string' }, description: 'Descartar repetidos' },
                    ],
                    requestBody: { content: { 'application/json': { schema: { $ref: '#/components/schemas/WebhookEntrega' } } } },
                    responses: { 200: { description: 'Recibido' } },
                },
            },
        },
        'x-mcp-tools': tools,
    };
}

module.exports = { documento, herramientas, VERSION };
