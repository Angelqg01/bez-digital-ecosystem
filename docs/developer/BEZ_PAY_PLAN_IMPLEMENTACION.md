# BEZ-Pay — diagnóstico y plan de implementación

**Fecha:** 2026-12-04 · **Entrada:** `BEZ-Pay_Plan_Desarrollo_v1.md` (propuesta del 3/12, no versionada en el repo)
**Relación con otros documentos:** sustituye la «Fase 3 · cobros para empresas» de
[`PLAN_DESARROLLO_SUBAPPS_PAY_ENERGY_GAS_GENESIS.md`](PLAN_DESARROLLO_SUBAPPS_PAY_ENERGY_GAS_GENESIS.md) §1.2.
Las fases 0-2 y 4 de ese plan (higiene, área de cliente, KYC, venta de BEZ) siguen vigentes.

---

## 1. Qué es BEZ-Pay hoy (verificado en el código)

BEZ-Pay es hoy **la caja de BeZhas para vender su propio BEZ-Coin** a cambio de fiat o cripto.
BeZhas es el comercio y el *merchant of record*; no hay cobros por cuenta de terceros.

| Pieza | Dónde | Estado |
|---|---|---|
| Órdenes de compra (tarjeta, SEPA, BEZ on-chain) con KYC por tramos e idempotencia | `api/services/bezPayOrders.js`, `POST /api/gateway/v1/payments/buy` | Hecho, con tests |
| Checkout alojado por token (`/c/<token>`) y estado público | `api/routes/checkout.js`, `GET /gateway/v1/checkout/:token` | Hecho, con tests |
| Webhook de Stripe firmado, idempotente por `provider_event_id`, cola de reintentos | `api/routes/webhooks.js`, `services/webhookRetryQueue.js`, migración 034 | Hecho; falta el evento de prueba en producción |
| Webhook del banco (HMAC) y conciliación SEPA por referencia | `POST /api/webhooks/bank` | Hecho |
| Retención de tarjeta: no se entrega BEZ hasta ver fondos abonados, sin disputa y con 3DS | `services/cardSettlementWorker.js`, `cardFundsVerifier` | Hecho |
| Entrega desde tesorería con política, simulación y 2 aprobaciones EIP-712 | `txOrchestrator`, `txPolicyEngine`, `txApproval`, `tx-signer/` | Hecho |
| Liquidación única y reembolso (emite `payment.settled` / `payment.refunded`) | `services/paymentSettlement.js` | Hecho; el reembolso sólo con clave interna |
| Webhooks salientes al integrador, con firma, reintentos y *replay* | `services/paymentWebhooks.js`, `/gateway/v1/webhooks/*` | Hecho |
| Organizaciones con RBAC (`owner, admin, developer, auditor, financial, operator`), KYB y facturación | migraciones 044-046, `routes/organizations.js` | Hecho |
| KYC con Didit (webhook) | `routes/kycWebhooks.js` | Hecho |
| Herramientas MCP `bezhas_checkout_prepare` / `bezhas_checkout_status` con scope | `config/mcp-tools.js` | Hecho |
| Frontend `pay.bezhas.com`: compra de BEZ con tarjeta o SEPA | `App-nativas/bezhas-pay-manager/` (≈600 líneas) | Hecho, sin tests; README de plantilla |
| Cobro de marketplace en BEZ sin custodia | `MarketplaceSettlement.sol`, migración 078 | Sin auditar ni desplegar |

**Límites del modelo actual** frente a lo que pide el documento:

- Una sola tabla `payment_transactions` mezcla compras, envíos y ventas. El estado fino vive en
  `note` (JSON) y los importes son `DECIMAL` en USD, no enteros en unidades menores por moneda.
- No hay *payment intent* separado de sus intentos, ni estado `unknown`, `requires_action`,
  `authorized`, `partially_refunded` o `disputed`.
- Stripe está cableado directamente (Payment Links estáticos de `config/stripe-payment-links.js`):
  no hay interfaz de adaptador ni segundo proveedor.
- No hay libro de doble partida. Los «ledgers» existentes (`providerPaymentLedger`, energía,
  gas tank) son registros de movimientos, no asientos que cuadren.
- No hay conciliación contra informes de *payout* del proveedor más allá de la comprobación por
  orden que hace `cardFundsVerifier`.
- No hay cuentas de comercio por organización ni cobros a nombre de un tercero.
- Producción está parada: la facturación de GCP volvió a desactivarse el 04/12.

## 2. Qué aporta el documento

