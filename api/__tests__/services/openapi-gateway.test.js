/**
 * OpenAPI del Gateway (fase 3): generado del catálogo MCP, sin herramientas olvidadas
 * ni scopes inventados, y con OAuth 2.1 (solo authorization_code + PKCE S256).
 */
const { documento } = require('../../services/openapi/gateway');
const { TOOLS } = require('../../config/mcp-tools');
const { SCOPES_MAXIMOS } = require('../../services/oauthConsent');

describe('OpenAPI del Gateway', () => {
    const d = documento({ servidor: 'https://api.example', issuer: 'https://api.example' });

    it('es OpenAPI 3.1 y todas las referencias internas existen', () => {
        expect(d.openapi).toBe('3.1.0');
        const refs = [...JSON.stringify(d).matchAll(/"\$ref":"#\/components\/(\w+)\/([\w]+)"/g)];
        expect(refs.length).toBeGreaterThan(0);
        for (const [, grupo, nombre] of refs) expect(d.components[grupo][nombre]).toBeDefined();
        const esquemas = new Set(Object.keys(d.components.securitySchemes));
        const usados = JSON.stringify(Object.values(d.paths)).match(/"(ApiKey|OAuth2|BearerJwt)"/g) || [];
        for (const u of usados) expect(esquemas.has(u.replace(/"/g, ''))).toBe(true);
    });

    it('incluye cada herramienta MCP con su scope, plan y esquema', () => {
        const tools = d['x-mcp-tools'];
        expect(tools.map((t) => t.name).sort()).toEqual(TOOLS.map((t) => t.name).sort());
        for (const t of tools) {
            expect(t.scope).toBeTruthy();
            expect(t.planMinimo).toBeTruthy();
            expect(t.firma).toBe(false);
            expect(t.inputSchema.type).toBe('object');
            expect(d.components.schemas[`mcp_${t.name}_input`]).toEqual(t.inputSchema);
        }
    });

    it('los esquemas de entrada rechazan campos no declarados', () => {
        const conArgs = d['x-mcp-tools'].filter((t) => Object.keys(t.inputSchema.properties || {}).length);
        expect(conArgs.length).toBeGreaterThan(0);
        for (const t of conArgs) expect(t.inputSchema.additionalProperties).toBe(false);
    });

    it('OAuth 2.1: solo authorization_code y los scopes del servidor de autorización', () => {
        const oauth = d.components.securitySchemes.OAuth2;
        expect(Object.keys(oauth.flows)).toEqual(['authorizationCode']);
        expect(Object.keys(oauth.flows.authorizationCode.scopes)).toEqual(SCOPES_MAXIMOS);
        expect(oauth.description).toMatch(/PKCE S256/);
    });

    it('la escritura en el ERP exige Idempotency-Key y la verificación pública no exige credencial', () => {
        const esc = d.paths['/api/erp/connections/{id}/documents/{tipo}'].post;
        expect(esc.parameters.find((p) => p.name === 'Idempotency-Key').required).toBe(true);
        expect(d.paths['/api/public/erp-anchor/verify'].post.security).toEqual([]);
    });
});
