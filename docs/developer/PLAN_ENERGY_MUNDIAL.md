# BeZhas Energy a nivel mundial

> Estado a 2026-12-12. Nada de esto está desplegado.

## Principio

Una plataforma, con funciones que se abren país a país.

| Capa | Funciones | Dónde |
|---|---|---|
| Universal | Conectar plantas, telemetría firmada, histórico, trazabilidad horaria | Cualquier país |
| Por mercado | Precios, previsión y optimización de batería | Donde haya conector de precios (hoy sólo España: OMIE y REE) |
| Regulada | P2P, certificados, tokenización | Sólo países abiertos con dictamen legal |

## Hecho

- **Pagos comprobados en cadena** (`api/services/energyPayment.js`): Transfer de BEZ en Polygon con pagador,
  destinatario, importe, confirmaciones y sin reutilizar la transacción.
- **P2P cerrado por defecto** (`api/config/energy-markets.js`): sólo entre plantas con país verificado por un
  administrador y dentro del mismo país abierto.
- Migración `091_energy_markets.sql` (país de cada planta).
- **Precios europeos** (`api/services/entsoeService.js`): `GET /api/energy/market/day-ahead?zone=DE` y
  `/market/zones`. Probado sólo con respuestas de ejemplo, no contra ENTSO-E. Italia no está incluida.
  La app tiene selector de zona en el panel de mercado y el arbitraje usa la zona pedida
  (`/arbitrage/status?zone=`); el bucle usa `VPP_ARBITRAGE_ZONE` (por defecto `ES`). Las alertas y la red
  (REE) siguen siendo sólo de España. Zonas sin precio en euros quedan sin recomendación.

## Para activarlo

| Variable | Para qué |
|---|---|
| `POLYGON_RPC_URL` o `ENERGY_PAYMENT_RPC_URL` | Leer pagos |
| `ENERGY_TREASURY_ADDRESS` | Cobro de créditos. Usar una dirección **dedicada**: si recibe otros pagos, podrían acreditarse dos veces |
| `ENTSOE_API_TOKEN` | Precios europeos. Se pide registrándose en ENTSO-E Transparency; revisar sus condiciones de reutilización antes de revender datos |
| `ENERGY_P2P_MARKETS` | Países abiertos (`PT,DE`). Vacía = ninguno |

## Fases

| Fase | Entrega | Puerta para pasar |
|---|---|---|
| 1. Piloto | Un cliente industrial con un equipo físico real | Producción en pie; 30 días de datos firmados |
| 2. Multimercado | Interfaz de conector de precios por país (ENTSO-E para Europa; uno por cada otro mercado), moneda y zona horaria por planta, campo país en el alta de la app | Licencia de uso de cada fuente de datos |
| 3. Trazabilidad | Anclaje horario en Polygon y exportación compatible con EnergyTag | Contrato de anclaje auditado y desplegado |
| 4. Primer país P2P | Un solo país, con su figura legal y su gestor de red | Dictamen de ese país (energía, fiscalidad, MiCA y RGPD) |
| 5. Liquidación sin riesgo | Contrato escrow en BEZ: pago contra lectura del contador, reembolso si no hay entrega | 2 auditorías externas |
| 6. Más países | Repetir la fase 4 por país | Dictamen por país |

## Límites de lo construido

- La compra P2P **no garantiza la entrega**: no hay contador ni escrow. Si dos compradores pagan la misma
  oferta, el segundo paga al vendedor y la API lo rechaza; la devolución queda entre ellos. La fase 5 lo resuelve.
  **No abrir ningún país antes.**
- `P2PEnergyMarket.sol` liquida en la moneda nativa (POL), no en BEZ: no sirve para la fase 5 tal como está.
- `purchaseCreditsOnChain` (app Energy) llama a `buyCredits`, que no existe en el contrato. No se usa.
- Quien entra con correo y paga desde una smart wallet puede tener una dirección de sesión distinta de la
  pagadora: el pago se rechazaría.
- El alta de plantas en la app aún no pide el país.
- Hay países donde la venta entre particulares o el uso de criptoactivos está prohibido. «Mundial» significa
  disponible en todo el mundo la capa universal, no las funciones reguladas.
