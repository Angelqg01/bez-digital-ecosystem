# Fase 0 — Contención

Fecha: 2026-12-05. Basado en el commit 670345bf y en la documentación del repo.
No es una auditoría. No se leyó ningún valor de secreto, no se consultó la cadena
y no se ejecutó nada fuera del repositorio. Prompt: `docs/prompts/arquitectura-blockchain-v3.md`.

## Registro de hallazgos

| ID | Hallazgo | Severidad | Evidencia | Estado | Dueño | Fecha objetivo |
|---|---|---|---|---|---|---|
| F0-1 | ML-DSA se verificaba con la clave pública enviada por el cliente | Alta | api/lib/apiPQC.js (antes del cambio) | Corregido en local, sin commit ni despliegue | Yoel (desplegar) | 2026-12-12 |
| F0-2 | Safe 0x3EfC42095E8503d41Ad8001328FC23388E00e8a3 con umbral 1 de 3, incluye la Hot Wallet | Crítica | docs/developer/GAS_TANK_DESPLIEGUE.md | PARCIAL: documentado, no comprobado hoy | Yoel | 2026-12-12 |
| F0-3 | «Treasury DAO» 0x89c23890c742d710265dD61be789C71dC8999b12 no tiene código (EOA) | Crítica | mismo documento | PARCIAL | Yoel | 2026-12-19 |
| F0-4 | Credenciales reales en .env locales (15 a 2026-11-15) | Alta | docs/audit/PLAN_REMEDIACION_SEGURIDAD_2026-11-12.md | Abierto | Yoel | 2026-12-12 |
| F0-5 | Roles del token sin verificar; el fuente permite mint sin tope a MINTER_ROLE y da todos los roles al desplegador | Alta | App-nativas/Bezhas-Hub/src/BezhasToken.sol | NO VERIFICADO on-chain; bytecode sin cotejar | Yoel + agente | 2026-12-19 |
| F0-6 | Hot Wallet (EOA) propietaria de la RWAFactory | Alta | CLAUDE.md | PARCIAL | Yoel | 2026-12-19 |
| F0-7 | LiquidityFarming desplegado es anterior a la corrección | Alta | plan de remediación | Abierto: no habilitar liquidez | Yoel | 2026-12-19 |
| F0-8 | Redis en marcha sin clave hasta recrear el contenedor | Media | plan de remediación | PENDIENTE de comprobar | Yoel | 2026-12-12 |
| F0-9 | QualityEscrow: deployments/137.json dice 0x3088573c025F197A886b97440761990c9A9e83C9; CLAUDE.md llama «QualityEscrow/Safe» a 0x3EfC…e8a3 | Media | ambos ficheros | Aclarar antes de tocar direcciones | Yoel | 2026-12-19 |

Fechas propuestas; confírmalas o cámbialas.

## F0-1 Firma ML-DSA: cómo activarla

Ahora solo se confía en la clave del servidor. Sin `BEZHAS_PQC_SEED` la clave es
efímera: una clave ajena no se rechaza, pero queda `pqcVerified=false`.
La capa es opcional (se pueden omitir las cabeceras) y ninguna autorización usa
`pqcVerified`: no anunciarla como protección poscuántica.

1. Crear la semilla (32 bytes en hex) directamente en el fichero de secretos que
   usa `deploy/gcp/02-secrets.sh`, sin pegarla en chats ni commits.
2. Ejecutar `02-secrets.sh` y redesplegar la api.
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

La tesorería es una EOA: decidir si sus fondos y `treasuryDAO` pasan a un Safe.
`setTreasuryDAO` exige TREASURY_ROLE y cambia dónde acaba lo que `burn` redirige.

## F0-5 y F0-6 Roles y propiedad

1. Confirmar que el código verificado en el explorador coincide con `BezhasToken.sol`.
2. Reconstruir los titulares con los eventos `RoleGranted` / `RoleRevoked` y confirmar con:

```bash
TOKEN=0xEcBa873B534C54DE2B62acDE232ADCa4369f11A8
cast call $TOKEN "hasRole(bytes32,address)(bool)" $(cast keccak MINTER_ROLE) <direccion> --rpc-url $RPC
cast call $TOKEN "hasRole(bytes32,address)(bool)" 0x0000000000000000000000000000000000000000000000000000000000000000 <direccion> --rpc-url $RPC
cast call 0xa7e6656eFA45EB59ca247aa15F883330692C0d9A "owner()(address)" --rpc-url $RPC
cast call 0x5F999157aF1DEfBf4E7e1b8021850b49e458CCc0 "owner()(address)" --rpc-url $RPC
```

3. Con el Safe ya corregido: conceder cada rol al Safe, comprobarlo y solo después
   revocar la clave antigua. DEFAULT_ADMIN_ROLE el último; revocarlo sin sustituto es irreversible.
4. Antes, revisar qué servicios firman hoy con esas claves para no cortar pagos.
5. RWAFactory: `transferOwnership` al Safe tras la misma revisión.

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
