# Productos y funciones en desarrollo — BeZhas

Fecha: 2026-12-05. Rama `feat/fase0-contencion` (f256d651).
Fuentes: `CLAUDE.md`, `docs/arquitectura-blockchain/FASE0…FASE5`,
`docs/developer/PLAN_DESARROLLO_SUBAPPS_PAY_ENERGY_GAS_GENESIS.md`,
`docs/developer/BEZ_PAY_PLAN_IMPLEMENTACION.md`, `docs/developer/MARKETPLACE_PRODUCCION.md`,
`docs/developer/HUB_BACKEND_MIGRACION.md` y notas de sesiones anteriores.

> Contexto: desde el 2026-12-04 `*.bezhas.com` está caído porque GCP volvió a
> quedarse sin facturación. «En producción» significa «desplegado», no «accesible hoy».
> Nada de esta rama está subido ni desplegado.

Leyenda de estado: **Prod** desplegado · **Local** hecho y probado en local, sin desplegar ·
**Parcial** a medio construir · **Maqueta** solo interfaz o datos de ejemplo · **Bloqueado** espera
una decisión externa (legal, auditoría, multisig).

---

## 1. SubApps

| SubApp | Carpeta | Estado | Qué falta |
|---|---|---|---|
| **BeZhas Pay** (compra de BEZ) | `App-nativas/bezhas-pay-manager` | Prod (`pay.bezhas.com`) | Fase 1 de área de cliente hecha en local (Mis pedidos, detalle, recibo; 670345bf). Factura de Stripe pendiente. Fase 2 KYC real dentro de Pay. Fase 4 venta y envío de BEZ: **Bloqueada** (MiCA, F4-1) |
| **BEZ-Pay para comercios** (Stripe Connect) | `api/services/bezpay/`, panel `/comercio` | Local | Fases 1-7 escritas (libro de doble partida, enlaces de pago, devoluciones con doble aprobación, conciliación diaria, herramientas MCP, webhooks salientes, cuenta demo). Sin probar en Stripe test; `BEZPAY_ALLOW_LIVE` apagado hasta dictamen. Decisiones D2-D7 abiertas |
| **Gas Tank Manager** | `App-nativas/gas-tank-manager` | Local | Ledger, recarga Stripe, reservas y conciliador, límites de gasto y kill switch (443bbac9). Paymaster ERC-4337 y `GasTankVault` sin desplegar; ensayo en Amoy pendiente de clave con POL. Sin ruta en el balanceador. Faltan rutas `/gateway/v1/gas/*`, relayer vía `tx-signer`, pantallas Alerts y Members, valores de topes (F5-4) |
| **BEZ Energy** (VPP) | `App-nativas/bez-energy` | Prod sin equipos | Fase 0 hecha (no inventa telemetría). Fase 1 piloto con grupo electrógeno real, fase 2 contratos, fase 3 control y arbitraje, fase 4 comercial (legal) |
| **BZ Genesis** (salud tokenizada) | `App-nativas/BZ Genesis` | Maqueta | Plan G0-G5 con 12 módulos: cadena de frío y notarización (G1), credenciales W3C y leasing de equipos médicos (G2), `HealthConsentSBT` y bóveda FHIR (G3), compute-to-data (G4), socios regulados (G5). Requiere DPO y evaluación de impacto |
| **Bezhas Hub** | `App-nativas/Bezhas-Hub` | Prod | Migración Mongo → Postgres: 021-033 hechas. Quedan logística, `product`, `IndexedEvent`, `Payment`, `VIPSubscription` y `mockModels`; firma de admin sin nonce en `pluginRoutes`. 7 vulnerabilidades altas de dependencias |
| **BZ Capital / DeFi** | `App-nativas/BZ Capital` | Prod (`capital…/defi`) | Pantallas de rentas RWA (`/defi/rwa/rentas`) a la espera de los contratos de RWA |
| **BEZ Wallet** | `App-nativas/bez-wallet`, `bezhas-wallet-extension` | Prod | Transferencias patrocinadas por el Gas Tank (fase C) |
| **BZ PureScan**, **BZ CargoLink** | `App-nativas/BZ PureScan`, `BZ CargoLink` | Prod | Anclajes patrocinados por el Gas Tank vía relayer |
| **Edge Node Manager**, **BEZ Vision Scan**, **BZ Prestige**, **BZ Sphere** | `edge-node-manager`, `bez-vision-scan`, `BZ Prestige`, `BZ Sphere` | Maqueta | Prototipos con datos de ejemplo; no publicar hasta tener datos reales (Prestige tiene un Cloud Run antiguo sin ruta) |

