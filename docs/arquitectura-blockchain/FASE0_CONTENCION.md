# Fase 0 — Contención

Fecha: 2026-12-05. Basado en el commit 670345bf y en la documentación del repo.
No es una auditoría. Actualizado el mismo día con lecturas on-chain (solo lectura) y
el hallazgo F0-10; ningún valor de secreto se mostró ni se usó.
Estado detallado: `FASE1_ESTADO_REAL.md`. Prompt: `docs/prompts/arquitectura-blockchain-v3.md`.

## Registro de hallazgos

| ID | Hallazgo | Severidad | Evidencia | Estado | Dueño | Fecha objetivo |
|---|---|---|---|---|---|---|
| F0-1 | ML-DSA se verificaba con la clave pública enviada por el cliente | Alta | api/lib/apiPQC.js (antes del cambio) | Corregido en commit local 1e760b55; sin push ni despliegue | Yoel (desplegar) | 2026-12-12 |
| F0-2 | Safe 0x3EfC42095E8503d41Ad8001328FC23388E00e8a3 con umbral 1 de 3, incluye la Hot Wallet; es owner del token y guarda ≈96,7 % de la oferta | Crítica | lectura on-chain, bloque 98504651 | VERIFICADO 2026-12-05; abierto | Yoel | 2026-12-06 |
| F0-3 | «Treasury DAO» 0x89c23890c742d710265dD61be789C71dC8999b12 es una EOA (0 BEZ, 0 POL) y propietaria del Safe | Alta | lectura on-chain | VERIFICADO 2026-12-05; abierto | Yoel | 2026-12-19 |
| F0-4 | Credenciales reales en .env locales (15 a 2026-11-15) | Alta | docs/audit/PLAN_REMEDIACION_SEGURIDAD_2026-11-12.md | Abierto | Yoel | 2026-12-12 |
| F0-5 | Token `BEZCoin`: `mint` sin tope y `pause` en manos del owner (el Safe) | Crítica | Sourcify exact_match; onchain/BEZCoin.137.sol | VERIFICADO 2026-12-05; abierto. Controlador escrito (4fd80235), sin auditar ni desplegar | Yoel | 2026-12-06 |
| F0-6 | Hot Wallet (EOA) administra GovernanceSystem, QualityEscrow y LiquidityFarming, y es owner de 2 RWAFactory, NFTOffers, Marketplace y AdminRegistry | Crítica | lectura on-chain | VERIFICADO 2026-12-05; abierto. Script de traspaso probado en fork (4fd80235), sin ejecutar | Yoel | 2026-12-12 |
| F0-7 | LiquidityFarming desplegado es anterior a la corrección | Alta | plan de remediación | Abierto: no habilitar liquidez | Yoel | 2026-12-19 |
| F0-8 | Redis en marcha sin clave hasta recrear el contenedor | Media | plan de remediación | PENDIENTE de comprobar | Yoel | 2026-12-12 |
| F0-9 | QualityEscrow: deployments/137.json dice 0x3088573c025F197A886b97440761990c9A9e83C9; CLAUDE.md llama «QualityEscrow/Safe» a 0x3EfC…e8a3 | Media | ambos ficheros | Aclarar antes de tocar direcciones | Yoel | 2026-12-19 |
| F0-10 | `AI_SIGNER_PRIVATE_KEY` con formato real en `backend/.env.revenue-stream` (commit 3701578c), descargable sin sesión; en 17 ramas remotas, no en `main` | Crítica | git y acceso anónimo HTTP 200 | Abierto; tratar como comprometida | Yoel | 2026-12-05 |
| F0-11 | bezhas.com y subdominios sin respuesta HTTPS/HTTP | Alta | sondas 2026-12-05 10:27 CET | Abierto; causa no determinada | Yoel | 2026-12-05 |
| F0-12 | Vulnerabilidades críticas de dependencias; auditoría de `main` en rojo; repositorio público | Alta | GitHub Actions run 47252767310 | Críticas corregidas en local (e475c5b6); `main` sigue igual hasta subir. Quedan 7 altas en el Hub | Yoel + agente | 2026-12-12 |

Fechas propuestas; confírmalas o cámbialas.

## F0-1 Firma ML-DSA: cómo activarla

Ahora solo se confía en la clave del servidor. Sin `BEZHAS_PQC_SEED` la clave es
efímera: una clave ajena no se rechaza, pero queda `pqcVerified=false`.
La capa es opcional (se pueden omitir las cabeceras) y ninguna autorización usa
`pqcVerified`: no anunciarla como protección poscuántica.

1. `deploy/gcp/00-generar-env.sh` genera la semilla en el fichero de secretos (ya es obligatoria).
2. Ejecutar `02-secrets.sh` y `deploy.sh`.
3. Comprobar `GET /auth/pqc-pubkey`: `persistent: true` y misma clave en todas las instancias.
4. Efecto: quien envíe una firma anterior recibe 401 `PQC_INVALID` hasta volver a
   iniciar sesión (TTL por defecto 24 h). Revisar que BZ Capital cierre sesión ante ese código.