**Lo que coincide con lo que ya hay** (y por tanto confirma decisiones tomadas): sin custodia,
nada de PAN/CVV, no dar por pagada una transferencia por un justificante, webhook firmado e
idempotente, nada personal en cadena, aprobación humana para mover dinero. El repo ya cumple
casi todos estos principios en la venta de BEZ.

**Lo que aporta de nuevo y vale la pena:**

1. **Cambio de producto:** de «BeZhas vende BEZ» a «los comercios de BeZhas cobran a sus
   clientes» (orquestación B2B). Es una línea de negocio distinta, no una mejora de la actual.
2. Modelo de datos normalizado: `payment_intents` + `payment_attempts`, importes en `amount_minor`
   con moneda ISO 4217, estado `unknown` que nunca dispara un segundo cargo.
3. Interfaz `PaymentProviderAdapter` para tener Stripe y Antom (u otro) intercambiables.
4. Libro de doble partida con asientos inmutables y corrección por contraasiento.
5. Conciliación de liquidaciones (bruto, comisión, neto) contra los informes del PSP.
6. Devoluciones con doble aprobación por umbral, iniciadas desde el panel del comercio.
7. Catálogo MCP de BEZ-Pay con scopes de lectura, preparación y ejecución separados.
8. Un faseado con criterios de salida comprobables.

**Lo que hay que corregir del documento antes de usarlo como especificación:**

| Dice el documento | Realidad del repo | Ajuste |
|---|---|---|
| Monolito modular «dentro de BeZhas-Hub» | El núcleo de pagos está en `api/` (Gateway). El backend del Hub es heredado y se está migrando de Mongo a Postgres | Los módulos van en `api/services/bezpay/` y `api/routes/` |
| Tabla `tenants` | Ya existe `organizations` con RBAC y KYB | `tenant_id` = `organization_id`; no crear un segundo modelo |
| Prefijo `/api/bez-pay/v1` | El estándar es `/api/gateway/v1` con api-key y `requireScope` | Usar `/api/gateway/v1/bezpay/...` (o `/payment-intents` bajo el Gateway) |
| «Auditar si Stripe está en producción» | Ya se sabe: cuenta `acct_…Fomr6oeXVg` en *livemode*, un único webhook activo, ninguna venta todavía | Fase 0 se reduce a decisiones de negocio y alta en Antom |
| Tabla `approvals` nueva | `txApproval` existe, pero es EIP-712 para mover cripto de tesorería | Tabla nueva para aprobaciones fiat (devoluciones), reutilizando roles de organización |
| `audit_events` nueva | `services/securityAudit.js` ya registra auditoría | Extenderla, no duplicarla |
| SEPA con «referencia única por factura» | El IBAN de ING es la cuenta **propia** de BeZhas | Vale para lo que vende BeZhas; **nunca** para cobrar por cuenta de un comercio |
| Piloto marketplace con CargoLink | `cargoLinkSettlement.js` ya liquida obligaciones | Reutilizar su modelo de obligaciones al llegar a la fase de split |

**Riesgo principal que el documento menciona pero no resuelve:** en cuanto el dinero de un
comercio cliente entra en la cuenta de Stripe o de ING **de BeZhas**, BeZhas está prestando un
servicio de pago (PSD2) sin licencia. Por eso el primer adaptador para comercios no puede ser la
cuenta Stripe actual tal cual: tiene que ser **Stripe Connect** (cuentas conectadas, el comercio es
el *merchant of record* y Stripe liquida directamente al comercio) o el programa de marketplace de
Antom. Esta decisión condiciona todo lo demás y es la D1 de la sección 4.

## 3. Plan de implementación

Principio de corte: **no reescribir lo que funciona.** La venta de BEZ sigue en
`payment_transactions` y sus servicios. El núcleo nuevo nace al lado, para comercios; cuando sea
estable, la venta de BEZ pasa a ser un comercio más (BeZhas) y se migra en la fase 5.

### Fase 0 · Decisiones y alta comercial (bloquea pagos reales, no el código)

- [ ] D1-D6 de la sección 4 respondidas por Yoel y la asesoría.
- [ ] Activar **Stripe Connect** en modo test en la cuenta existente y comprobar qué métodos ofrece
      para cuentas conectadas españolas (tarjeta, Apple/Google Pay, SEPA Debit, Bizum si existe).
- [ ] Pedir a Antom alta de BeZhas SL y la matriz de métodos, comisiones, reservas y liquidación.
      Sin respuesta comercial no se escribe su adaptador.
