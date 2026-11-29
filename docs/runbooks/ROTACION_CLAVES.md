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

## Actualización del 2026-11-29

- **Stripe: los 5 webhooks desactivados ya están borrados** (confirmado con la lista de Stripe: sólo queda `we_1UOln1Fomr6oeXVgsYWMSs4C`).
- **Didit:** `DIDIT_API_KEY` y `DIDIT_WEBHOOK_SECRET` se sustituyeron en `api/.env` y hay un webhook nuevo en `https://api.bezhas.com/api/webhooks/kyc/didit`. **Falta**: comprobar que lo guardado como secreto es el «Secret» del webhook y no su ID (36 caracteres = formato UUID; un ID haría que la API rechazase todos los eventos), revocar la clave y el webhook antiguos en el panel de Didit, y ponerlas en Secret Manager (`DIDIT_API_KEY`, `DIDIT_WEBHOOK_SECRET`) y desplegar.
- **Consola de desarrollador (punto 1):** ya no usa memoria ni Mongo; las claves van a Postgres sólo con su hash (migración 031 del Hub). Las credenciales `bzh_3p_*` ya emitidas en un despliegue anterior siguen sin estar en ningún sitio que pueda revocarse desde aquí.
- **Nuevo: `python3 scripts/dev/estado-claves.py`** (sólo lectura, nunca muestra un valor): por variable, en cuántos ficheros está, cuántos valores distintos tiene (con una huella `#abcd` de 4 hex para ver si dos ficheros comparten valor) y, con `--sin-red` ausente, si el proveedor la acepta (sondas de Telegram, Etherscan/Polygonscan, HubSpot y Pinata; `rotar-clave.py` usa las mismas para probar la clave nueva).
- **Inventario del grupo 4 en local** (sin llamar a proveedores):
  - Con valor: `TELEGRAM_BOT_TOKEN` (**2 valores distintos**, en 8 ficheros) y `TELEGRAM_TOKEN_DEVOPS/DIRECTOR/FINANCE/LEGAL/MARKETING` (2 ficheros cada uno); `GITHUB_CLIENT_SECRET`, `GOOGLE_CLIENT_SECRET`, `LINKEDIN_CLIENT_SECRET` (3 ficheros cada uno); `HUBSPOT_ACCESS_TOKEN` (1); `ETHERSCAN_API_KEY` y `POLYGONSCAN_API_KEY` (**el mismo valor**, 1 fichero).
  - Vacías o de plantilla (nada que revocar): `FACEBOOK_APP_SECRET`, `LINKEDIN_ACCESS_TOKEN`, `MOONPAY_SECRET_KEY`, `PINATA_API_KEY`, `PINATA_SECRET_KEY`, `SMTP_PASS`, `X_CLIENT_SECRET`.
  - Para saber cuáles siguen vivas: `python3 scripts/dev/estado-claves.py` (llama a cada proveedor con la propia clave, sólo lecturas). GitHub, Google y LinkedIn no tienen sonda: se miran en su panel.
  - **Resultado de la comprobación del 2026-11-29:**
    - **ACTIVAS, a revocar y reemplazar (6):** `TELEGRAM_BOT_TOKEN` (el valor de 5 ficheros) y `TELEGRAM_TOKEN_DEVOPS`, `_DIRECTOR`, `_FINANCE`, `_LEGAL`, `_MARKETING`. En BotFather: `/mybots` → el bot → API Token → **Revoke current token**, y `python3 scripts/dev/rotar-clave.py NOMBRE` con el nuevo; después Secret Manager y reiniciar el servicio que lo usa (`messaging-mcp`, OPERANT, los agentes por departamento).
    - **Muertas (el proveedor las rechaza):** `ETHERSCAN_API_KEY` y `POLYGONSCAN_API_KEY` (el mismo valor; clave inválida), `HUBSPOT_ACCESS_TOKEN` (HTTP 401) y el segundo valor de `TELEGRAM_BOT_TOKEN` (2 ficheros, HTTP 404: el bot ya no existe). **Vaciadas el 2026-11-29** en los `.env` locales con `python3 scripts/dev/estado-claves.py --vaciar-muertas` (copia de los originales en `~/secretos-bezhas/rotacion-2026-11-29/`; sólo vacía las rechazadas de forma definitiva, no las no concluyentes). Si algún servicio las necesita, crear claves nuevas en el proveedor.
    - **Sin sonda, a mirar en el panel de cada proveedor:** `GITHUB_CLIENT_SECRET`, `GOOGLE_CLIENT_SECRET`, `LINKEDIN_CLIENT_SECRET` (3 ficheros cada uno; si la app OAuth ya no se usa, borrar la app).

