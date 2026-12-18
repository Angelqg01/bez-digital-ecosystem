# Fase 3 — Integraciones

Fecha: 2026-12-05. Rama `feat/fase0-contencion`. Sin commit, sin push, sin despliegues y sin transacciones.
Base de datos: solo un Postgres desechable local (`bezhas-pg-f3`). Cadena: ninguna llamada.
Fases anteriores: `FASE0_CONTENCION.md`, `FASE1_ESTADO_REAL.md`, `FASE2_CONTRATOS_Y_TOKEN.md`.

> El repositorio de GitHub es **público** (F0-10). No subir este documento mientras lo sea.

## Estado por punto de la fase

| Punto | Antes de F3 | Estado ahora | Dónde |
|---|---|---|---|
| OpenAPI | No había | HECHO: OpenAPI 3.1 generado; las herramientas MCP salen de `config/mcp-tools.js` | `api/services/openapi/gateway.js`, `GET /api/openapi.json` |
| OAuth 2.1 + PKCE | Ya existía (solo S256, sin implicit, refresh con rotación) | VERIFICADO en código; sin cambios | `services/oauthConsent.js` |
| Scopes por herramienta | Ya existía | VERIFICADO; publicado en OpenAPI (`x-mcp-tools`) | `config/mcp-tools.js` |
| Idempotencia | Ya existía en escrituras ERP (`Idempotency-Key` obligatoria) | VERIFICADO; el anclaje ERP es idempotente por contenido | `routes/erp.js` |
| Webhooks firmados | HMAC sin marca de tiempo: un tercero que capturase una entrega podía repetirla | HECHO: firma V2 `v1=hex(HMAC(secret, ts + "." + cuerpo))` con tolerancia de 300 s; se mantiene la cabecera antigua | `services/paymentWebhooks.js` |
| Límites | Ya existían (MCP y ERP) | VERIFICADO; nuevo límite en la verificación pública (30/min) | `routes/erp-anchor-public.js` |
| Auditoría MCP | Solo telemetría de producto | HECHO: tabla `mcp_tool_audit` de solo inserción (UPDATE, DELETE y TRUNCATE rechazados); de los argumentos solo se guarda su sha256 | `services/mcpAudit.js`, migración 089 |
| ERP: modelo canónico, hash con sal, Merkle, raíz en Polygon | No había | HECHO en código; **inactivo** hasta desplegar `TelemetryAnchor` y configurar `ERP_ANCHOR_KEY` | `services/erp/anchor.js`, `scripts/erp-anchor.js` |
| Verificación sin datos personales | No había | HECHO: recibe solo hoja y prueba y no devuelve cliente, tipo ni referencia | `POST /api/public/erp-anchor/verify` |
| Conciliación del pago FIAT con el gas patrocinado | El libro no guardaba euros ni coste real | HECHO: euros por recarga, wei y precio de POL por cargo, informe con anomalías y contraste con `UserOperationEvent` | `services/gasTank/fiatReconciliation.js`, `GET /api/organizations/:orgId/gas-tank/reconciliation` |

## Diseño del anclaje ERP

- **Hoja** = `sha256(0x00 ‖ sal ‖ JSON canónico {tipo, documento})`.
  - La sal son 32 bytes aleatorios. Se guarda cifrada con `secretVault` y se entrega al cliente una vez.
  - Sin la sal no se puede adivinar un documento probando importes o números.
  - El prefijo `0x00` separa las hojas de los nodos internos.
- **Lote**: hasta 2048 hojas por app. La raíz se calcula con pares ordenados, el mismo algoritmo que `TelemetryAnchor.verify`.
- **En cadena** solo van la raíz y la clave `erp:<id del lote>`. No aparecen el cliente, el ERP ni el documento.
- **Reintentos**: nunca se reenvía una transacción en estado `sent`, para no anclar dos veces.
- **Verificación pública**:
  - Exige que la hoja esté registrada, así que no se acepta un nodo interno como si fuera hoja.
  - Acepta pruebas de 32 elementos como máximo.
- **Clave firmante**: `ERP_ANCHOR_KEY` está registrada en `hotKeyGuard`. Si controla la Treasury DAO o la Hot Wallet, se retira.

## Conciliación

`informe()` cuadra:

    EUR cobrado → créditos → créditos consumidos → POL gastado

Avisa de estas anomalías:

- `saldo_descuadrado`: el saldo no coincide con Σ libro − Σ reservas abiertas.
- `reservas_vencidas_abiertas`
- `cargos_sin_transaccion`
- `cargos_sin_coste_real`
- `recargas_sin_importe_eur`
- `margen_gas_negativo`

Las cifras en wei se calculan con BigInt y los euros, en céntimos enteros.

Los cargos y recargas anteriores a la migración 089 no tienen esos datos. Salen como anomalía: no se inventa una cifra.

## Cambio de nombre «CRM» (añadido a petición durante la fase)

Se cambió solo el texto que ven los clientes. Ni identificadores de código ni ficheros.