- [x] README real de `bezhas-pay-manager` y `/payments/sell` respondiendo 501 `not_available`, sin crear filas;
      BZ Capital ya no muestra el formulario de venta (2026-12-04).
- [ ] Evento de prueba del webhook de Stripe (necesita acceso al panel de Stripe).
- [x] [ADR-001](../adr/ADR-001-bezpay-monolito-modular.md) (monolito modular en `api/`, adaptadores) y
      [ADR-002](../adr/ADR-002-bezpay-modelo-de-estados.md) (modelo de estados).

**Salida:** Connect en modo test operativo. D1 resuelta el 2026-12-04: Stripe Connect.

### Fase 1 · Núcleo de pagos — ✅ código hecho (2026-12-04), falta la prueba en Stripe test

**Hecho** (sin desplegar; la migración no se ha aplicado en ningún entorno compartido):

- Migración `api/db/migrations/082_bezpay_core.sql`: `bezpay_merchant_accounts`, `bezpay_payment_intents`,
  `bezpay_payment_attempts`, `bezpay_provider_events` (inbox), `bezpay_idempotency_keys`,
  `bezpay_refunds`, `bezpay_disputes`. Importes `BIGINT amount_minor` + `CHAR(3)`; estado `unknown`.
- `api/services/bezpay/`:
  - `stateMachine.js`: transiciones permitidas; las no previstas se ignoran (webhooks) o dan 409.
  - `idempotency.js`: clave por organización y endpoint en la base; concurrencia probada.
  - `adapters/index.js` (contrato en JSDoc y registro), `adapters/stripeConnect.js` (cargos directos con
    Checkout alojado sobre la cuenta conectada, `application_fee` opcional, clave de idempotencia
    `bezpay_att_<intento>`, verificación de firma con tolerancia de 5 min, redacción por lista blanca,
    alta de cuenta y enlace de onboarding), `adapters/fake.js` (tests).
  - `intents.js`: crear, consultar, `refresh` (única salida de `unknown`), cancelar, listar por cursor
    y barrido de pagos atascados.
  - `inbox.js`: guarda el evento, responde 200 y procesa con backoff hasta `dead` (con *replay*). Un
    evento de pago no se cree: se consulta el pago al PSP, y se ignora si la cuenta del evento no es
    la del intento.
  - `merchantAccounts.js`: alta en Connect (exige KYB de BeZhas verificado) y sincronización.
- Rutas: `api/routes/bezpay.js` en `/api/organizations/:orgId/bezpay/…` (JWT + `requireOrgRole`; la
  organización sale de la ruta y la pertenencia, nunca del cuerpo) y `api/routes/bezpay-webhooks.js`
  en `POST /api/webhooks/bezpay/stripe-connect`. Worker en `index.js` (inbox cada 30 s + barrido).
  Contrato: [`openapi/bezpay.yaml`](openapi/bezpay.yaml).
- Tests: `api/__tests__/bezpay/unit.test.js` (21, en el CI) y `core.pg.test.js` (19, Postgres real con
  `BEZPAY_TEST_DATABASE_URL`): webhooks duplicados y desordenados, timeout antes y después de crear,
  idempotencia concurrente, IDOR, cuenta ajena, firma mala, disputa, devolución parcial, backoff.

**Cambios respecto a lo previsto:** las rutas son de organización (JWT) y no de api-key del Gateway,
porque las api-keys cuelgan de `enterprises`, no de `organizations`; la API para SubApps con api-key
queda para cuando se enlacen (fase 5). Los eventos salientes al comercio (`payment_intent.*` por
`paymentWebhooks.js`) pasan a la fase 3, con el panel.

**Pendiente para cerrar la fase:**
- [ ] Activar Connect en la cuenta de Stripe (modo test) y crear una cuenta conectada de prueba.
- [ ] Dar de alta en Stripe el endpoint `https://api.bezhas.com/api/webhooks/bezpay/stripe-connect`
      como endpoint de **cuentas conectadas** (eventos `checkout.session.*`, `charge.refunded`,
      `charge.dispute.*`, `account.updated`, `account.application.deauthorized`) y guardar su secreto
      como `STRIPE_CONNECT_WEBHOOK_SECRET` en Secret Manager.
- [ ] Prueba de punta a punta en modo test: crear → pagar con 4242… → webhook → `succeeded`.
- [ ] Aplicar la 082 con el flujo de despliegue (requiere GCP con facturación activa).

