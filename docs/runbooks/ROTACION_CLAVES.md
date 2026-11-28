---
estado: vigente
dominio: seguridad
revisado: 2026-11-28
---

# Rotación de claves (sin valores)

Estado de la ronda del 2026-11-28. Aquí sólo hay **nombres de variables**, nunca valores. Los valores antiguos de lo rotado en local están en `~/secretos-bezhas/rotacion-2026-11-28/` (carpeta 700, ficheros 600).

## Hecho en local (secretos propios del entorno de desarrollo)

| Fichero | Variables |
|---|---|
| `.env` | `REDIS_PASSWORD`, `JWT_SECRET`, `OPERANT_ADMIN_KEY` |
| `api/.env` | `JWT_SECRET` |
| `business-ops/.env` | `INTERNAL_API_KEY` (igual que `OPERANT_ADMIN_KEY`, como exige el compose) |
| `App-nativas/Bezhas-Hub/.env` | `JWT_SECRET`, `ADMIN_TOKEN`, `SESSION_SECRET` |
| `App-nativas/Bezhas-Hub/backend/.env` y `deployed-backend/.env` | `JWT_SECRET`, `ADMIN_TOKEN`, `COOKIE_SECRET`, `ADMIN_SECRET` |
| `App-nativas/bez-vision-scan/backend/.env` | `API_KEY` |

Verificado: Redis exige la clave nueva, la API, el MCP core y business-ops arrancan sanos. Efecto: las sesiones locales abiertas dejan de valer (hay que volver a entrar).
**Esto no toca producción**: los secretos de Cloud Run viven en Secret Manager y se rotan allí (ver `rotacion-jwt-secret-2026-10`: al rotar `JWT_SECRET` hay que conservar `VAULT_KEY` y `WALLET_VAULT_LEGACY_SECRET`).

## Pendiente: lo hace el propietario en cada proveedor

Orden recomendado (de más a menos urgente). Para cada una: crear la nueva en el panel del proveedor, ponerla en Secret Manager y en el `.env` local, **y revocar la antigua**.

1. **Credenciales `bzh_3p_*` (claves de API, secretos de webhook `whsec_3p_*` y `bzh_cid_*`)** de `BEZHAS_CONEXION_TERCEROS_OPENCLAW_AEGIS.txt` (ya movido a `~/secretos-bezhas`): son unas 19 claves y 16 secretos de las cuatro piezas internas (agente OpenClaw, puente AEGIS, pasarela de suscripciones, conector OAuth) y de plataformas conectadas (Vinted, Airbnb…). **Ninguna aparece en el código ni en los `.env` del repositorio**: no hay nada local que rotar. Salieron de la Developer Console (`POST /api/developer/keys`). Para revocarlas, en el entorno donde se emitieron: `DELETE /api/developer/keys/:id` (revoca) o `POST /api/developer/keys/:id/rotate` (devuelve la nueva). Aviso: sin MongoDB, la consola guarda las claves **en la memoria del proceso** (`inMemoryDB`), así que en un despliegue sin Mongo se perdieron al reiniciar; en ese caso lo único que queda por hacer es avisar a las plataformas externas de que dejen de usar esos valores. Antes de usar la consola para rotar: **hasta el 2026-11-28 cualquier persona que conociera una dirección de wallet (cabecera `x-wallet-address`, sin firma) podía rotar o revocar claves ajenas y recibir la nueva** (corregido en el commit `b0ab94d5`; si la consola estuvo expuesta con claves reales, trátalas todas como comprometidas).
2. **Claves de IA** (comprobadas contra cada proveedor el 2026-11-28; sólo se muestra estado, nunca valores):
   - **ACTIVAS: hay que revocarlas y reemplazarlas.** `DEEPSEEK_API_KEY` (4 ficheros: `.env`, `Bezhas-Hub/backend/.env`, `Bezhas-Hub/deployed-backend/.env`, `openclaw/.env`) → https://platform.deepseek.com/api_keys. `OPENAI_API_KEY` (3 ficheros: `.env`, `Bezhas-Hub/backend/.env`, `openclaw/.env`; sin créditos pero válida) → https://platform.openai.com/api-keys.
     Para cada una: crear la nueva en el panel, **revocar la antigua allí** y ejecutar `python3 scripts/dev/rotar-clave-ia.py NOMBRE` (pide la nueva por teclado, oculta; la prueba contra el proveedor y la pone en todos los `.env`, con copia en `~/secretos-bezhas`). Después, ponerla también en Secret Manager.
   - **Ya muertas (el proveedor las rechaza): vaciadas en los `.env` locales** (copia en `~/secretos-bezhas/rotacion-2026-11-28/*.antes-ia`): `GEMINI_API_KEY` (4 valores distintos, `API_KEY_INVALID`), `GEMINI_API_KEY_ALT` y `OPENAI_API_KEY_2` (HTTP 401). `ANTHROPIC_API_KEY` sólo es un valor de plantilla. Si alguna estuviera en Secret Manager, borrarla allí también.
