# Fase 2 — Contratos y token

Fecha: 2026-12-05. Rama `feat/fase0-contencion`. No es una auditoría.
Sin transacciones en Amoy ni en mainnet, sin despliegues y sin push.
Cadena: solo lectura, Polygon (137) bloque 98506386; Amoy (80002) en fork local.
Fases anteriores: `FASE0_CONTENCION.md`, `FASE1_ESTADO_REAL.md`. Decisiones de red: `docs/adr/ADR-003-red-y-token.md`.

> El repositorio de GitHub es **público** (F0-10). No subir este documento mientras lo sea.

## Estado por punto de la fase

| Punto | Estado | Dónde |
|---|---|---|
| Plan de traspaso de roles y propiedad al multisig | ESCRITO y PROBADO en fork de Polygon; sin ejecutar | `script/HandoverHotWalletToSafe.s.sol` (4fd80235). Exige Safe con umbral ≥ 2 sin la Hot Wallet: depende de F0-2 |
| Control de emisión | ESCRITO y PROBADO (local y fork); sin auditar ni desplegar | `src/tokens/BEZEmissionController.sol` (ADR-003, opción C). Faltan topes y guardián |
| Redacción de comisión y quema | Hecho (abajo) y cifra falsa retirada | este documento; `api/services/agentService.js` |
| Contratos vulnerables | Plan (abajo). Ninguno de los corregidos está en cadena; el único vulnerable desplegado está vacío | — |
| GasTankVault y Paymaster en Amoy | ENSAYADO en fork local de Amoy; sin desplegar | `test-aa/PaymasterAmoyFork.t.sol` |
| Auditoría externa | Alcance definido (abajo); sin contratar | — |

## Comisión y quema

### Qué hay (VERIFICADO 2026-12-05)

- `BEZCoin` tiene `burn` y `burnFrom` que reducen `totalSupply` (fuente verificada en Sourcify, `onchain/BEZCoin.137.sol`).
- `api/config/tokenomics.js` calcula una comisión del **2,5 %** sobre el importe neto y la reparte en 1 % quema,
  0,7 % staking, 0,5 % tesorería DAO y 0,3 % liquidez. Es un **cálculo**: ningún código de la API, el SDK ni la web
  llama a `burn` ni transfiere esas partes.
- `totalSupply` = 3.000.000.000 BEZ en el bloque 98506386, igual que la oferta inicial: **no hay quema neta**.
- El panel de agentes mostraba «BEZ Burned» = gas de las transacciones × 0,0001. Era una cifra inventada.

### Cambio

- `api/services/agentService.js`: `bez_burned_24h` es `null` (no medido) y `total_burned` es `null` sin fuente, en
  vez de una estimación o un 0.
- `control-center/frontend/components/AgentsDashboard.tsx`: muestra «No medido».
- Prueba: `api/__tests__/services/agentService-quema.test.js` (falla con el código anterior, pasa con el nuevo).

### Texto exacto propuesto para web, documentación y ventas

> BEZ-Coin es un token ERC-20 en Polygon. El contrato permite quemar tokens: cada quema es una transacción pública
> que reduce la oferta total y se puede comprobar en Polygonscan. La plataforma cobra una comisión del 2,5 % sobre
> el importe de cada operación. **Hoy esa comisión no se quema**: el reparto entre quema, staking, tesorería y
> liquidez está definido pero no se ejecuta en cadena. Cuando se active, publicaremos cada quema con su transacción.

No usar «deflacionario», «oferta fija» ni cifras de BEZ quemados mientras (a) no haya quemas reales y (b) `mint`
siga sin tope (F0-5). El reparto vive fuera del token: es una política de BeZhas, no una regla del contrato.

### Para activarla (decisión de Yoel, no implementada)

Opción mínima: la comisión cobrada en BEZ llega a una dirección del Safe; una vez al mes el Safe (≥ 2 firmas) llama a
`burn(importe)` y la API lee el evento `Transfer(…, 0x0)` para mostrar la cifra. Sin contrato nuevo ni auditoría
adicional. Requiere antes cerrar F0-2.

## Contratos vulnerables

| Contrato | Hallazgo | En cadena | Código | Acción propuesta |
|---|---|---|---|---|
| LiquidityFarming 0x4C53…dD26 | SEC-03 (recompensas) | Sí, versión antigua sin pools; 0 BEZ y 0 POL (bloque 98506386) | Corregido (93b19c7e), con pruebas e invariantes | No añadir pools ni fondos. Si hace falta liquidez, desplegar la versión corregida tras auditoría y retirar la antigua (revocar el admin de la Hot Wallet) |
| StakingPool | SEC-04 | No | Corregido (9579ca14), `test/core/StakingPool.t.sol` | Desplegar solo tras auditoría y con owner el Safe |
| SmartWallet | SEC-05 | No | Corregido (55d792ef), `SmartWalletTest.t.sol` | Igual |
| MultiSigWallet | SEC-07 | No | Corregido (c74ed6e6): `unpause` por quórum | No desplegar: el multisig de BeZhas es el Safe. Proponer retirarlo del código |
| Paymaster (`src/wallet`) | SEC-08 | No | Corregido (03734ace) | Sustituido por `BeZhasVerifyingPaymaster` (ERC-4337 v0.8). Proponer retirarlo |
| BeZhasDEX | SEC-06 | No | Corregido (TWAP) | Desplegar solo con keeper (`docs/runbooks/DEX-KEEPER.md`) y auditoría. Usar Uniswap/QuickSwap si basta |
| BEZCoinV2 | SEC-02 | No (L2 2708) | Fuera de alcance (ADR-004) | — |
| Marketplace 0x1c06…A1fE | Fuente no identificada | Sí; 0 BEZ y 0 POL | — | Tratar como no auditado: no enviar fondos; identificar su fuente (F1-2) |