Variables: `STRIPE_CONNECT_WEBHOOK_SECRET`, `BEZPAY_ALLOW_LIVE` (sin ella se rechaza toda clave o
evento live: no hay pagos reales hasta D7), `BEZPAY_CONNECT_ACCOUNT_TYPE` (`standard` por defecto, D2),
`BEZPAY_APPLICATION_FEE_BPS` (0 por defecto, D3), `BEZPAY_PUBLIC_URL`, `BEZPAY_REQUIRE_KYB`,
`BEZPAY_MAX_AMOUNT_MINOR`, `BEZPAY_WORKER_INTERVAL_MS`.

### Fase 2 · Libro de doble partida — ✅ código hecho (2026-12-04)

**Es un registro contable, no un saldo disponible.** Refleja lo que el PSP ha cobrado, devuelto o
retenido en la cuenta conectada del comercio; nada de esto permite mover fondos.

- Migración `api/db/migrations/083_bezpay_ledger.sql`: `bezpay_ledger_accounts`,
  `bezpay_journal_entries`, `bezpay_journal_lines` (prefijo `bezpay_` como el resto del núcleo).
  - Triggers diferidos: al `COMMIT` cada asiento tiene ≥ 2 líneas y suma cero por moneda.
  - Una línea debe ir en la moneda de su cuenta y en una cuenta de la organización del asiento.
  - `UPDATE`/`DELETE` prohibidos en líneas, asientos y cuentas: se corrige con un asiento contrario.
  - `source_ref` único por organización: reprocesar un webhook no duplica apuntes.
- `api/services/bezpay/ledger.js`: plan de cuentas por organización y moneda (`psp_receivable`,
  `sales`, `platform_fee`, `psp_fees`, `refunds`, `disputes`, `settled`). `planEntries` (puro) decide
  los asientos de cada transición:
  - cobro: `sales` al haber, `psp_receivable` y `platform_fee` al debe;
  - devolución: diferencia sobre el acumulado, `refunds` contra `psp_receivable`;
  - disputa abierta: retiene en `disputes`; ganada: se libera; perdida: queda retenida.
  `recordTransition` los graba en la misma transacción que `applyAttemptResult`/`applyIntentStatus`.
- Rutas (owner, admin, financial, auditor): `GET …/bezpay/ledger/balances` y
  `GET …/bezpay/payment-intents/:id/ledger`. Las respuestas llevan `kind: "accounting_record"` y una
  nota de que no es saldo disponible.
- Tests: `__tests__/bezpay/ledger.unit.test.js` (CI, 300 secuencias aleatorias: cada asiento cuadra y
  los saldos coinciden con la intención) y 5 más en `core.pg.test.js` (flujo con webhooks repetidos,
  comisión, rechazos de la base, secuencia aleatoria contra Postgres, permisos HTTP).

`psp_fees` y `settled` quedan sin apuntes hasta la conciliación (Fase 4), que es la que conoce las
comisiones reales de Stripe y las liquidaciones.

### Fase 3 · Checkout, enlaces de pago y panel del comercio — ✅ código hecho (2026-12-04)

- Migración `api/db/migrations/084_bezpay_links_refunds.sql`:
  - Tabla `bezpay_payment_links`: token aleatorio de 256 bits guardado como SHA-256, caducidad, usos máximos y cancelación.
  - Columna `payment_link_id` en las intenciones.
  - Devoluciones con nuevos estados `pending_approval` y `rejected`, y con clave de idempotencia hacia el PSP.
  - Tabla `bezpay_approvals`: una decisión por devolución, y quien decide no puede ser quien la pidió (también lo impone la base).
- **Enlaces de pago** (`services/bezpay/paymentLinks.js`):
  - La URL `/c/bzl_…` sólo se muestra al crearla.
  - Cada pago crea su intención con el núcleo de la Fase 1.
  - Los usos cuentan los pagos cobrados más las sesiones abiertas, con la fila del enlace bloqueada. Un enlace de un uso no se cobra dos veces aunque lo abran dos personas a la vez, y una sesión caducada libera la plaza.
- **Checkout alojado:**
  - Página `/c/bzl_<token>` (`routes/bezpay-link-page.js`, con CSP de nonce y `frame-ancestors 'none'`).
  - Rutas públicas `routes/bezpay-public.js` en `/api/bezpay/public/links/:token…`, con límite por IP.
  - El checkout exige `Idempotency-Key`. Al volver de Stripe (`?pago=<id>`) la página pregunta el estado al servidor, que lo consulta al PSP.
  - `pay.bezhas.com/c/<token>` redirige conservando la query.
