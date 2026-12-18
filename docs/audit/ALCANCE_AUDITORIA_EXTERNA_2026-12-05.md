# Alcance para la auditoría externa (2026-12-05)

Estado: **sin contratar**. El script de `BEZEmissionController` cambió después de `443bbac9` (topes fijados el 2026-12-05): la huella de abajo es la vigente; fijar el commit final al contratar. Commit a auditar: `443bbac9` (rama `feat/fase0-contencion`, no publicada).
El auditor recibe el código por canal privado: el repositorio de GitHub es público (F0-10).

## Ficheros (SHA-256)

| Fichero | Líneas | SHA-256 |
|---|---|---|
| `smart-contracts/src/tokens/BEZEmissionController.sol` | 195 | `11bd31a436d4cf665633cb206ff2d28ee8bf55d03d3e7532d69045f3af31d048` |
| `smart-contracts/src/gas/BeZhasVerifyingPaymaster.sol` | 192 | `7f2eef2f787b482d0587cadcf053c6cf50dba773e9d296e494c1f0a0ef03819a` |
| `smart-contracts/src/gas/GasTankVault.sol` | 151 | `60ffb172b6eb7262e6274e124fff5b5a338df49b37ae7b0876273b396b9f2d0d` |
| `smart-contracts/src/gas/IEntryPointV8.sol` | 27 | `63f2d9771506d9306085b10f93ca45ff485f871f0153452b915db78a9ce7a05c` |
| `smart-contracts/src/supplychain/TelemetryAnchor.sol` | 98 | `11ecd01fa7d003bd211967a0acd5725d11d16b94905c122a04dea3413e3fc1ca` |
| `smart-contracts/src/finance/RWAPrimarySale.sol` | 174 | `2e6c856812d876004b64f359772eb5cd4162726823bc6e9bd221eda319f205ca` |
| `smart-contracts/src/finance/RWARentDistributor.sol` | 233 | `2355a418448e80db73a65e7bcd615c0d4e0189d966e7de0aa7afcee947ef7285` |
| `smart-contracts/src/core/MarketplaceSettlement.sol` | 192 | `d28f1a0aeeb798147b06684acfded7aa39f3ca9a84b3a5c8e78cea90beb58bb1` |
| `smart-contracts/script/HandoverHotWalletToSafe.s.sol` | 170 | `57d72108b33ae2537d5f02e471de5c84b78cebc6d40bd5da1fddf82cfc147e23` |
| `smart-contracts/script/DeployBEZEmissionController.s.sol` | 65 | `c27697a586d635f7c0044ec3cca6825b78e7c283551a59ddc03d26eedf374f3a` |
| `smart-contracts/script/DeployGasTank.s.sol` | 90 | `76e5fddc7dfee31c36b5249756e9cccbaca425360a99b133219ed0c2f1823062` |

## Parte fuera de cadena que debe revisarse con los contratos

`api/services/gasTank/` (política, reservas, firma, conciliador) y `api/services/chainWatch/`.

## Preguntas concretas

| Pieza | Pregunta |
|---|---|
| `BEZEmissionController` | ¿Puede saltarse algún tope o retardo? ¿Puede quedar el token sin owner operativo? Topes a revisar: 30 M BEZ/30 días, 300 M acumulados, 72 h, 60 días |
| `BeZhasVerifyingPaymaster` | No tiene límite acumulado en cadena: la pérdida ante clave firmante comprometida es el depósito. ¿Hace falta un cupo en el contrato? ¿Cumple ERC-7562? |
| `GasTankVault` | Reutilización de vouchers, tope diario, `rescue` |
| Reservas y conciliador | ¿Queda algún camino para patrocinar sin cargo? (reorganizaciones, cursor inicial, caducidad) |
| Script de traspaso | ¿Queda algún rol en la Hot Wallet? |
| RWA y marketplace | Custodia de fondos de clientes; falta en el repo el informe citado en `CLAUDE.md` |

## Entregables a exigir

Informe con severidades, re-revisión de las correcciones y commit final fijado. Coste: NO ESTIMADO.