## Pendiente: lo hace el propietario en cada proveedor

Orden recomendado (de más a menos urgente). Para cada una: crear la nueva en el panel del proveedor, ponerla en Secret Manager y en el `.env` local, **y revocar la antigua**.

1. **Credenciales `bzh_3p_*` (claves de API, secretos de webhook `whsec_3p_*` y `bzh_cid_*`)** de `BEZHAS_CONEXION_TERCEROS_OPENCLAW_AEGIS.txt` (ya movido a `~/secretos-bezhas`): son unas 19 claves y 16 secretos de las cuatro piezas internas (agente OpenClaw, puente AEGIS, pasarela de suscripciones, conector OAuth) y de plataformas conectadas (Vinted, Airbnb…). **Ninguna aparece en el código ni en los `.env` del repositorio**: no hay nada local que rotar. Salieron de la Developer Console (`POST /api/developer/keys`). Para revocarlas, en el entorno donde se emitieron: `DELETE /api/developer/keys/:id` (revoca) o `POST /api/developer/keys/:id/rotate` (devuelve la nueva). Aviso: sin MongoDB, la consola guarda las claves **en la memoria del proceso** (`inMemoryDB`), así que en un despliegue sin Mongo se perdieron al reiniciar; en ese caso lo único que queda por hacer es avisar a las plataformas externas de que dejen de usar esos valores. Antes de usar la consola para rotar: **hasta el 2026-11-28 cualquier persona que conociera una dirección de wallet (cabecera `x-wallet-address`, sin firma) podía rotar o revocar claves ajenas y recibir la nueva** (corregido en el commit `b0ab94d5`; si la consola estuvo expuesta con claves reales, trátalas todas como comprometidas).
2. **Claves de IA** (comprobadas contra cada proveedor el 2026-11-28; sólo se muestra estado, nunca valores):
   - **ACTIVAS: hay que revocarlas y reemplazarlas.** `DEEPSEEK_API_KEY` (4 ficheros: `.env`, `Bezhas-Hub/backend/.env`, `Bezhas-Hub/deployed-backend/.env`, `openclaw/.env`) → https://platform.deepseek.com/api_keys. `OPENAI_API_KEY` (3 ficheros: `.env`, `Bezhas-Hub/backend/.env`, `openclaw/.env`; sin créditos pero válida) → https://platform.openai.com/api-keys.
     Para cada una: crear la nueva en el panel, **revocar la antigua allí** y ejecutar `python3 scripts/dev/rotar-clave.py NOMBRE` (pide la nueva por teclado, oculta; la prueba contra el proveedor y la pone en todos los `.env`, con copia en `~/secretos-bezhas`). Después, ponerla también en Secret Manager.
   - **Ya muertas (el proveedor las rechaza): vaciadas en los `.env` locales** (copia en `~/secretos-bezhas/rotacion-2026-11-28/*.antes-ia`): `GEMINI_API_KEY` (4 valores distintos, `API_KEY_INVALID`), `GEMINI_API_KEY_ALT` y `OPENAI_API_KEY_2` (HTTP 401). `ANTHROPIC_API_KEY` sólo es un valor de plantilla. Si alguna estuviera en Secret Manager, borrarla allí también.