- **Devoluciones** (`services/bezpay/refunds.js`):
  - Pueden pedirlas los roles owner, admin y financial.
  - Se comprueba lo que queda por devolver con la intención bloqueada, contando las devoluciones en curso.
  - Desde `BEZPAY_REFUND_APPROVAL_THRESHOLD_MINOR` (50000 por defecto; D4 sigue abierta) queda `pending_approval` hasta que otra persona la apruebe o rechace.
  - Si el PSP no responde, queda `unknown`, y el barrido la repite con la misma clave sin duplicarla.
  - Al confirmarse, el acumulado pasa a la intención y al libro.
  - Cada paso queda en `security_audit_log`.
- **Línea de tiempo** (`services/bezpay/timeline.js`): intentos, webhooks (sólo el tipo y el estado de proceso), devoluciones y disputas.
- **Panel del comercio**: sección «Cobros de empresa» en `bezhas-pay-manager`, ruta `/comercio`, en `src/merchant/`. Pestañas:
  - **Resumen:** cuenta de cobro, alta en Stripe y registro contable con el aviso de que no es saldo disponible.
  - **Pagos:** filtro por estado y detalle con línea de tiempo, asientos y devolución.
  - **Enlaces:** creación con URL de un solo uso visible, listado y desactivación.
  - **Devoluciones:** aprobar o rechazar.
- Tests:
  - 14 nuevos en `api/__tests__/bezpay/core.pg.test.js`: umbral, auto-aprobación, rol, otra organización, concurrencia, idempotencia, timeout del PSP, enlace de un uso con visitas simultáneas, caducidad, tokens falsos y página.
  - 10 en `bezhas-pay-manager/src/merchant/merchant.test.mjs` (`node --test`, como el resto de la SubApp, en vez de Vitest): importes sin float, cliente de la API, permisos de aprobación.

**Pendiente:**
- Avisos salientes al comercio (`payment_intent.*` por `paymentWebhooks.js`).
- Probar el piloto en Stripe test, el criterio de salida de esta fase.
- Aplicar 082-084 con el flujo de despliegue.

Variables nuevas: `BEZPAY_REFUND_APPROVAL_THRESHOLD_MINOR`, `BEZPAY_LINK_MAX_OPEN`, `BEZPAY_PUBLIC_CHECKOUT_LIMIT`, `BEZPAY_PUBLIC_READ_LIMIT`.

### Fase 4 · Conciliación y liquidaciones — ✅ código hecho (2026-12-04)

- Migración `api/db/migrations/085_bezpay_reconciliation.sql`:
  - `bezpay_reconciliation_runs`: una ejecución en marcha por cuenta como máximo (índice único parcial).
  - `bezpay_reconciliation_items`: un movimiento del PSP por (cuenta, referencia), con su casación (`matched`, `exception` o `external`).
  - `bezpay_settlement_batches` y `bezpay_settlement_lines`: liquidaciones al banco del comercio y sus movimientos.
  - `bezpay_webhook_rejections`: sólo proveedor, motivo y hora de cada webhook rechazado, para la alerta de firmas.
- **Adaptadores:** `listBalanceTransactions`, `listPayouts` y `getPayout`, en Stripe y en el simulado. Stripe separa la comisión propia de la `application_fee` y saca el PaymentIntent también de las disputas.
- **Conciliación** (`services/bezpay/reconciliation.js`):
  - Ventana de 2 días. Repetir es seguro: los movimientos se actualizan y los asientos son idempotentes.
  - Casa cada movimiento con el pago de BEZ-Pay de la MISMA cuenta conectada. Excepciones: `amount_mismatch`, `application_fee_mismatch`, `currency_mismatch`, `state_mismatch`, `payout_total_mismatch` y `payout_failed`. Lo que el comercio cobra fuera de BEZ-Pay queda como `external`.
  - Libro: `psp_fee` (Dr `psp_fees` / Cr `psp_receivable`) por cada movimiento casado con comisión, y `payout` (Dr `settled` / Cr `psp_receivable`) por la parte de BEZ-Pay de una liquidación pagada que cuadra. Si el banco devuelve la liquidación se revierte con un `adjustment`. Una excepción no toca el libro.
  - Las liquidaciones en curso o pagadas hace menos de 5 días se vuelven a consultar.
  - Ronda diaria dentro del worker de `inbox.start()`: mira cada `BEZPAY_RECON_CHECK_MS` (10 min), concilia las cuentas sin conciliación programada en 20 h y usa un advisory lock para que sólo lo haga una instancia. `BEZPAY_RECONCILIATION_DISABLED=true` la apaga.
  - Conciliación a mano (1–31 días, con Idempotency-Key) y resolución de excepciones con nota obligatoria; las dos quedan en `security_audit_log`.