## F0-2 y F0-3 Multisig y tesorería

Comprobar primero (solo lectura, requiere Foundry y salida a Polygon):

```bash
RPC=https://polygon-bor-rpc.publicnode.com
SAFE=0x3EfC42095E8503d41Ad8001328FC23388E00e8a3
cast call $SAFE "getThreshold()(uint256)" --rpc-url $RPC
cast call $SAFE "getOwners()(address[])"  --rpc-url $RPC
cast code 0x89c23890c742d710265dD61be789C71dC8999b12 --rpc-url $RPC
```

Pasos (los firmas tú; cada uno es una transacción en mainnet):

1. Preparar dos claves nuevas en hardware wallets distintas, guardadas en sitios separados.
2. Añadirlas como propietarias desde la interfaz de Safe.
3. Subir el umbral a 2 como mínimo.
4. Quitar la Hot Wallet como propietaria.
5. Hacer una transacción pequeña de prueba y verificar propietarios y umbral.

Con 2 de 3, perder dos claves bloquea los fondos: documenta la recuperación.
Si las tres claves las controla una sola persona, se reduce el robo de una clave,
pero no la dependencia de esa persona.

La tesorería 0x89c2 es una EOA sin fondos: no usarla como destino de custodia.

## F0-5 y F0-6 Emisión, propiedad y roles

El token no tiene roles: solo `owner` (ver ADR-003). Primero el umbral del Safe y la salida de
la Hot Wallet como propietaria (ensayo: `smart-contracts/script/ensayo-safe-propietarias.sh`).

- Traspaso: `smart-contracts/script/HandoverHotWalletToSafe.s.sol`. Cubre `owner` de 5 contratos,
  roles de 3, el cobro de NFTOffers y el alta de admin en AdminRegistry (ambos apuntaban también a
  la Hot Wallet). Revierte si el Safe no cumple las condiciones. Deja una transacción al Safe:
  `removeAdmin(HotWallet)`. No mueve fondos: los BEZ y POL de la Hot Wallet siguen en ella.
- Pruebas: `POLYGON_FORK_URL=… forge test --match-contract HandoverHotWallet`.
- Antes de ejecutarlo: revisar qué servicios firman con la Hot Wallet (backend del Hub) para no
  cortar operaciones, y reconstruir otros titulares de roles con `RoleGranted` / `RoleRevoked`.
- Emisión: `smart-contracts/src/tokens/BEZEmissionController.sol`. Requiere auditoría externa y
  fijar topes y guardián antes de desplegar.

## F0-10 Clave en el repositorio público

1. Obtener en tu equipo la dirección de esa clave, sin pegarla en chats.
2. Mover fondos y revocar roles o permisos de firma; generar clave nueva fuera del repo.
3. Poner el repositorio en privado.
4. Limpiar el historial en todas las ramas (reescritura: requiere aprobación). No sustituye a la rotación.

## F0-4 Secretos

Ficheros `.env` presentes (solo nombres; ninguno aparece versionado en git a fecha de hoy):
`.env`, `.env.local`, `api/.env`, `business-ops/.env`, `business-ops/.env.local`,
`agent-lib/.env`, `agent-lib/bezhas-agent-integration/.env`, `openclaw/.env`,
`smart-contracts/.env.amoy`, `control-center/frontend/.env.local` y varios bajo `App-nativas/`.
El historial de git no se ha revisado.

Herramientas ya presentes (no muestran valores): `python3 scripts/dev/estado-claves.py --sin-red`
para inventariar y `python3 scripts/dev/rotar-clave.py <VARIABLE>` para sustituir en los `.env`.
La clave antigua se revoca antes en el panel del proveedor.

Orden: claves privadas de operación (mover fondos y roles a claves nuevas) →
`JWT_SECRET` e `INTERNAL_API_KEY` (cierra sesiones; actualizar api, web y agentes a la vez) →
Stripe y webhooks → proveedores de IA → resto. Para cada una: crear la nueva,
cargarla en Secret Manager, redesplegar, comprobar y revocar la antigua.

No rotar `WALLET_VAULT_SECRET`, `SECRET_VAULT_KEY` ni `TELEMETRY_PSEUDONYM_KEY`
sin un plan de recifrado: se perdería el acceso a lo cifrado.

## F0-7 y F0-8

- LiquidityFarming `0x4C5330B45FEa670d5ffEAD418E74dB7EA5ECdD26`: comprobar saldo y
  pools; no habilitar liquidez ni sustituir la dirección sin auditoría y confirmación.
- Redis: `docker compose up -d` para recrear el contenedor (acción tuya) y comprobar que sin clave responde `NOAUTH`.

## Puerta de salida

Cada fila cerrada, o con dueño y fecha aceptados. Quedan fuera de F0 los demás
contratos corregidos sin desplegar (StakingPool, SmartWallet, MultiSig, Paymaster, DEX): van a F2.