3. **Stripe** (cuenta única `acct_1KbkSOFomr6oeXVg` «BeZhas», España, modo real; comprobado el 2026-11-28 con sólo lecturas):
   - **`STRIPE_SECRET_KEY` es una clave `sk_live_` SIN restricciones, activa, y está copiada en 4 `.env` locales** (`.env`, `Bezhas-Hub/.env`, `Bezhas-Hub/backend/.env`, `Bezhas-Hub/deployed-backend/.env`). Es lo más delicado de la lista: con ella se pueden crear cobros, reembolsos y pagos. Orden: Dashboard → Desarrolladores → Claves de API → **«Rotar clave»** con caducidad de la antigua a 24 h → `python3 scripts/dev/rotar-clave.py STRIPE_SECRET_KEY` (la prueba contra Stripe y la pone en los 4 ficheros) → actualizarla en Secret Manager y desplegar → comprobar un cobro de prueba → dejar que caduque la antigua. **Mejor aún:** en vez de una `sk_live_` completa en cada servicio, crear **claves restringidas** (`rk_live_`) con sólo los permisos que usa cada uno (Checkout Sessions, Customers, Subscriptions, Webhook Endpoints en lectura…) y quitar la `sk_live_` de los `.env` de desarrollo. `deployed-backend/.env` parece una copia del entorno de producción: borrarla si ya no se usa.
   - `STRIPE_PUBLISHABLE_KEY` (`pk_live_`) no es secreta; se cambia al rotar la secreta sólo si Stripe la regenera.
   - **Webhooks.** Hay **1 endpoint activo** (`we_1UOln1Fomr6oeXVgsYWMSs4C` → `https://api.bezhas.com/api/webhooks/stripe`, «Conexión de api para suscripciones BeZhas») y **5 desactivados** (`we_1UMW9dFomr6oeXVgRoZLWUA0`, `we_1UKBuZFomr6oeXVgtrsvAt7y`, `we_1TtuVKFomr6oeXVggenIlms1`, `we_1T1PhaFomr6oeXVg7fF2fovO`, `we_1SqWXNFomr6oeXVgjlHOcYlD`, apuntando a URLs antiguas de bezhas.com y bez.digital). Un endpoint desactivado ya no recibe eventos, pero su secreto sigue valiendo para falsificar peticiones a esas URLs si aún responden: **borrar los 5** (Dashboard → Webhooks → ⋯ → Eliminar).
   - **Hay dos `STRIPE_WEBHOOK_SECRET` distintos en local**: uno en `.env` y `api/.env` (el de la API) y otro en los tres `.env` del Hub. Stripe no devuelve los secretos por API, así que no puedo saber a qué endpoint corresponde cada uno; el del Hub casi seguro es de uno de los desactivados. Para el activo: Webhooks → el endpoint → «Secreto de firma» → **Girar** (con caducidad) → `python3 scripts/dev/rotar-clave.py STRIPE_WEBHOOK_SECRET` (cambia los dos valores a la vez; el del Hub debería vaciarse o apuntar a otro endpoint) → Secret Manager → desplegar la API → provocar un evento de prueba. Cierra de paso lo pendiente de [[stripe-dos-cuentas]]: «falta probar el secreto con un evento».
   - `DIDIT_API_KEY` y `DIDIT_WEBHOOK_SECRET` (KYC): rotarlas en el panel de Didit y con el mismo script.
4. **Tokens de bots y OAuth**: `TELEGRAM_BOT_TOKEN` y los `TELEGRAM_TOKEN_*` (BotFather → `/revoke`), `GOOGLE_CLIENT_SECRET`, `GITHUB_CLIENT_SECRET`, `LINKEDIN_CLIENT_SECRET`/`LINKEDIN_ACCESS_TOKEN`, `FACEBOOK_APP_SECRET`, `X_CLIENT_SECRET`, `HUBSPOT_ACCESS_TOKEN`, `MOONPAY_SECRET_KEY`, `PINATA_*`, `SMTP_PASS` (Hostinger Email), `ETHERSCAN_API_KEY`/`POLYGONSCAN_API_KEY`.
5. **Claves de cadena (decisión de negocio, no sólo rotación)**: `DEPLOYER_PRIVATE_KEY` de `smart-contracts/.env.amoy` (testnet Amoy), `BATCHER_PRIVATE_KEY`, `EDGE_NODE_PRIVATE_KEY`, `RELAYER_PRIVATE_KEY`, `AUTOMATION_PRIVATE_KEY`, `HOT_WALLET_PRIVATE_KEY`, `PRIVATE_KEY`. Cambiar una clave es **crear otra wallet**: antes hay que mover los fondos y, si la clave es propietaria de un contrato (la Hot Wallet lo es del RWAFactory y es dirección protegida), **transferir la propiedad** (Safe 2-de-3 pendiente). No rotar a ciegas.
6. **Claves de cifrado de datos** (`VAULT_KEY`, `TOTP_ENCRYPTION_KEY`, `CONTACT_ENCRYPTION_KEY`, `DID_ISSUER_KEY`, `TREASURY_VAULT_KEY`): rotarlas **sin migrar** lo cifrado lo deja ilegible. Requiere re-cifrar con la clave antigua y la nueva a la vez.
7. **Credenciales de infraestructura local**: `POSTGRES_PASSWORD`, `OPERANT_POSTGRES_PASSWORD`, `OPERANT_APP_PASSWORD`, `GRAFANA_PASSWORD`, `WEBUI_SECRET_KEY`, `CORE_API_KEY`, `GATEWAY_KEY_*`, `EDGE_NODE_API_KEY`, `MONITOR_ACCESS_TOKEN`: cambian con la base o el servicio ya creados (`ALTER ROLE`, panel de Grafana) y se comparten entre servicios; se rotan juntas.

## Comprobación

`node scripts/security/scan-secrets.cjs` lista las credenciales de los `.env` locales como avisos; **no distingue una rotada de una que no** (cualquier valor largo cuenta), así que no sirve como prueba de rotación. La prueba es que la antigua deje de funcionar en el proveedor.