- **Alertas:**
  - Por organización (`GET …/reconciliation/alerts`): pagos en `unknown` más de `BEZPAY_ALERT_UNKNOWN_MINUTES` (30), avisos del PSP muertos o pendientes más de `BEZPAY_ALERT_WEBHOOK_MINUTES` (15), liquidaciones descuadradas o fallidas, excepciones abiertas, última conciliación fallida o ninguna completa en 48 h.
  - De operación (`opsAlerts`, al log del worker): firmas rechazadas por encima de `BEZPAY_ALERT_REJECTIONS_PER_HOUR` (10), webhooks muertos y pagos sin confirmar de todas las organizaciones.
- **Rutas:** `…/reconciliation/alerts|runs|items`, `…/reconciliation/items/:itemId/resolve`, `…/settlements[/:id]`. Leen owner, admin, financial y auditor; conciliar y resolver, owner, admin y financial. OpenAPI 0.4.0.
- **Panel:** pestaña «Conciliación» en `/comercio` con alertas, última ejecución, botón «Conciliar últimos 7 días», movimientos filtrables con «Marcar revisada» y liquidaciones con su detalle.
- **Tests:**
  - 9 en `core.pg.test.js`: casación e idempotencia, excepciones sin asiento, aislamiento entre organizaciones, liquidación que cuadra, descuadrada y devuelta, fallo del PSP, ronda diaria, API con roles y auditoría, y alertas.
  - 14 unitarios en `reconciliation.unit.test.js`, que corren en el CI.
  - 2 más en el panel.

**Pendiente:**
- Probarla contra una cuenta conectada de Stripe test con payouts reales: el fake no cubre los payouts manuales (sin líneas) ni las monedas mezcladas en una liquidación.
- Enviar las alertas de operación a Telegram (`messaging-mcp`). Hoy sólo van al log.
- Aplicar 085 con el flujo de despliegue.

### Fase 5 · MCP de BEZ-Pay — ✅ herramientas hechas (2026-12-04); venta de BEZ aplazada

- **Organización desde la api-key** (`services/bezpay/mcp.js`):
  - La empresa de la api-key (`app_registry.enterprise_id`) tiene que ser exactamente una organización (`organizations.legacy_enterprise_id`).
  - Sin vínculo, o con dos organizaciones, se responde `organization_not_linked` (403).
  - Ningún argumento elige la organización.
- **Scopes propios:** `bezpay.read` y `bezpay.prepare`.
  - Sólo por api-key: el consentimiento OAuth (`SCOPES_MAXIMOS`) sigue limitado a token, contracts y wallet.
  - Plan mínimo: Creator Pro.
- **Lectura** (`bezpay.read`):
  - `bezpay_get_payment_status`
  - `bezpay_list_transactions`
  - `bezpay_get_reconciliation_status`: alertas, últimas ejecuciones y excepciones abiertas.
  - `bezpay_list_settlements`
  - No devuelven URLs de checkout.
- **Preparación** (`bezpay.prepare`). Ninguna herramienta cobra, devuelve, aprueba ni ejecuta, y un test lo vigila:
  - `bezpay_draft_payment_link`: el enlace nace en `draft` (migración `086_bezpay_mcp_drafts.sql`).
    - La URL existe, pero la página y el checkout lo rechazan hasta que una persona con rol de cobro lo activa en el panel, con `POST …/payment-links/:id/activate` y el botón «Activar».
    - La base exige que un borrador del agente activado tenga `activated_by`.
  - `bezpay_prepare_refund`: crea una solicitud que espera SIEMPRE a una persona (`forceApproval`), sea cual sea el umbral.
    - Es idempotente con la tabla de claves de la API.
    - Queda auditada con actor `mcp:<app_id>`.
  - Sustituye al `bezpay_execute_refund` del borrador del plan.
- **Panel:**
  - Estado «Borrador» con la marca «preparado por un agente».
  - Botón «Activar» para los roles owner, admin, financial y operator.
