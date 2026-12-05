# Fase 5 — Producción

Fecha: 2026-12-05. Rama `feat/fase0-contencion`. Commits locales; sin push, sin despliegues y sin transacciones.
**Veredicto: no apto para mainnet.** El código pasa la comprobación local; las puertas de abajo siguen abiertas.

> El repositorio de GitHub es **público** (F0-10). No subir este documento mientras lo sea.

## Puertas

| Requisito | Estado | Evidencia |
|---|---|---|
| Auditoría externa cerrada | PENDIENTE: sin contratar | `docs/audit/ALCANCE_AUDITORIA_EXTERNA_2026-12-05.md` |
| Runbook de pausa y reversión | ESCRITO; sin ensayar en producción | `docs/runbooks/PAUSA-Y-REVERSION.md` |
| Monitorización | PARCIAL: `scripts/vigia-cadena.js` probado; sin programar en ningún servidor | abajo |
| Límites de gasto del paymaster | HECHO en código; sin valores fijados ni paymaster desplegado | abajo |
| Safe con umbral ≥ 2 (F0-2) | ABIERTO: umbral 1 (bloque 98512890) | vigía |
| Clave expuesta en repo público (F0-10) | ABIERTO | F0 |
| Dictamen legal (F4-1, F4-2) | PENDIENTE | `FASE4_REVISION_LEGAL.md` |

## Fallos encontrados y corregidos

| Fallo | Efecto | Corrección |
|---|---|---|
| `sponsor/release` devolvía el saldo con la firma aún válida | Gas gratis a costa del depósito de BeZhas | La reserva firmada se mantiene hasta que el conciliador pasa su validez en cadena |
| Un reintento liberaba y volvía a reservar | Sin saldo para la segunda, la primera firma quedaba sin respaldo | Se amplía la reserva; con otra comisión, 409 |
| La caducidad usaba el reloj del servidor | Con el conciliador atrasado, la operación no se cobraba | Caducidad por la marca del bloque ya liquidado |
| Tope diario comprobado fuera de la transacción | Peticiones simultáneas lo saltaban | Comprobación con candado dentro de la reserva |
| No había tope global ni parada de emergencia del patrocinio | — | `GAS_TANK_GLOBAL_DAILY_CAP_CREDITS` (obligatorio en producción) y kill switch `rail:gas_sponsor` |
| (F4) Límite de 24 h de puentes no atómico | Sin efecto hoy: no hay puentes | Transacción con candado |

El Gas Tank no está desplegado: ninguno de estos fallos se ha podido explotar en Polygon.

## Vigía (Polygon, solo lectura, bloque 98512890)

Código de salida 2. `SAFE_UMBRAL_BAJO` (crítica) y `HOT_WALLET_ES_PROPIETARIA` (alta).
Owner del token = Safe; oferta 3.000.000.000 BEZ; token sin pausa; Hot Wallet ≈ 33,85 POL.

## Pruebas (VERIFICADO 2026-12-05)

| Prueba | Resultado |
|---|---|
| `deploy/gcp/preflight.sh` con fork de Polygon, sobre 443bbac9 | APTO (cubre raíz, API, agentes, web y contratos; no el Hub ni otras SubApps) |
| API | 189 skipped, 3027 passed, 3216 total |
| Web | 234 passed, 234 total |
| Contratos | 1457 superadas, 0 fallos |
| Gas Tank y vigía contra Postgres desechable con las migraciones hasta la 089 | 16 suites, 149 superadas |
| HawkScan (DAST) | No ejecutado: falta `HAWK_API_KEY` |

## Riesgos abiertos

| Id | Riesgo | Dueño | Fecha propuesta |
|---|---|---|---|
| F5-1 | El vigía no corre solo | Yoel + agente | al volver la web |
| F5-2 | Sin `GAS_TANK_START_BLOCK` el conciliador pierde eventos anteriores al primer arranque | agente | antes de activar el Gas Tank |
| F5-3 | Con el conciliador parado, el saldo reservado de los clientes no se libera (preferido a regalar gas) | Yoel | alarma descrita en el runbook |
| F5-4 | Topes sin valor: global, por organización, depósito y `maxCostPerOp` | Yoel | antes del despliegue |

## Requiere aprobación

Publicar el código (repo privado), desplegar en GCP y cualquier transacción en Amoy o Polygon.