## 2. Contratos inteligentes (escritos, sin auditar ni desplegar)

| Contrato | Para qué | Bloqueo |
|---|---|---|
| `BEZEmissionController` | Topes y retardo de emisión como owner de BEZCoin (ADR-003) | Auditoría + Safe ≥ 2 (F0-2, F0-5) |
| `BeZhasVerifyingPaymaster` + `GasTankVault` | Patrocinio de gas ERC-4337 | Auditoría; ensayo en Amoy |
| `TelemetryAnchor` | Raíz en cadena del anclaje ERP y telemetría | Auditoría (F3-2) |
| `RWAPrimarySale` | Venta primaria de fracciones RWA pagada en BEZ, sin custodia | Despliegue (`DeployRWAFinance.s.sol`) |
| `RWARentDistributor` | Reparto de rentas RWA por árbol de Merkle | Despliegue |
| `MarketplaceSettlement` | Cobro en BEZ del API Marketplace, pull payment sin custodia | Auditoría |
| `HealthConsentSBT` | Consentimiento sanitario no transferible (Genesis G3) | Sin escribir |
| Script `HandoverHotWalletToSafe` | Traspasa owner y roles de la Hot Wallet al Safe | Probado en fork; espera Safe ≥ 2 |

## 3. Plataforma, API e integraciones

| Función | Estado | Pendiente |
|---|---|---|
| **API Marketplace** con Hot Wallet de tesorería (≥ 2 firmas, `tx-signer`) | Local | Desplegar `MarketplaceSettlement` y migraciones |
| **Anclaje ERP** (sal + hoja de Merkle) | Local (fase 3) | Inactivo hasta `TelemetryAnchor`; clave dedicada `ERP_ANCHOR_KEY` |
| **Webhooks con marca de tiempo** y **OpenAPI** | Local (fase 3) | Retirar la cabecera de firma antigua el 2027-03-01 (F3-1) |
| **Auditoría de llamadas MCP** | Local | Política de retención (F3-5) |
| **Conciliación del gas** | Local | `GAS_TANK_START_BLOCK` (F5-2) |
| **Vigía de cadena** (`api/scripts/vigia-cadena.js`) | Local, probado | Programarlo en un servidor (F5-1) |
| **Firma poscuántica ML-DSA** | Corregida (1e760b55) | `BEZHAS_PQC_SEED` en producción; no anunciarla como protección |
| **Política de puentes** (ADR-005) y **bridge a BNB Chain** | Diseño | Sin contrato BEZ en BNB; código de puentes sin exponer |
| **BeZhas L2 (2708)** | Código y config, sin uso | Destino decidido en ADR-004; no es producción |
| **Chat con pagos** (BEZ por Checkout, login por email) | Parcial | Migraciones 061-064 y webhook de Stripe en producción |
| **Brain / conocimiento unificado** (pasos 1-4) | Prod 1-3 | PRs #108-#111 por revisar |
| **OPERANT** (agentes de gestión, 4 planes) | Prod | IA local por túnel con Claude de respaldo |
| **KYC con Didit** | Parcial | Flujo dentro de Pay y desbloqueo de límites |
| **SDK** `@bezhas/sdk` y **agent-lib** | En uso | — |

## 4. Puertas antes de mainnet (fase 5: «no apto para mainnet»)

| Id | Puerta | Estado |
|---|---|---|
| F0-2 | Safe `0x3EfC…e8a3` con umbral ≥ 2 y sin la Hot Wallet | Abierto (umbral 1) |
| F0-10 | Clave `AI_SIGNER_PRIVATE_KEY` en el historial del repo público | Abierto: tratar como comprometida |
| F0-11 | `*.bezhas.com` sin respuesta (facturación GCP) | Abierto |
| F2-3 | Auditoría externa de contratos (alcance escrito, commit 443bbac9) | Sin contratar |
| F4-1, F4-2 | Dictamen legal MiCA (venta de BEZ por FIAT, posible CASP) | Pendiente, 2027-01-31 |
| F5-4 | Valores de topes del paymaster | Sin fijar |
| — | Runbook de pausa y reversión | Escrito, sin ensayar |

> El repositorio de GitHub es público: este fichero cita riesgos de seguridad abiertos.
> No subirlo mientras lo sea.
