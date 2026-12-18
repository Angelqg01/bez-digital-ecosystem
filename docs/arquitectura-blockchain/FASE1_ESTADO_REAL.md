# Fase 1 — Estado real y base de pruebas

Fecha: 2026-12-05. Rama `feat/fase0-contencion` (sobre 670345bf + 1e760b55). No es una auditoría.
Cadena: solo lectura, Polygon (137), RPC publicnode, bloques 98504651–98504856. Fuentes: Sourcify, API pública de GitHub.

> El repositorio de GitHub es **público**. No subir este documento ni FASE0 mientras lo sea.

## Pruebas

| Suite | Resultado | Dónde |
|---|---|---|
| Contratos (`forge test`, perfil por defecto, forge 1.7.1) | 1439 superadas, 0 fallos, 116 suites | Equipo local, 2026-12-05 |
| API (Jest, sin e2e ni integración, Node 26.13.1) | 2875 superadas, 0 fallos, 112 omitidas; 211 suites, 3 omitidas | Equipo local, 2026-12-05 |
| Perfil `aa`/fork, e2e, integración, frontend, SDK, tx-signer | No ejecutadas | — |

Los 18 fallos vistos antes en la VM no se reproducen en el equipo: eran del entorno.

CI: `ci.yml` pasó en el último push a `main` (c77f39b4, 2026-10-21). La rama actual va 478 commits
por delante de `origin/main` y `ci.yml` solo corre en push a main/master/develop/monorepo o en PR:
**no he visto ejecución de CI sobre el código actual**. `security-audit.yml` en `main` falla
(2026-12-01 a 12-04) en «Fail on Critical Vulnerabilities» de dependencias.

## Contratos en Polygon

DESPLEGADO = hay código en la dirección. La columna de fuente indica cuánto se ha cotejado.

| Contrato | Dirección | Control | Fuente frente a cadena |
|---|---|---|---|
| BEZCoin (token) | 0xEcBa873B534C54DE2B62acDE232ADCa4369f11A8 | owner = Safe 0x3EfC…e8a3 | VERIFICADO (Sourcify exact_match). Copia en `onchain/BEZCoin.137.sol`; no existía en el repo |
| QualityEscrow | 0x3088573c025F197A886b97440761990c9A9e83C9 | admin: Hot Wallet | VERIFICADO (Sourcify); sin cambios de lógica frente a `App-nativas/Bezhas-Hub/src/quality-oracle/` (ignorando comentarios, imports y pragma) |
| AdminRegistry | 0xfCe2F7dcf1786d1606b9b858E9ba04dA499F1e3C | owner: Hot Wallet | VERIFICADO (Sourcify); igual criterio, `Bezhas-Hub/src/admin/` |
| RWAFactory activos | 0xa7e6656eFA45EB59ca247aa15F883330692C0d9A | owner: Hot Wallet | Coincide con `sdk/artifacts` salvo metadatos y 40 bytes de immutables |
| RWAFactory industrial | 0x5F999157aF1DEfBf4E7e1b8021850b49e458CCc0 | owner: Hot Wallet | Igual que la anterior |
| NFTOffers | 0x0C9Bf667b838f6d466619ddb90a08d6c9A64d0A4 | owner: Hot Wallet | Coincide con `sdk/artifacts` salvo metadatos y 160 bytes de immutables |
| GovernanceSystem | 0x304Fd77f64C03482edcec0923f0Cd4A066a305F3 | admin: Hot Wallet | PARCIAL: 32/32 selectores de la versión de `Bezhas-Hub/src`; la de `smart-contracts/src/core` es otra (2/51) |
| LiquidityFarming | 0x4C5330B45FEa670d5ffEAD418E74dB7EA5ECdD26 | admin: Hot Wallet | PARCIAL: 38/39 selectores de `Bezhas-Hub/src`; la de `smart-contracts/src/core` es otra (9/23) |
| Marketplace | 0x1c061A896E0ac9C046A93eaf475c45ED5Bd8A1fE | owner: Hot Wallet | NO VERIFICADO: no coincide con las fuentes candidatas |

«admin» = `hasRole(DEFAULT_ADMIN_ROLE)` verdadero para la Hot Wallet y falso para el Safe y los otros
dos propietarios del Safe. No se han enumerado otros posibles administradores.

Consecuencia: `smart-contracts/` no es la fuente de lo desplegado en varios casos, y sus pruebas
no demuestran nada sobre el código antiguo que está en cadena.

## Token y custodia

