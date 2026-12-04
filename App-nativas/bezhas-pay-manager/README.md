# BeZhas Pay (`pay.bezhas.com`)

Frontend de BEZ-Pay: Vite + React 19. Tiene dos partes, que comparten sesión con el resto de SubApps
(`../_shared/BezhasAuthProvider.jsx`).

| Ruta | Qué es |
|---|---|
| `/` | Compra de BEZ-Coin con tarjeta (Stripe) para la wallet de la persona. Usa `/api/gateway/v1/payments/*`. La **venta** de BEZ a fiat no existe: la API responde 501 `not_available` hasta tener la respuesta legal (MiCA). |
| `/comercio` | Panel del comercio. Las organizaciones cobran a sus clientes con **su** cuenta de Stripe Connect. Pestañas: Resumen, Pagos, Enlaces de pago, Devoluciones (doble aprobación), Conciliación y Webhooks. Usa `/api/organizations/:orgId/bezpay/*`. |
| `/c/:token` | Redirección a la página alojada de un enlace de pago (`/c/bzl_…` la sirve la API). |

BeZhas nunca tiene el dinero de los comercios: el cobro va a la cuenta conectada de Stripe del comercio y aquí
sólo se ve y se gestiona. Plan y estado por fases: [`docs/developer/BEZ_PAY_PLAN_IMPLEMENTACION.md`](../../docs/developer/BEZ_PAY_PLAN_IMPLEMENTACION.md).
Contrato de la API: [`docs/developer/openapi/bezpay.yaml`](../../docs/developer/openapi/bezpay.yaml).

## Desarrollo

```bash
pnpm install
pnpm dev --port 3017      # proxya /api y /c/bzl_ a la API local (localhost:3001)
pnpm test                 # node --test: formato de importes, cliente de la API, precio
pnpm build
```

En desarrollo la base de la API es el mismo origen (proxy de Vite), así que nunca habla con producción.
En el build, `VITE_API_URL` fija la API.

Para ver el panel con datos sin Stripe, usa la **cuenta demo** con la API local en Docker:

```bash
../../scripts/dev/bezpay-demo.sh create   # persona admin + organización «BeZhas Demo Dev» con datos de ejemplo
../../scripts/dev/bezpay-demo.sh inject   # JavaScript de sesión para pegar en la consola de localhost:3017
```

Los pagos van contra el proveedor simulado `demo` (checkout con «Pagar (simulado)» y «Rechazar tarjeta»). Sólo
existe con `BEZPAY_DEMO_ENABLED=true` y nunca en Cloud Run.

## Código

- `src/merchant/`: el panel del comercio. `api.js` (cliente sin React, con validación de ids), `format.js`
  (importes en unidades menores sin float, etiquetas y tonos), `Comercio.jsx` y sus tests en `merchant.test.mjs`.
- `src/App.jsx`: rutas y la página de compra de BEZ.
- `src/price.js`: precio de BEZ para la compra.

## Despliegue

Servicio `bezhas-pay` en Cloud Run detrás del balanceador (`deploy/gcp/deploy-subapps.sh`, lista `SUBAPPS` de
`deploy/gcp/config.env`).