- Cuando «CRM» se refería a sistemas de terceros (Salesforce, HubSpot), ahora dice «Gestión de Clientes» o «gestión de clientes».
- Ficheros:
  - Landing de `control-center` (chip de Salesforce)
  - `Landing Nueva/*.html`
  - Hub: `BeVIP.jsx`, `InstitutionalLanding.jsx`, `MasterBeZhasHub.jsx`, `tour.config.mjs`, `public/como-usar.html`
  - `App-nativas/Bezhas-Hub/docs/Planes de Suscripción BeZhas.md`
- No queda «CRM» visible para el cliente en esos frontends. Sí se mantiene en:
  - nombres internos de agentes de `business-ops` (CRMSync, catálogo de herramientas del agente)
  - código de puerto `CRMOI` (Moín, Costa Rica)
- No se usó «BeZhas Connect», porque choca con el SDK `@bezhas/connect`.
- Ninguna página presenta un CRM propio de BeZhas. Cuando se cree esa sección, el nombre propuesto es «Centro de Clientes».

## Pruebas (VERIFICADO 2026-12-05)

| Prueba | Resultado |
|---|---|
| `cd api && pnpm run test:unit` | 217 suites, **2918 pasan**, 118 saltadas, 0 fallan |
| `erp/anchor.test.js` (unitarias, incluye manipulación de hoja, nodo interno y prueba larga) | 15 pasan |
| `erp/anchor-pg.test.js` contra Postgres desechable | 3 pasan |
| `routes/erp-anchor-routes.test.js` | 7 pasan |
| `gasTankFiatReconciliation.test.js` con Postgres (incluye saldo tocado fuera del libro) | 7 pasan |
| Tests existentes del Gas Tank contra Postgres real | 104 pasan |
| `payment-webhooks.test.js` (V2: firma alterada, fuera de tolerancia, repetición) | 11 pasan |
| `openapi-gateway.test.js` | 5 pasan |
| `mcpAudit.test.js` y auditoría en `mcp-gateway.test.js` (denegado por plan, scope y cuota) | 4 + 49 pasan |
| Migración 089 aplicada dos veces sobre base desechable (idempotente); UPDATE y TRUNCATE en `mcp_tool_audit` rechazados | OK |
| `control-center/frontend`: `tsc --noEmit` | 0 errores |

Ajuste de prueba: en `mcp-herramientas-operativas.test.js`, la comprobación «no escribe en tablas de negocio» excluye ahora `mcp_tool_audit`, igual que ya excluía `ai_logs`.

## No verificado

- **Anclaje en cadena**: `TelemetryAnchor` no está en `deployments/137.json`. No se ha anclado ninguna raíz real, ni en Amoy ni en Polygon.
- **ERP real**: no hay sandbox de SAP ni de Odoo. Las pruebas usan `erpConnections` simulado.
- **SDK**: el SDK `@bezhas/connect` todavía no verifica la firma V2. Los clientes que lo usen siguen con la cabecera antigua.
- **OAuth**: los scopes `bezpay.read` y `bezpay.prepare` no están en `SCOPES_MAXIMOS`, así que solo funcionan con api-key. Queda documentado en OpenAPI.
- **HawkScan (DAST)**: no se ejecutó. No hay `HAWK_API_KEY` ni la app estaba levantada.
- **`contrastarCadena`**: solo se probó con un provider simulado. No se ha probado contra recibos reales.

## Riesgos abiertos

| Id | Riesgo | Responsable | Fecha |
|---|---|---|---|
| F3-1 | Mientras exista la cabecera de firma antigua (sin marca de tiempo), una entrega capturada puede repetirse | Yoel | retirarla 2027-03-01, avisando antes a los integradores |
| F3-2 | Anclaje ERP inactivo: los clientes reciben la sal y la hoja, pero no hay raíz en cadena | Yoel | depende de desplegar `TelemetryAnchor` (requiere auditoría, F2) |
| F3-3 | `ERP_ANCHOR_KEY` es una clave caliente nueva. Debe ser una wallet dedicada con poco POL | Yoel | antes de activarlo |
| F3-4 | La pérdida de la sal por parte del cliente impide demostrar el documento. Se puede recuperar de la base cifrada, pero depende de `VAULT_KEY` | Yoel | documentar en la guía del cliente antes del lanzamiento |
| F3-5 | La auditoría MCP crece sin límite (solo inserción). Falta una política de retención | Yoel | 2027-01-31 |

## Coste

0 €. Sin transacciones ni servicios nuevos. Activar el anclaje costará el gas de una transacción por lote y red: ESTIMADO, sin medir.

## Requiere aprobación

1. Commit local de la fase 3.
2. Desplegar `TelemetryAnchor` en Amoy y después en Polygon, y configurar `ERP_ANCHOR_KEY`. Cada transacción por separado.
3. Aplicar la migración 089 en producción con el flujo de despliegue.
4. Fecha para retirar la cabecera de firma antigua y avisar a los integradores (comunicación externa).
5. Pasar a la fase 4.
