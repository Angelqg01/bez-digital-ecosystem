# ADR-003 · Red y token

- **Estado:** red y token decididos por Yoel (2026-12-05). Control de emisión: propuesto, pendiente.

## Contexto

BEZ-Coin es `BEZCoin` en Polygon (0xEcBa873B534C54DE2B62acDE232ADCa4369f11A8), verificado en Sourcify.
No es actualizable (sin proxy EIP-1967). Su único control es `owner`: el Safe 0x3EfC…e8a3, hoy 1 de 3.
`mint` no tiene tope. Evidencia en `docs/arquitectura-blockchain/FASE1_ESTADO_REAL.md`.

## Decisión

BEZ sigue siendo ERC-20 en Polygon PoS. Sin migración, sin redespliegue, sin L1 ni moneda nativa
nueva. Gas en POL, patrocinado al cliente (ERC-4337) cuando el Paymaster esté auditado.

## Control de emisión (a elegir en fase 2)

| Opción | Qué logra | Coste y límite |
|---|---|---|
| A. Subir el umbral del Safe (2 de 3 o más) | Quita el punto único de fallo. Inmediato, sin contratos nuevos | La emisión sigue sin tope. Necesaria en cualquier caso |
| B. `owner` → Timelock gobernado por el Safe | Toda emisión se ve antes de ejecutarse | También retrasa `pause`: no hay rol de pausa separado |
| C. `owner` → contrato controlador con tope y pausa rápida | Tope y retardo para `mint`, pausa inmediata | Contrato nuevo y auditoría externa; si permite cambiar el owner, el tope es revocable |
| D. `renounceOwnership` | Oferta nunca ampliable | Irreversible; se pierde también la pausa |

Propuesta: A ya; C tras auditoría. D no recomendada.

C está implementada en `smart-contracts/src/tokens/BEZEmissionController.sol` (sin auditar ni
desplegar): máximo por ventana de 30 días y acumulado inmutables, retardo de 48 h o más para `mint`,
pausa por administrador o guardián, y salida de la propiedad solo tras 30 días o más.

Topes fijados el 2026-12-05 en `script/DeployBEZEmissionController.s.sol`:

| Parámetro | Valor | Lectura |
|---|---|---|
| Máximo por ventana de 30 días | 30.000.000 BEZ | 1 % de la oferta; dilución máxima 0,99 % por ventana (hasta 1,96 % a caballo entre dos) |
| Máximo acumulado | 300.000.000 BEZ | 10 % de la oferta; oferta máxima 3.300 M |
| Retardo de emisión | 72 h | Mínimo del contrato: 48 h |
| Retardo para sacar la propiedad | 60 días | Mínimo del contrato: 30 días |

Hoy no se prevé emitir: el Safe tiene el 96,67 % de la oferta y la Hot Wallet cubre la entrega de BEZ
comprado con FIAT durante 75 meses (fase 4, E5). Pendiente de Yoel: guardián y auditoría.

## Consecuencias

- La comisión y la «quema» viven fuera del token: hay que implementarlas y publicarlas como se ejecuten.
- No anunciar oferta fija mientras exista `mint` sin tope.

## Condiciones para reabrir

Requisito de cliente o regulatorio imposible en Polygon, o coste/indisponibilidad medidos que rompan
el modelo, con TCO de la alternativa.