- **Tests:**
  - 5 en `core.pg.test.js`: vínculo con la organización, aislamiento, borrador y activación, devolución con aprobación, idempotencia y auditoría, y catálogo.
  - 1 en el panel.
  - El test «no expone herramientas de escritura» compara palabras del nombre («bezpay» no es el verbo «pay»).
  - `docs/reference/CATALOGO_MCP.md` está regenerado.

**Aplazado — venta de BEZ por el núcleo nuevo:**
- Registrar a BeZhas como comercio exige una cuenta conectada de Stripe a nombre de BeZhas, que no puede ser la propia plataforma, y cobros en live.
- `BEZPAY_ALLOW_LIVE` sigue apagado hasta el dictamen (D7). Mover ahora `bezhas_checkout_*` dejaría la venta de BEZ sin cobro real.
- Se hará cuando D7 esté resuelta, tras el piloto en Stripe test. Los Payment Links estáticos se quedan hasta entonces.

**Pendiente:**
- Dar los scopes `bezpay.*` desde la consola de claves del Hub.
- Decidir si entran en el consentimiento OAuth.
- Aplicar 086 con el flujo de despliegue.

### Fase 6 · Cuenta demo de desarrollo — ✅ hecha en local (2026-12-04)

Objetivo: ver y desarrollar toda la app desde dentro, con una sesión de admin y BEZ-Pay con datos, sin claves de
Stripe ni cuentas reales.

- **Proveedor `demo`** (`services/bezpay/adapters/demo.js`, migración `087_bezpay_demo_provider.sql`):
  - Cumple el mismo contrato que Stripe Connect: cuentas, pagos idempotentes por clave, devoluciones, movimientos
    de saldo y liquidaciones.
  - Guarda su estado en `bezpay_demo_psp_objects`, así que sobrevive a reinicios. En producción la tabla queda vacía.
  - La comisión del PSP es simulada (1,5 % + 0,25 €) y todo va con `livemode=false`.
  - **Sólo existe con `BEZPAY_DEMO_ENABLED=true`**. Nunca en Cloud Run (`K_SERVICE`) ni con `BEZPAY_ALLOW_LIVE`.
    Fuera de eso, `getAdapter('demo')` falla y la conciliación diaria salta esas cuentas.
- **Checkout demo** (`routes/bezpay-demo.js`, `/api/bezpay/demo/checkout/:ref`):
  - Una página con «Pagar (simulado)» y «Rechazar tarjeta». No pide datos de tarjeta.
  - Tras decidir, BEZ-Pay consulta el estado al proveedor, como haría con Stripe.
  - Se monta antes de CORS: es un `<form>` propio y el navegador lo envía con `Origin: null`.
- **Cambios en el núcleo:**
  - `getMerchantAccount(org)` sin proveedor devuelve la cuenta que tenga la organización (Stripe primero), y el
    alta reutiliza la existente.
  - Las `returnUrl` `http://localhost` se admiten también con la demo activa.
- **Cuenta demo** (`scripts/dev/bezpay-demo.sh create | reset | info | inject`; sólo con la API local):
  - La persona `dev-demo@example.test` tiene rol admin, plan `enterprise_vip` y es owner de «BeZhas Demo Dev»,
    con KYB simulado.
  - Tiene una api-key con scopes `token`, `contracts`, `wallet`, `bezpay.read` y `bezpay.prepare`, para probar el MCP.
  - Datos de BEZ-Pay sembrados:
    - 8 pagos: cobrados, fallido, abierto y cancelado.
    - Una devolución hecha y otra pendiente de segunda aprobación.
    - Una liquidación al banco.
    - Una conciliación con una excepción `amount_mismatch` y un movimiento ajeno a BEZ-Pay.
    - Enlaces de pago: activo, borrador de agente y desactivado.
  - Cada `create` genera contraseña y api-key nuevas en `~/.bezhas-dev-demo.json` (600). Nunca se imprimen.
  - `reset` **archiva** la organización y crea otra: el libro contable no admite borrados.
- **Local:**
  - `docker-compose.yml` activa la demo con `BEZPAY_DEMO_ENABLED`, `BEZPAY_DEMO_API_URL` y `BEZPAY_PUBLIC_URL`.
  - Vite del panel reenvía `^/c/bzl_` a la API, para abrir los enlaces de pago en `http://localhost:3017/c/…`.
- **Tests:**
  - 6 en `core.pg.test.js`: alta, checkout pagado y rechazado, idempotencia, de devolución a liquidación y
    conciliación cuadrada, y proveedor ausente sin la variable.
  - 4 unitarios en `demo.unit.test.js`.