Ningún contrato desplegado con hallazgo conocido custodia fondos hoy. El riesgo está en el control (Hot Wallet como
admin u owner de todos ellos): lo cubre el traspaso.

## GasTankVault y Paymaster: ensayo de Amoy

| Comprobación | Resultado |
|---|---|
| EntryPoint v0.8 `0x4337…f108` en Amoy | Tiene código (bloque 54642074) |
| `FOUNDRY_PROFILE=aa forge test` (local + fork Amoy + fork Polygon) | 34 superadas, 0 fallos. Incluye firma ajena, calldata alterado tras firmar, ventana caducada o futura, organización suspendida, tope bajo, repetición, llamada que revierte y paymaster en pausa |
| `DeployGasTank.s.sol` en Anvil con fork de Amoy y BEZ simulado | Despliega y pasa sus comprobaciones (owner, signer, EntryPoint, BEZ) |
| Casos de fallo del script | Revierte con admin = clave de verificación y con un BEZ sin código |

En Amoy no existe BEZ: el despliegue real necesitaría un BEZ de pruebas o la bóveda con otro token.

Para desplegar en Amoy (requiere tu aprobación, transacción por transacción):

1. Clave de despliegue de pruebas en keystore de Foundry (`--account`), con POL de Amoy del faucet.
2. Admin: un Safe de Amoy con umbral ≥ 2 (el script solo lo exige en 137; en Amoy conviene igual).
3. Signer: dirección de la clave KMS (memoria: 0x80b8…5c7C) o una clave de pruebas distinta.
4. `forge script script/DeployGasTank.s.sol --rpc-url <amoy> --account <keystore> --broadcast --verify`.
5. Desde el Safe: `addStake`, `deposit` (≈ 1 POL), `setFeeRule`; luego una UserOp patrocinada de prueba.
6. Con confirmación: `deployments/80002.json` y la API de pruebas (`GAS_TANK_*`).

Coste en Amoy: POL de prueba, 0 €.

## Alcance propuesto de la auditoría externa

| Contrato | Motivo |
|---|---|
| `BEZEmissionController` | Pasa a ser owner del token: un fallo bloquea `mint`/`pause` o deja el tope revocable |
| `BeZhasVerifyingPaymaster` y `GasTankVault` | Gastan POL y BEZ de BeZhas por firma del servidor |
| `HandoverHotWalletToSafe` (script) | Revisión de que no deja ningún rol a la Hot Wallet |
| `RWAPrimarySale`, `RWARentDistributor`, `MarketplaceSettlement` | Mueven fondos de clientes (según CLAUDE.md la auditoría de los RWA se dio por resuelta el 2026-11-13; no he visto el informe en el repo) |
| Opcional: `LiquidityFarming`, `StakingPool`, `BeZhasDEX` | Solo si se van a desplegar |

Coste: NO ESTIMADO (pedir 2–3 presupuestos). Entregables a exigir: informe público, re-revisión de las correcciones,
commit auditado fijado.

## Pruebas ejecutadas (2026-12-05, equipo local)

| Suite | Resultado |
|---|---|
| API `pnpm run test:unit` | 2877 superadas, 0 fallos, 112 omitidas (212 suites) |
| Nueva prueba de quema, con el código anterior | 2 fallos (esperado) |
| Web `tsc --noEmit` | 0 errores |
| Contratos perfil `aa` | 34 superadas, 0 fallos |
| Contratos perfil por defecto | No repetido hoy tras estos cambios (no tocan Solidity); último: 1457 en `preflight.sh` |

## Riesgos abiertos

| ID | Riesgo | Severidad | Dueño | Fecha propuesta |
|---|---|---|---|---|
| F0-2 | Safe 1 de 3; bloquea el traspaso y el controlador | Crítica | Yoel | 2026-12-06 |
| F0-10 | Clave en el historial de un repo público | Crítica | Yoel | 2026-12-05 |
| F2-1 | Material comercial que hable de quema u oferta fija | Alta | Yoel | 2026-12-12 |
| F2-2 | Marketplace en cadena sin fuente identificada | Media | agente | 2026-12-19 |
| F2-3 | Auditoría externa sin contratar | Alta | Yoel | 2027-01-09 |
| F2-4 | `MultiSigWallet` y `Paymaster` antiguos siguen en el código y pueden desplegarse por error | Baja | agente | 2026-12-19 |

## No verificado

- Textos de marketing fuera de `control-center/frontend` (PDF, `marketing/`, Notion) que mencionen la quema.
- La fuente de `bez_burned` en Aegis.
- Otros titulares de roles en los contratos desplegados (solo se comprobó la Hot Wallet, el Safe y sus propietarios).
- Informe de la auditoría de los RWA citada en CLAUDE.md.

## Coste

0 €. Sin transacciones. Gas real: 0.

## Requiere aprobación

1. Commit local de estos cambios (sin push mientras el repo sea público).
2. Texto de comisión y quema para la web.
3. Despliegue de GasTankVault y Paymaster en Amoy (pasos 1–6).
4. Pedir presupuestos de auditoría con el alcance de arriba.
5. Retirar del código `MultiSigWallet` y `src/wallet/Paymaster.sol`.
6. Paso a F3. La puerta de F0 sigue abierta mientras F0-2 y F0-10 no se cierren.
