---
estado: vigente
dominio: seguridad
revisado: 2026-12-05
---

# Pausa, reversión y vigilancia

Nada de esto se ejecuta solo. Cada transacción en Polygon la firma una persona.

## Vigilancia

`cd api && node scripts/vigia-cadena.js` — solo lectura. Código 0 sin avisos, 1 avisos, 2 crítico, 3 no se pudo leer.
En GCP: `./deploy/gcp/16-vigia.sh job` lo programa cada 15 min y `ALERT_EMAIL=… ./deploy/gcp/16-vigia.sh alerta`
manda un email cuando una pasada no sale con 0. Con el paymaster configurado y `DATABASE_URL`, vigila también
el atraso del conciliador.

| Aviso | Primera acción |
|---|---|
| `EMISION_DETECTADA`, `OWNER_TOKEN_CAMBIADO` | Si no es una emisión aprobada: pausa del token y kill switch global en LOCKDOWN |
| `SAFE_UMBRAL_BAJO`, `HOT_WALLET_ES_PROPIETARIA` | Subir el umbral y sustituir la Hot Wallet (`script/ensayo-safe-propietarias.sh` lo ensaya) |
| `PAYMASTER_FIRMANTE_NO_AUTORIZADO`, `PAYMASTER_OWNER_CAMBIADO` | Pausar el paymaster y revisar quién cambió el rol |
| `PAYMASTER_DEPOSITO_EXCESIVO` | Retirar el exceso con `withdrawTo`: el depósito es la pérdida máxima si se compromete la clave firmante |
| `CONCILIADOR_ATRASADO`, `CONCILIADOR_SIN_CURSOR` | Revisar los logs de `bezhas-api` (`[gasTank] conciliador`). Mientras dure, las reservas firmadas no se liberan |
| `EMISION_ANUNCIADA`, `MIGRACION_ANUNCIADA` | Si no está aprobada: vetarla como guardián en `/admin/profile` → Emisión BEZ (hay al menos 72 h o 60 días) |
| `CAMBIO_GUARDIAN_ANUNCIADO`, `GUARDIAN_INESPERADO`, `TOPES_DISTINTOS` | El guardián no puede vetar un cambio de guardián: pausar el token y cancelar desde el Safe |
| `SIN_LECTURA` | Cambiar `POLYGON_RPC_URL` y repetir; no darlo por bueno |

Atraso del conciliador del Gas Tank (mientras dure, las reservas firmadas no se devuelven): el vigía avisa
con `CONCILIADOR_ATRASADO` a partir de 10 minutos. A mano:
`SELECT name, last_block, updated_at FROM gas_tank_chain_cursor;`

## Pausa, de lo más rápido a lo más lento

| Qué | Cómo | Quién | Efecto |
|---|---|---|---|
| Operativa con fondos y firmas de gas | `POST /api/security/kill-switch/raise` `{"scope":"global","state":"LOCKDOWN","reason":"…"}` (clave interna o firma de seguridad). Solo gas: `"scope":"rail:gas_sponsor"` | 1 persona | La API deja de firmar y pagar. No afecta a firmas ya emitidas (caducan en 10 min) ni a la cadena |
| Paymaster | `setPaused(true)` desde su owner. Calldata `0x16c38b3c…0001` | owner (Safe) | Invalida también las firmas ya emitidas |
| Firmante comprometido | `setSigner(firmante,false)` en el paymaster y en la bóveda | owner | Igual |
| Bóveda de gas | `setPaused(true)`, o `setDailyCap(0)` (bloquea todo cobro) | owner | No se cobran comisiones en BEZ |
| BEZ, con el controlador de emisión activo | Botón «Pausar el token» en `/admin/profile` → Emisión BEZ (firma el guardián en Cloud KMS) | 1 SuperAdmin con motivo | Detiene **todas** las transferencias de BEZ. Reanudar: solo el Safe (`unpause()` del controlador, transacción preparada en el mismo panel) |
| BEZ, antes de ceder la propiedad al controlador | `pause()` en `0xEcBa873B534C54DE2B62acDE232ADCa4369f11A8`, calldata `0x8456cb59`. Con el controlador como owner, el Safe llama a `pause()` del controlador (mismo calldata, destino el controlador) | Safe (owner) | Detiene **todas** las transferencias de BEZ. Último recurso. Revertir: `unpause()` `0x3f4ba83a` |
| Venta RWA, liquidación del marketplace | `pause()` | owner / `PAUSER_ROLE` | Sin desplegar hoy |

Sin pausa en el contrato: `RWARentDistributor` (por diseño) y `TelemetryAnchor`.

Bajar el kill switch exige dos firmas EIP-712 de aprobadores de seguridad distintos.

## Reversión

| Pieza | Cómo | Límite |
|---|---|---|
| API y web (Cloud Run) | `gcloud run revisions list --service=bezhas-api --region=us-central1` y `gcloud run services update-traffic bezhas-api --region=us-central1 --to-revisions=<REVISION>=100` | Las migraciones no se deshacen: son aditivas |
| Base de datos | Copia antes de migrar; restaurar en una instancia nueva | Nunca editar los libros de solo inserción |
| Contratos | No se revierten: pausar, desplegar versión corregida y mover el rol | Requiere auditoría y aprobación |

## Antes de activar el Gas Tank

| Límite | Dónde |
|---|---|
| Coste máximo por operación | `maxCostPerOp` (contrato) y política de la organización |
| Tope diario por organización | `gas_tank_policies.daily_cap_credits` |
| Tope diario global | `GAS_TANK_GLOBAL_DAILY_CAP_CREDITS` (en producción es obligatorio) |
| Pérdida máxima ante clave comprometida | Depósito en el EntryPoint: mantenerlo pequeño y vigilado (`VIGIA_PAYMASTER_*`) |
| Conciliador | `GAS_TANK_START_BLOCK` = bloque de despliegue del paymaster. En producción es obligatorio: sin él ni arranca el conciliador ni se firma ningún patrocinio (503) |