### Fase 7 · Webhooks salientes para los comercios — ✅ código hecho (2026-12-04)

Objetivo: que el sistema del comercio se entere de lo que pasa en BEZ-Pay sin tener que consultar la API.

- **Buzón transaccional** (`088_bezpay_event_outbox.sql`, `services/bezpay/events.js`):
  - Quien cambia un estado escribe el evento con su misma transacción: si el cambio se deshace, no hay evento.
  - Clave única por organización (`payment:<id>:<estado>`, `refund:<id>:<estado>`…): reprocesar un webhook de Stripe,
    un barrido o una conciliación no repite eventos. Cada devolución parcial es un evento propio.
  - Sin datos personales: identificadores, importes, estados y la referencia de pedido del comercio.
- **Eventos:**
  - `bezpay.payment.{succeeded, failed, expired, cancelled, refunded, disputed}`
  - `bezpay.refund.{pending_approval, succeeded, failed, rejected}`
  - `bezpay.settlement.{paid, failed}`
  - `bezpay.reconciliation.exception`
  - `bezpay.test` (sólo el botón «Probar»)
- **Reparto** (`dispatchPending`, en el worker de BEZ-Pay): cada evento va a los webhooks activos de las apps de la
  organización (`payment_webhooks`) suscritos a él, a un comodín (`bezpay.*`, `bezpay.payment.*`…) o a `*`.
  El envío firmado (`X-BeZhas-Signature`), los reintentos y la cola de fallidos son los de `services/paymentWebhooks.js`,
  que **sólo envía con `PAYMENTS_WEBHOOKS_ENABLED=true`**. Sin ella los eventos se guardan pero no salen.
- **Panel del comercio** (pestaña «Webhooks»):
  - Alta (sólo https a IPs públicas), prueba y baja para owner, admin y developer. El secreto se ve una sola vez.
  - Lista de eventos con su estado de entrega y reenvío de los fallidos. También la ven financial y auditor.
  - Rutas: `/webhooks`, `/webhooks/:id/{disable,test}`, `/events`, `/events/:id/redeliver` (OpenAPI 0.6.0).
- **Tests:** 5 en `core.pg.test.js` (eventos únicos, reparto y firma, devoluciones, liquidación y excepción, rutas
  del panel) y unitarios de `matchesEvent`, `normalizeEvents` y del cliente del panel.

### Fases posteriores (sólo con caso comercial y contrato)

- **Antom** como segundo adaptador (Bizum, Pay by Bank, Alipay+) tras el alta comercial.
- **Pay by Bank / SEPA para comercios** con un proveedor de iniciación de pagos o IBAN virtual a
  nombre del comercio, nunca la cuenta de ING de BeZhas.
- **Split/marketplace** con Connect (destination charges) o el marketplace de Antom; piloto con
  CargoLink reutilizando su modelo de obligaciones.
- Suscripciones, QR presencial, multimoneda/FX, *smart routing*.
- Anclaje en blockchain sólo de hashes de lotes de conciliación (D6).

## 4. Decisiones abiertas

| # | Decisión | Bloquea |
|---|---|---|
| D1 | ✅ **Resuelta (2026-12-04, Yoel): Stripe Connect.** El comercio es merchant of record y Stripe le liquida directamente; Antom queda como segundo adaptador | — |
| D2 | Tipo de cuenta conectada: *Standard* (el comercio gestiona su Stripe) o *Express* (BeZhas hace el onboarding y asume más soporte y riesgo) | Fase 1 |
| D3 | Comisión de BeZhas: `application_fee` por transacción, suscripción al módulo o ambas; ¿entra en el bundle de planes? | Fase 3 |
| D4 | Umbral de doble aprobación de devoluciones y quién lo configura | Fase 3 |
| D5 | Proveedor de Pay by Bank / IBAN virtual para comercios | Fases posteriores |
| D6 | Qué se ancla en BeZhas Blockchain/Polygon (propuesta: hash diario de la conciliación, nada más) | Fases posteriores |
| D7 | Dictamen legal: confirmar que con Connect BeZhas queda como proveedor técnico y no presta un servicio de pago | Producción |

## 5. Lo que no se hace

Saldos BEZ-Pay, transferencias entre usuarios, custodia de fondos de comercios, cobrar a terceros
en la cuenta de ING o de Stripe de BeZhas, ejecutar devoluciones desde un agente sin aprobación
humana, y convertir BEZ-Coin en medio de pago fiat. Todo ello requiere licencia o alianza regulada.
