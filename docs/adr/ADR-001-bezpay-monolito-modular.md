# ADR-001 · BEZ-Pay como módulo de `api/` con adaptadores de proveedor

- **Estado:** aceptada (2026-12-04). Recoge lo ya construido en las fases 1 a 7.
- **Contexto:** [`docs/developer/BEZ_PAY_PLAN_IMPLEMENTACION.md`](../developer/BEZ_PAY_PLAN_IMPLEMENTACION.md).

## Contexto

BEZ-Pay tiene que dejar que las organizaciones de BeZhas cobren a sus clientes sin que BeZhas custodie el
dinero: el comercio es *merchant of record* y su proveedor de pagos le liquida directamente (D1: Stripe Connect,
cargos directos). Necesita la identidad, las organizaciones y sus roles, el KYB, la auditoría y el MCP, todo lo
cual ya vive en `api/`. El equipo es pequeño, hay un solo Postgres y el despliegue es Cloud Run.

## Decisión

1. **Módulo dentro de `api/`, no un servicio aparte.** El código está en `api/services/bezpay/` y las rutas en
   `api/routes/bezpay*.js`. Comparte el pool de Postgres, la autenticación (JWT + `requireOrgRole`), la auditoría
   (`securityAudit`) y el worker del proceso. Las tablas llevan el prefijo `bezpay_`.
2. **El proveedor va detrás de un adaptador.** `adapters/index.js` define el contrato (cuentas, pagos, devoluciones,
   movimientos de saldo, liquidaciones y verificación de webhooks). Hay tres implementaciones: `stripeConnect`
   (producción), `demo` (sólo en local, con `BEZPAY_DEMO_ENABLED`) y `fake` (tests). El núcleo nunca importa el
   SDK de un PSP. Un segundo proveedor (Antom) se añade como otro adaptador, sin tocar el núcleo.
3. **Rutas de organización, no de api-key.** La organización sale de la ruta y de la pertenencia del usuario,
   nunca del cuerpo. Las api-keys cuelgan de `enterprises`; los agentes usan las herramientas MCP con scopes
   `bezpay.read` y `bezpay.prepare`, que preparan pero no ejecutan dinero.
4. **Fiabilidad dentro de la base.** Idempotencia por clave y endpoint, buzón de entrada de webhooks del PSP con
   reintentos, libro de doble partida *append-only* y buzón de salida transaccional de eventos para los
   comercios. Así no hace falta cola externa.
5. **Lo que no se hace aquí:** saldos propios, transferencias entre usuarios, custodia, venta de BEZ a fiat.

## Consecuencias

- Se despliega con la API. Un fallo grave de BEZ-Pay afecta a la API entera; lo mitigan los límites
  (`BEZPAY_MAX_AMOUNT_MINOR`), la puerta `BEZPAY_ALLOW_LIVE` (apagada hasta D7) y el kill-switch.
- Extraerlo a un servicio más adelante es posible: las fronteras ya son el prefijo de tablas, el adaptador y las
  rutas `/organizations/:orgId/bezpay`.
- Los tests del núcleo corren contra un Postgres real (`BEZPAY_TEST_DATABASE_URL`), además de los unitarios del CI.