3. **Stripe**: `STRIPE_SECRET_KEY` (cuenta de BeZhas), `STRIPE_WEBHOOK_SECRET` (el endpoint activo; ver `stripe-dos-cuentas`) y `DIDIT_API_KEY`/`DIDIT_WEBHOOK_SECRET` (KYC). Rotar la clave en el dashboard y el secreto del webhook creando uno nuevo y borrando el viejo.
4. **Tokens de bots y OAuth**: `TELEGRAM_BOT_TOKEN` y los `TELEGRAM_TOKEN_*` (BotFather → `/revoke`), `GOOGLE_CLIENT_SECRET`, `GITHUB_CLIENT_SECRET`, `LINKEDIN_CLIENT_SECRET`/`LINKEDIN_ACCESS_TOKEN`, `FACEBOOK_APP_SECRET`, `X_CLIENT_SECRET`, `HUBSPOT_ACCESS_TOKEN`, `MOONPAY_SECRET_KEY`, `PINATA_*`, `SMTP_PASS` (Hostinger Email), `ETHERSCAN_API_KEY`/`POLYGONSCAN_API_KEY`.
5. **Claves de cadena (decisión de negocio, no sólo rotación)**: `DEPLOYER_PRIVATE_KEY` de `smart-contracts/.env.amoy` (testnet Amoy), `BATCHER_PRIVATE_KEY`, `EDGE_NODE_PRIVATE_KEY`, `RELAYER_PRIVATE_KEY`, `AUTOMATION_PRIVATE_KEY`, `HOT_WALLET_PRIVATE_KEY`, `PRIVATE_KEY`. Cambiar una clave es **crear otra wallet**: antes hay que mover los fondos y, si la clave es propietaria de un contrato (la Hot Wallet lo es del RWAFactory y es dirección protegida), **transferir la propiedad** (Safe 2-de-3 pendiente). No rotar a ciegas.
6. **Claves de cifrado de datos** (`VAULT_KEY`, `TOTP_ENCRYPTION_KEY`, `CONTACT_ENCRYPTION_KEY`, `DID_ISSUER_KEY`, `TREASURY_VAULT_KEY`): rotarlas **sin migrar** lo cifrado lo deja ilegible. Requiere re-cifrar con la clave antigua y la nueva a la vez.
7. **Credenciales de infraestructura local**: `POSTGRES_PASSWORD`, `OPERANT_POSTGRES_PASSWORD`, `OPERANT_APP_PASSWORD`, `GRAFANA_PASSWORD`, `WEBUI_SECRET_KEY`, `CORE_API_KEY`, `GATEWAY_KEY_*`, `EDGE_NODE_API_KEY`, `MONITOR_ACCESS_TOKEN`: cambian con la base o el servicio ya creados (`ALTER ROLE`, panel de Grafana) y se comparten entre servicios; se rotan juntas.

## Comprobación

`node scripts/security/scan-secrets.cjs` lista las credenciales de los `.env` locales como avisos; **no distingue una rotada de una que no** (cualquier valor largo cuenta), así que no sirve como prueba de rotación. La prueba es que la antigua deje de funcionar en el proveedor.