- `mint` es `onlyOwner` **sin tope**; hay `pause`; `burn`/`burnFrom` queman de verdad. Sin roles,
  sin `treasuryDAO` y sin proxy EIP-1967.
- Safe 1.4.1, **umbral 1 de 3**, nonce 11. Una sola de las tres claves puede acuñar, pausar,
  cambiar el propietario y mover los fondos. Una de ellas es la Hot Wallet.
- Oferta: 3.000.000.000 BEZ. Safe ≈ 2.900.000.000; Hot Wallet 100.000.000. Entre las dos suman
  toda la oferta salvo menos de 0,000001 BEZ (bloque 98504651).
- `api/config/tokenomics.js` define 100 pb de quema; no encontré llamadas a `burn` en
  `api/services`, `api/routes`, los hooks del frontend ni `sdk/src`.

## Componentes fuera de cadena y sin desplegar

| Componente | Estado | Evidencia / falta |
|---|---|---|
| API | ESCRITO y PROBADO (unitario) | Producción no verificable hoy (ver abajo) |
| Web y SubApps | ESCRITO | `bezhas.com`, `api.`, `hub.`: TLS cortado y HTTP sin respuesta a las 10:27 CET; DNS → 136.82.18.96 (Google). Resto de subdominios probados: sin respuesta. Causa no determinada |
| ERP SAP S/4HANA y SAP B1 | ESCRITO; pruebas unitarias sin ERP | Lee 5 tipos; escribe factura |
| ERP Odoo | ESCRITO; pruebas unitarias sin ERP | Lee 5 tipos; escribe factura y asiento |
| ERP Dynamics | ESCRITO, solo lectura | factura, pedido, albarán, activo |
| ERP NetSuite | ESCRITO, solo lectura | factura, pedido, albarán |
| GasTankVault y Paymaster ERC-4337 | ESCRITO y PROBADO (local) | No figuran en `deployments/`; sin auditoría externa |
| RWAPrimarySale, RWARentDistributor, MarketplaceSettlement | ESCRITO y PROBADO (local) | Sin desplegar según CLAUDE.md |
| L2 2708 | ESCRITO | `deployments/2708.json` repite direcciones entre contratos distintos e incluye la primera dirección por defecto de Anvil: no sirve como prueba de despliegue. Ver ADR-004 |
| tx-signer, SubApps restantes, base de datos de producción, migraciones 049-051 | NO VERIFICADO | — |

Ningún conector ERP tiene en el repo prueba contra sandbox o cliente. Para marcarlo PROBADO hace
falta un registro fechado de lectura y escritura por conector.

## Riesgos abiertos

| ID | Riesgo | Severidad | Dueño | Fecha propuesta |
|---|---|---|---|---|
| F0-10 | Clave privada con formato real en el historial de un repo público | Crítica | Yoel | 2026-12-05 |
| F0-2 | Safe 1 de 3 sobre token sin tope y ≈96,7 % de la oferta | Crítica | Yoel | 2026-12-06 |
| F0-6 | Hot Wallet (una clave) controla 8 contratos o permisos y firma en el Safe | Crítica | Yoel | 2026-12-12 |
| F0-11 | Web y API sin respuesta | Alta | Yoel | 2026-12-05 |
| F0-12 | Dependencias críticas en `main` (corregidas en local, e475c5b6; sin subir) | Alta | Yoel + agente | 2026-12-12 |
| F1-1 | Código actual sin CI | Media | Yoel (autorizar PR) | 2026-12-19 |
| F1-2 | Fuentes desplegadas dispersas; Marketplace sin identificar | Media | agente | 2026-12-19 |
| F1-3 | ERP sin evidencia contra sistemas reales | Media | Yoel | 2027-01-09 |

## Cambios locales posteriores (2026-12-05)

Sin push, despliegue ni transacciones.

| Cambio | Commit | Comprobación |
|---|---|---|
| Dependencias críticas | e475c5b6 | 0 críticas; raíz, api y web sin altas; Hub con 7 altas |
| Traspaso Hot Wallet → Safe y control de emisión | 4fd80235 | 6 pruebas en fork y 12 locales |
| Comprobación previa y secretos de despliegue | e9f5c6fc | `deploy/gcp/preflight.sh`: APTO (api 2942, agent-lib 234, web 234, contratos 1457) |

`preflight.sh` comprueba el código; no cierra los riesgos de custodia ni la clave expuesta.

## Coste

Sin transacciones ni servicios contratados. Gas: 0.

## Requiere aprobación

Commit de estos documentos (sin push mientras el repo sea público), y el paso a la fase 2.
La puerta de la fase 0 sigue abierta: hay críticos sin cerrar.
