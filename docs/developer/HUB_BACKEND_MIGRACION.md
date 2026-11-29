---
estado: vigente
dominio: api
revisado: 2026-11-15
---

# Backend del Hub: qué migrar a Postgres y por qué no se mueve a `api/` en bloque

`App-nativas/Bezhas-Hub/backend` tiene 101 rutas, 91 servicios y 80 ficheros de test. Mover todo a `api/` sería una
reescritura de semanas con mucho riesgo y poco valor. Lo que hace falta es acabar la migración **de Mongo a Postgres**, que
ya está hecha a medias, y dejar el backend donde está.

## Estado medido (2026-11-15)

- La conexión a Mongo es **opcional**: `server.js` sólo conecta si hay `MONGODB_URI` y hace caer a `models/pg/*` (p. ej. `User`)
  si Mongoose no está. 48 módulos ya usan `models/pg`; 25 siguen con modelos de Mongoose.
- De los 37 modelos de Mongoose, **19 ya tienen gemelo en `models/pg`**. Los 18 sin gemelo, por dominio:

| Dominio | Modelos | Rutas/servicios que los usan |
|---|---|---|
| DAO y DeFi | `DAODelegate`, `DAOProposal`, `DAOSettings`, `DAOVote`, `DeFiProposal`, `TreasuryTransaction` | `daoRoutes.js`, `deFi.routes.js` |
| Publicidad | `adBalance`, `advertiserProfile`, `campaign` | `billing`, `campaigns`, `adminAds`, `advertiserProfile`, `stripe-webhook` |
| Puente y OpenClaw | `BridgeApiKey`, `OpenClawClient` | `bridge`, `bridgeAdmin`, `openclaw`, `payment-openclaw-bridge` |
| Otros | `B2BLead`, `Share`, `affiliateEvent`, `contact`, `validation`, `product` | una o dos rutas cada uno |

## Orden recomendado (de menor a mayor riesgo)

1. **Sin dinero ni custodia:** ~~`contact`~~, ~~`affiliateEvent`~~, ~~`B2BLead`~~ (hechos). **`Share`** se migró junto a `Post` (ver arriba). **`validation`** también está migrada (ver arriba). Una ruta cada uno; se prueban con la suite del Hub.
2. ~~**Puente/OpenClaw:**~~ `BridgeApiKey` y `OpenClawClient` hechos (claves con hash, credenciales cifradas; ver abajo). Los adaptadores, el core y `revenue.routes` se migraron después (ver abajo).
3. **Publicidad:** ~~`adBalance`~~, ~~`campaign`~~, ~~`advertiserProfile`~~ (hechos). Los saldos de Mongo no se copian: sólo existían si alguien había recargado, y habría que comprobar si hay saldos reales en producción antes de cortar.
4. ~~**DAO/DeFi**~~ retirado (era código muerto; ver arriba). ~~`routes/treasury.routes.js`~~ migrada (ver arriba).

Regla de cada paso: modelo nuevo en `models/pg` + migración SQL + el test de la ruta antes y después, y retirar el modelo de Mongoose al
pasar a producción. Mientras haya un modelo de Mongoose en uso, `MONGODB_URI` tiene que seguir definida en producción.

## Migrados

| Dominio | Fecha | Qué cambió |
|---|---|---|
| `contact` (sincronización de contactos) | 2026-11-15 | Tabla `contacts` (migración 021), `models/pg/Contact.js`, `routes/contacts.routes.js` y `workers/contactSync.worker.js` sobre Postgres; borrado `models/contact.model.js`. Probado contra Postgres real (`tests/integration/contacts-pg.test.js`, 9 casos). Detalle abajo. |

| `affiliateEvent` (afiliados) y `B2BLead` (leads y envío con aprobación) | 2026-11-15 | Tablas `affiliate_events` y `b2b_leads` (migración 022), `models/pg/AffiliateEvent.js` y `models/pg/B2BLead.js`; `routes/affiliate.routes.js` y `services/outbound-messaging.service.js` sobre Postgres; borrados los dos modelos de Mongoose. 10 casos contra Postgres real (`tests/integration/affiliate-b2b-pg.test.js`). |

| Saldo publicitario: `adBalance` y `billingTransaction` (billing, webhook de Stripe y chequeo de saldo de campañas) | 2026-11-15 | Tabla `ad_balances` (migración 023; `billing_transactions` ya existía desde la 006), `models/pg/AdBalance.js`, `services/adTopup.service.js` y `services/bezDepositVerifier.js`; `routes/billing.routes.js`, `routes/stripe-webhook.routes.js` y `routes/campaigns.routes.js` sobre Postgres; borrados los dos modelos de Mongoose. 24 casos contra Postgres real (`tests/integration/ad-balance-pg.test.js`) y 10 sin base en el CI (`tests/bez-deposit-verifier.test.js`). |

| Campañas y anunciantes (`campaign`, `advertiserProfile`: rutas `campaigns`, `adminAds` y `advertiserProfile`) | 2026-11-15 | Tablas `advertiser_profiles` y `ad_campaigns` (migración 024, con los mínimos del esquema como CHECK), `models/pg/Campaign.js` y `models/pg/AdvertiserProfile.js`; las tres rutas sobre Postgres; borrados los dos modelos de Mongoose. 18 casos contra Postgres real (`tests/integration/campaigns-pg.test.js`). |

| Posts, feed social y `Share` (`routes/feed.routes.js`, `routes/share.routes.js`, oráculo de calidad y automatizaciones) | 2026-11-15 | Columnas nuevas en `posts` y tabla `post_shares` (migración 025), `models/pg/Post.js` y `models/pg/Share.js`; las dos rutas y los servicios `oracle`, `automation-engine`, `diagnosticAgent` y `rewardSystem` sobre Postgres; borrados `post.model.js` y `Share.js`. 16 casos contra Postgres real (`tests/integration/posts-shares-pg.test.js`). |

| Puente y OpenClaw: claves del Bridge (`BridgeApiKey`) y clientes de OpenClaw (`OpenClawClient`): rutas `bridge`, `bridgeAdmin` y `openclaw`, servicio `payment-openclaw-bridge` | 2026-11-29 | Tablas `bridge_api_keys` y `openclaw_clients` (migración 029, que además añade `api_key_id`/`synced_by` a `bridge_synced_items` y `api_key_id`/`current_location` a `bridge_shipments`), `models/pg/BridgeApiKey.js` y `models/pg/OpenClawClient.js`, `middleware/openclawKey.js`; borrados los dos modelos de Mongoose. Migración 030 (plataforma de pedidos abierta, estados nuevos), `models/pg/BridgeOrder.js` ampliado, `bridge/adapters/itemStore.js`; adaptadores (Vinted, Airbnb, Maersk), `bridge/core/bridgeCore.js` y `routes/developer/revenue.routes.js` sobre Postgres. 45 casos contra Postgres real (`tests/integration/bridge-pg.test.js`) y, sin base en el CI, `tests/openclawKey.test.js` (10) y los tests del puente (`bridge.core`, `bridge.adapters`, `payment-bridge-wiring`). |

| Consola de desarrollador: claves de API (`ApiKey`, `controllers/developerConsole.controller.js`) | 2026-11-29 | Migración 031 (la clave deja de guardarse: `key` pasa a NULL y se añade `key_prefix`; índice único por `key_hash`), `models/pg/ApiKey.js` ampliado, `config/sectorPermissions.js`, `utils/webhookUrl.js`; el controlador sin la rama de Mongo ni el `Map` en memoria. 46 casos contra Postgres real (`tests/integration/developer-console-pg.test.js`) y los de configuración sin base en el CI (`tests/developerConsole.test.js`). |

| Perfil y actividad de usuario (`routes/users.routes.js`) y el modelo `User` de Postgres | 2026-11-29 | Migración 032 (columnas `first_name`, `last_name`, `interests`; tablas `user_stats` y `user_activity`; índice único de `username` sin distinguir mayúsculas), `models/pg/UserActivity.js`, `User.findProfileByWallet/updateProfile`, `findById` encadenable y `save()` corregido; `lib/validations/user.validation.js`. 35 casos contra Postgres real (`tests/integration/users-pg.test.js`). |

| Administración de usuarios, roles y baneo (`routes/admin.users.routes.js`, `middleware/auth.middleware.js`, `middleware/authAdmin.js`) | 2026-11-29 | Migración 033 (`is_banned`, `banned_at`, `ban_reason`, `banned_by`, `is_verified`), `config/userRoles.js` (modelo de roles), `User.listForAdmin/setRole/setBan/setVerified/setSubscription/setPasswordHash/adminStats`; las rutas sobre Postgres y con auditoría. 34 casos contra Postgres real (`tests/integration/admin-users-pg.test.js`). |

**Lo que se encontró al migrar el feed y los compartidos (varios son vulnerabilidades):**
- **Suplantación:** crear un post, dar «me gusta» y comentar tomaban el `author` del cuerpo **sin exigir sesión**: cualquiera podía publicar, comentar o dar like en nombre de
  cualquier dirección. Ahora exigen sesión y el autor es la wallet (o el usuario) del token; el `author` del cuerpo se ignora. El frontend (`lib/api.js`) ya envía el token.
- **Moderación saltada:** `GET /api/feed` decidía «es administrador» con `authorization.includes('Bearer')`: bastaba enviar `Authorization: Bearer x` para ver los posts ocultos por
  moderación. Ahora se comprueba un token de administrador real (`middleware/isAdminRequest.js`, 2FA incluido).
- **IP y user-agent expuestos:** `GET /api/social/share/:postId` es público y devolvía el documento completo de cada compartido, con la IP y el navegador de quien compartió. Ya no se
  devuelven (se guardan para antiabuso).
- **Analítica y historial abiertos:** `/share/analytics` tenía un `TODO: verificar admin` (la leía cualquier usuario autenticado; además la tapaba `/share/:postId` y era inalcanzable) y el
  historial `/share/user/:userId` lo podía leer cualquiera sobre cualquier usuario. Ahora la analítica es de administradores y el historial es del propio usuario o de un administrador.
- **Recompensa farmeable:** se pagaban 5 BEZ en cada compartido (hasta 20 al día): compartir el mismo post 20 veces daba 100 BEZ diarios. Ahora se paga **una vez por post y usuario**, con tope de
  20 compartidos al día aplicado dentro de una transacción serializada por usuario (30 compartidos simultáneos → 20 recompensas), y se anota en `bezcoin_transactions` (antes escribía un campo
  `bezTokenBalance` que no existe). Sin wallet se registra el compartido pero no se paga.
- Likes y comentarios eran leer-modificar-guardar y se perdían o duplicaban con peticiones simultáneas: ahora son sentencias atómicas (10 comentarios simultáneos → 10 guardados).
- `ADMIN_TOKEN` se comparaba con `===` (fuga por tiempo): ahora en tiempo constante.
- El oráculo de calidad llamaba a `Post.update(...)`, un método que Mongoose ya no tiene (nada se guardaba) y a campos que ni el esquema tenía (`userId`, `qualityScore`): ahora hay columnas y un
  `Post.update` con lista blanca.
- La retención de compartidos (TTL de un año de Mongo) pasa a `Share.purgeExpired()`, que se ejecuta como mucho una vez por hora tras un alta.
- `tests/feed.test.js` se actualiza al nuevo contrato (401 sin sesión); `tests/automation/rewardSystem.test.js` ya fallaba antes (sus mocks de Mongoose no funcionan) y sigue igual.

| Validación de contenido (`validation`: `validation-queue.service.js`) | 2026-11-15 | Tabla `validation_records` (migración 026), `models/pg/Validation.js`; la cola de validación sobre Postgres; borrado `validation.model.js`. 8 casos contra Postgres real (`tests/integration/validation-pg.test.js`). |

**Recompensas del oráculo y de las automatizaciones (migración 027, terminado después de las anteriores):**
- Todo el reparto de BEZ usaba `User.update(id, {$inc: {bezBalance}})`, que el usuario de Postgres no entiende: **no se pagaba nada** y, de haber funcionado, no había ninguna barrera
  contra pagar dos veces. Ahora cada recompensa es un asiento EARN en `bezcoin_transactions` con **clave de idempotencia** (índice único): el mismo post, el mismo bono del día o el mismo logro
  no se pagan dos veces ni con jobs repetidos o instancias en paralelo (`services/rewardLedger.service.js`). Sin usuario o sin wallet no se paga y se devuelve el motivo.
- El post premiado se reclama de forma atómica y se anota el asiento en la misma transacción; si no se puede pagar se deshace y el post sigue reclamable.
- Los logros pedían EXACTAMENTE N posts (quien pasaba de largo no lo conseguía nunca): ahora `>= N` con `UNIQUE (usuario, insignia)`. Nueva tabla `user_achievements`.
- La limpieza de baja calidad (`Post.updateMany`, de Mongo) y las métricas (aggregates de Mongo) pasan a SQL.
- **La reactivación de inactivos queda desactivada a propósito:** `users` no guarda la última actividad (`last_active`/`is_active` eran de Mongo), así que no se puede saber quién está inactivo, y el job
  regalaba 10 BEZ a cada «inactivo» en CADA ejecución, sin tope. Para reactivarlo hace falta registrar la actividad y un incentivo por usuario y mes con clave de idempotencia.
- **El motor de automatizaciones NO arranca hoy**: `server.js` lo carga desde `./services/automationEngine.service`, que no existe (el fichero es `automation-engine.service.js`); el error se
  captura y se registra. Tampoco se llama a `oracle.startAutoProcessing()` (está comentado). Corregir esa ruta **empezaría a emitir BEZ** (bonos diarios y logros): es una decisión de emisión
  del negocio, no un arreglo técnico; las barreras ya están puestas para cuando se tome.

| DAO y DeFi (`DAODelegate`, `DAOProposal`, `DAOSettings`, `DAOVote`, `DeFiProposal`, `TreasuryTransaction`) | 2026-11-15 | **Retirados, no migrados.** Eran código muerto: `routes/daoRoutes.js` y `routes/deFi.routes.js` no se montan en ningún sitio (`/api/dao` y `/api/defi` responden con `deprecatedSubappRoute` hacia BZ Wallet y BZ Capital). Borrados las dos rutas, `daoMockData.js`, `seeds/daoSeed.js` (+ el script `seed:dao`), `services/defi-integration.service.js` (sólo lo usaba esa ruta) y los seis modelos de Mongoose. |

| Tesorería (`routes/treasury.routes.js`: `TreasuryConfig`, `WithdrawalRequest` definidos en línea) | 2026-11-28 | Tablas `treasury_config`, `treasury_signers`, `treasury_withdrawals`, `treasury_withdrawal_signatures` y `treasury_audit_log` (migración 028), `models/pg/Treasury.js`, `services/treasuryVault.js` y `services/treasuryVerifier.js`; la ruta sobre Postgres. 19 casos contra Postgres real (`tests/integration/treasury-pg.test.js`) y 12 sin base en el CI (`tests/treasury-verifier.test.js`). |

**Tesorería: qué estaba mal y qué cambia (la parte más delicada: mueve dinero).** Montada sólo para administradores, pero:
- **La multifirma no funcionaba:** el firmante era `req.user?.address || 'admin'`, y `verifyAdminToken` pone `req.admin`, no `req.user`: toda firma era del literal `'admin'`, así que se firmaba una vez y la segunda
  daba «Already signed». Y de haber tenido identidad, la `signature` se guardaba **sin verificar** y el firmante no se comparaba con `authorizedSigners`. Ahora aprobar = firmas EIP-191 de firmantes autorizados distintos,
  **recuperadas por el servidor** (la dirección no se declara), sobre un mensaje que incluye importe, moneda, destino y solicitante (la API lo devuelve en `signingMessage`); quien solicita no puede firmar, nadie firma dos
  veces (UNIQUE) y una firma de una retirada no vale en otra.
- **Cerrar una retirada era un acto de fe:** `execute` marcaba `completed` con el `txHash` que enviara el cliente. Ahora se comprueba en cadena (`treasuryVerifier`): sale de la wallet de la tesorería, va al destino aprobado, por
  el importe y con 12 confirmaciones (ETH nativo o transferencias de BEZ); USD exige la referencia bancaria. Un hash sólo puede cerrar una retirada y el cierre es atómico (5 ejecuciones simultáneas → una).
- **Un solo administrador podía saltarse la multifirma:** `PUT /config` permitía a cualquier admin reescribir los firmantes autorizados, la wallet, los límites y el banco. Ahora sólo un `SUPER_ADMIN` con identidad propia, y todo queda
  auditado. El token heredado (`ADMIN_TOKEN`, compartido) sigue pudiendo **leer** pero ya no escribe ni mueve dinero.
- **Límites sólo por petición:** se comprobaba cada retirada contra el tope diario, así que bastaba pedir varias. Ahora los límites de ETH son **acumulados** (24 h y 30 días, contando lo pendiente, aprobado y completado) bajo
  bloqueo; una retirada rechazada libera el cupo.
- **Datos bancarios en claro** (con un comentario «encrypted»): ahora AES-256-GCM con `TREASURY_VAULT_KEY`; sin clave no se guarda ni lee ningún dato bancario (503). El panel reenvía la configuración tal como la recibió, con el número de
  cuenta enmascarado: **ese reenvío pisaba la cuenta real con `****1234`**; ahora se ignoran los valores enmascarados.
- **Auditoría reescribible:** era un array dentro del documento de configuración que cada `PUT /config` podía alterar y que guardaba el cuerpo entero (datos bancarios incluidos). Ahora es una tabla de **sólo añadir** (un trigger rechaza
  UPDATE, DELETE y TRUNCATE) que registra los nombres de los campos cambiados, no sus valores bancarios.
- **`/stats` devolvía cifras fijas inventadas** (`currentEthBalance: 50.5`, `totalReceived: 100.25`…) en un panel financiero. Ahora salen de la base y, si hay wallet y RPC, el saldo real en cadena; si no, `null`.
- Nuevo `POST /withdrawals/:id/reject` (el estado `rejected` existía pero no había ruta).

**Para producción (tesorería):** definir `TREASURY_VAULT_KEY` (32 bytes en hex o base64; si se pierde, los datos bancarios guardados no se recuperan), registrar en la configuración la wallet de la tesorería y los firmantes autorizados (hoy no hay
ninguno: hasta entonces no se puede aprobar nada, que es lo seguro), y aplicar la migración 028. Los datos de Mongo no se copian. El panel (`TreasuryManagement.jsx`) no tiene todavía pantalla para firmar y ejecutar: firmar exige que cada firmante
firme `signingMessage` con su wallet.

**Por qué se retiró en vez de migrar DAO y DeFi** (lo que había dentro, por si alguien lo echa de menos):
- Las lecturas servían **datos de ejemplo fijos** (`USE_MOCK_DATA = true`: «1.250 miembros», propuestas y delegados inventados) y las escrituras no funcionaban: usaban `User` (comentado) y
  `user.wallet.bezBalance`, que el usuario de Postgres no tiene.
- **No tenían autenticación** (el middleware estaba comentado «temporalmente»): crear propuestas, votar, ejecutar («solo admin»), delegar, ingresar en tesorería, reclamar recompensas y **cambiar la
  configuración del DAO** (`PUT /settings`) estaban abiertos, y el voto tomaba el votante del cuerpo. Mientras no estaban montadas no eran explotables; migrarlas habría sido publicarlas.
- La gobernanza real es on-chain (`BeZhasDAO`) y la interfaz vive en BZ Wallet (`/dao`) y BZ Capital. Si algún día hace falta una caché off-chain de propuestas y votos, hay que diseñarla con el poder de
  voto leído de la cadena en una instantánea (no del saldo en el momento de votar) y con sesión; no reanimar este prototipo.

**Lo que se encontró al migrar la validación de contenido:**
- **Pagos validados guardados en memoria:** el modelo `Validation` usaba Mongo sólo si había conexión y, si no, un `Map` del proceso. En producción sin Mongo, el registro de una validación **pagada**
  (sesión de Stripe + transacción en cadena + gas) vivía en memoria: se perdía al reiniciar, no lo compartían las instancias de Cloud Run y nadie se enteraba. Ahora se guarda siempre en Postgres, y un
  fallo de la base **ya no se disfraza de éxito** (`queueValidation` devuelve el error). Si el registro de una validación ya confirmada en cadena no se puede guardar, el log incluye ahora la
  transacción y la sesión de pago para poder conciliarlo a mano.
- Una misma sesión de pago o transacción en cadena sólo puede registrarse una vez (índices únicos): un job reintentado tras la confirmación ya no duplica el pago.
- Un registro `confirmed` no se degrada (un reintento tardío con error no puede marcar como fallida una validación pagada).
- Los filtros de `find/findOne/count` eran los de Mongo (cualquier clave y operador: `$where`, `$ne`…); ahora sólo se aceptan campos conocidos.
- La cola enviaba `contentType` y `contentUri` y el esquema de Mongoose los descartaba: ahora se conservan.
- `backend/migrations/001_create_validation_tables.sql` (`content_validations`) **nunca formó parte de `db/migrations`** (usa ids enteros y una tabla `content` que no existe): no se aplica ni se toca; la tabla
  nueva es `validation_records`.
- Sigue en `database/inMemoryDB.js` el almacén en memoria de `validations`, ya sin usos.

**Lo que se encontró al migrar campañas y anunciantes:**
- **Mass assignment:** al crear, `creative`, `targeting`, `budget` y `schedule` se guardaban tal cual venían del cliente (Mongoose descartaba lo que no estaba en el esquema; en JSONB no).
  Ahora `Campaign.normalizar` se queda con los campos conocidos, con su tipo, sus enumerados y topes de tamaño; el estado, las métricas y `approvedBy` no son editables.
- **La edición se saltaba los mínimos:** `PUT /campaigns/:id` fusionaba el presupuesto sin validarlo (Mongoose lo validaba en `save`). Ahora la edición lleva las mismas
  validaciones del alta, los CHECK de la tabla y la regla «fin no anterior al inicio».
- **Suspensión incompleta:** al suspender a un anunciante sólo pasaban a `suspended` sus campañas **activas**; una pausada o aprobada se podía reanudar estando él suspendido. Ahora
  se suspenden las activas, aprobadas y pausadas en la misma transacción, el anunciante suspendido no puede reanudar y el administrador no puede reactivar su campaña sin
  reactivarlo antes (409).
- **Carreras entre administradores:** aprobar, rechazar, pausar y reanudar eran leer-modificar-guardar. Ahora son `UPDATE … WHERE status = …` atómicos: de 6 aprobaciones
  simultáneas pasa una. La edición sólo ocurre si la campaña sigue en borrador o pendiente.
- El mensaje del wizard de perfil decía siempre «actualizado» (`isNew` ya era falso tras `save`); ahora distingue creado de actualizado. El perfil se busca sólo por usuario (antes
  también por wallet, lo que permitía leer el perfil de otro usuario con la misma wallet).
- Se quitan los «fallbacks» que devolvían una lista vacía con 200 si la base fallaba.
- **Sin cambios de comportamiento a propósito:** una pausa del administrador sigue pudiendo reanudarla el anunciante (no hay estado propio para «pausada por admin»; si se quiere
  forzar, el administrador debe usar «suspender»).

**Lo que se encontró al migrar el saldo publicitario (dinero):**
- **Vulnerabilidad real:** `POST /api/billing/add-bez-funds` acreditaba el importe que dijera el cliente con **cualquier `txHash`**: había un `TODO` donde debía
  comprobarse la transacción. Cualquier usuario autenticado podía regalarse saldo. Ahora se acredita **sólo lo que demuestra la cadena** (un `Transfer` de BEZ desde la
  wallet del usuario a `BEZ_ADS_DEPOSIT_ADDRESS`, con 20 confirmaciones) e ignora el importe del cliente; un hash no se puede acreditar dos veces (índice único). **Sin
  `BEZ_ADS_DEPOSIT_ADDRESS` configurada el endpoint responde 503**: hay que definirla (qué dirección recibe los BEZ de publicidad es decisión de negocio) antes de que
  vuelva a funcionar.
- El webhook de Stripe marcaba la recarga como completada y sumaba el saldo **sin comprobar si ya lo había hecho**: una entrega repetida (Stripe reintenta) abonaba dos
  veces. Ahora el paso a `completed` y el abono son una transacción SQL y sólo la primera entrega abona; además se abona lo que Stripe cobró, no lo guardado, y un
  importe o moneda distintos no abonan nada.
- `AdBalance` se modificaba en memoria y se guardaba (leer-modificar-guardar): abonos simultáneos se perdían y dos cobros podían gastar el mismo saldo. Ahora cada
  operación es una sentencia atómica con `CHECK (saldo >= 0)`: 30 cobros simultáneos con saldo para 20 dejan pasar exactamente 20.
- El saldo sumaba EUR y BEZ **sin convertir** (`fiat + bez`); ahora usa el precio BEZ/EUR del oráculo (`AdBalance.availableEur`).
- Aparecida al probar: dos primeros abonos simultáneos de un usuario nuevo chocaban en el índice de la wallet (`ON CONFLICT (user_id)` no lo cubría).
- `/balance` devolvía un saldo vacío con 200 si la base fallaba («Base de datos no disponible»): el usuario veía 0 en vez de un error. Se quita.
- Si Stripe falla al crear el PaymentIntent, la recarga pendiente se cierra como fallida en vez de quedar huérfana.
- Nadie descuenta saldo todavía (el gasto de campañas no está implementado): `AdBalance.deduct` queda listo y probado para cuando se conecte.

**Publicidad completa:** campañas y anunciantes se migraron después (fila siguiente). El historial de facturación sigue sin incluir el nombre de la campaña (`populate`): `billing_transactions.campaign_id` ya es compatible (UUID), falta añadir el JOIN cuando se conecte el cobro de campañas.

**Lo que se encontró al migrar el puente y OpenClaw (varios son vulnerabilidades):**
- **La migración anterior del router estaba a medias y no funcionaba:** `routes/bridge.routes.js` ya importaba `models/pg/BridgeSyncedItem` y `BridgeShipment`, pero llamaba a
  `findOneAndUpdate` y `findOne`, que esos modelos no tienen. La sincronización de inventario respondía **200 sin guardar nada** (cada ítem fallaba y el error se metía en `saveErrors`) y
  `/logistics/update` daba 500. Ahora los dos modelos tienen `upsert`/`upsertStatus` atómicos y las cuatro rutas guardan de verdad.
- **Las claves del Bridge se guardaban en claro** (Mongo) y el listado de admin sólo las enmascaraba al mostrarlas. Ahora se guarda `sha256(clave)` y el prefijo; la clave completa se ve una
  sola vez, al crearla o regenerarla. **Las claves que existieran en Mongo no se copian** (no hay forma de hashearlas sin leerlas): hay que emitir claves nuevas a los integradores.
- **`permissions` no se comprobaba en ninguna ruta:** una clave con todo a `false` podía sincronizar inventario, crear pedidos y actualizar envíos. Ahora cada ruta exige su permiso
  (`inventory`, `logistics`, `payments`, `orders`).
- **Suplantación de plataforma:** la cabecera `X-Platform-Name` sustituía a la plataforma de la clave, así que una clave de Vinted podía escribir inventario y pedidos como Amazon. La plataforma sale
  de la clave; sólo una de plataforma `other` puede declarar la suya (con formato acotado).
- **Un proveedor podía reescribir los envíos de otro:** cualquier clave actualizaba cualquier número de seguimiento. Ahora el envío es de la clave que lo crea (otra recibe 403).
- **La clave ya no viaja en la URL:** el router aceptaba `?apiKey=…`, que acaba en los logs de acceso. Sólo se acepta la cabecera `X-API-Key`.
- `ipWhitelist` y `expiresAt` se guardaban pero la lista blanca no se aplicaba; ahora sí (si la clave la tiene).
- **`/api/openclaw` quedaba abierto fuera de producción:** `if (NODE_ENV !== 'production') return next()` saltaba toda la autenticación, así que un staging, o cualquier despliegue sin `NODE_ENV`,
  dejaba abiertas la provisión, la revocación y la rotación de credenciales de clientes. Ahora la clave es obligatoria salvo en `test` y en `development` sin clave configurada; sin clave en
  otro entorno responde 503 (falla cerrado). Comparación en tiempo constante. **Hay que definir `OPENCLAW_API_KEY` en cada entorno que use estas rutas.**
- **Credenciales de OpenClaw en claro, y copiadas al registro de auditoría:** `provisionClient` guardaba `apiKey` y `webhookSecret` sin cifrar y pasaba el cliente entero como `newState` al
  `AuditLog`. Ahora van cifradas (AES-256-GCM, la misma `TREASURY_VAULT_KEY`; sin ella no se puede provisionar: falla cerrado), `client.credentials` no es enumerable (no sale en un
  `JSON.stringify` ni en un log) y `GET /client/:address` devuelve siempre `[REDACTED]`.
- **Rotaciones pisándose:** leer-modificar-guardar. Ahora la rotación corre con la fila bloqueada (`FOR UPDATE`): 8 rotaciones simultáneas dejan el contador en 8. Las estadísticas de las claves
  son `UPDATE … total = total + 1`: 40 peticiones simultáneas suman 40.
- Pedidos: el id usaba sólo `Date.now()` (dos pedidos en el mismo milisegundo chocaban con la restricción única); ahora lleva sufijo aleatorio. Un pedido repetido da 409 en vez de 500, y una plataforma fuera del enum
  de la tabla (`maersk`, `dhl`…) se guarda como `other` en vez de reventar. Se validan partes, líneas e importes.
- Los 500 ya no devuelven el mensaje interno de la excepción.

**Para producción (puente):** aplicar las migraciones 029 y 030 antes de desplegar; definir `OPENCLAW_API_KEY` y `TREASURY_VAULT_KEY`; emitir claves nuevas del Bridge; y recordar que los
clientes de OpenClaw provisionados en Mongo no se copian (se reprovisionan al renovar).

**Adaptadores, core e ingresos del puente (segunda parte):**
- **Los adaptadores no podían guardar nada:** Vinted, Airbnb y Maersk llamaban a `findOneAndUpdate` sobre los modelos pg (y Maersk, además, sobre `LogisticsShipment`), que no lo tienen: el webhook fallaba con un
  `TypeError`. Los de pedidos usaban aún el modelo de Mongoose. Ahora todos escriben en Postgres (`createIfAbsent`, `updateByExternal`, `markPaidByExternal`, `upsert`, `mergeMetadata`).
- **Los webhooks no eran idempotentes y pagaban dos veces:** una venta de Vinted o una confirmación de Airbnb repetida (los dos reintentan) volvía a emitir `payment_received`, y de ahí cuelgan los pagos y las
  recompensas. Ahora el pedido se crea una sola vez y el evento sólo sale en la transición real a «pagado» (`markPaidByExternal` es un `UPDATE … WHERE payment_status <> 'paid'`).
- **Ingresos de TODA la plataforma visibles para cualquier usuario con sesión:** `/api/developer/revenue/stats` tenía el filtro por vendedor comentado («ejemplo»): totales, nº de ventas, desglose por plataforma y
  últimas transacciones eran los de todos. Ahora son sólo de los pedidos pagados creados con las claves del Bridge del propio usuario (`bridge_orders.api_key_id → bridge_api_keys.user_id`); los pedidos sin clave
  (adaptadores, detección dinámica) no son de ningún usuario. **Además esa ruta no llegaba a cargarse**: importaba `middleware/auth`, que no existe, y el Hub respondía 503 (`optionalRuntimeRoutes`). Al quitar el import
  roto el panel de ingresos del Hub vuelve a funcionar, con los datos ya acotados. Tampoco habría funcionado antes: usaba `AuditLog.find().sort().limit()`, que el modelo pg no tiene.
- **La plataforma del pedido era un ENUM cerrado** (`vinted`, `amazon`, `ebay`, `other`): el pedido de `airbnb` fallaba y mapear lo demás a `other` hacía chocar dos plataformas con el mismo id externo. Pasa a texto con
  CHECK de formato (migración 030), junto con los estados `pending_shipment` y `cancelled` que los adaptadores ya escribían.
- El core guardaba los pedidos detectados por IA con un id de clave inventado (`65f1a2b3c4d5e6f7a8b9c0d1`) que no es un UUID: ya no (queda NULL), y el id externo lleva la plataforma para no fundir dos pedidos iguales.
- **Los tests del puente no probaban lo que decían:** `jest.config.js` usa `transform: {}` (sin Babel), así que `jest.mock` no se hoistea y los mocks puestos después de los `require` nunca se aplicaban:
  `bridge.core.test.js` fallaba en las dos pruebas de sincronización y `payment-bridge-wiring.test.js` ni arrancaba (mockeaba un fichero con otra capitalización, que no existe en Linux). Corregidos, y entran en el CI.
- `/api/v1/bridge/*` y `/api/v1/bridge/admin/*` **no están montadas en el Hub** (devuelven la redirección de `deprecatedSubappRoute` hacia la Wallet): el código de `routes/bridge.routes.js` y `bridgeAdmin.routes.js` queda migrado
  y probado pero hoy sólo lo sirve quien lo monte (la SubApp de la Wallet). `/api/openclaw` y `/api/developer/revenue` sí las sirve el Hub.

Borrados los modelos de Mongoose `BridgeOrder`, `BridgeShipment` y `BridgeSyncedItem` (nadie del repositorio los importaba ya).

**Pendiente del puente:** `routes/logistics.routes.js` y `models/LogisticsShipment.model.js` (Mongo), que son el módulo de logística, no el puente.

**Lo que se encontró al migrar la consola de desarrollador (varios son vulnerabilidades):**
- **Las claves se guardaban en claro:** `api_keys.key` (UNIQUE NOT NULL) tenía la clave COMPLETA además del hash, y ningún código la leía (el gateway valida por `key_hash`). Una copia de la tabla daba acceso a todas
  las integraciones. La migración 031 borra el valor en claro de las filas existentes (deja el prefijo para el panel) y la clave sólo se ve al crearla o rotarla. **Las claves siguen funcionando:** se validan por hash.
- **Las claves de la consola no servían para nada:** sin Mongo (el caso real) se guardaban en un `Map` en memoria: se perdían al reiniciar y el gateway, que valida contra `api_keys`, no las reconocía. Con Mongo, el controlador
  llamaba a `countDocuments`/`find` sobre el modelo pg, que no los tiene. Y un usuario sin identidad actuaba como `mock-admin-id`. Ahora hay una sola vía sobre Postgres y siempre con usuario autenticado
  (un id de token que no sea un UUID de usuario da 401).
- **Escalada de permisos:** `permissions` se guardaba tal como llegaba: un desarrollador podía darse `payments:swap`, `gov:vote:cast`… Ahora sólo se admiten los scopes de su sector (la misma lista que rellena el formulario;
  un test la compara con el frontend), y el sector tiene que ser uno conocido (antes iba dentro del texto de la clave).
- **Límites de uso elegidos por el propio usuario:** `rateLimit` del cuerpo se guardaba sin tope. Ahora un usuario sólo puede bajarlos respecto al valor por defecto; el administrador puede subirlos.
- **SSRF en los webhooks:** la URL sólo pasaba por `new URL()`. Ahora hace falta https, sin credenciales y sin destinos internos (loopback, redes privadas, 169.254.x/metadatos, IPv6 local, IP en decimal/hex). Es la primera
  barrera: quien envíe el webhook tiene que volver a comprobar la IP a la que resuelve el nombre.
- **Los secretos de los webhooks salían en cada listado** (GET de la clave y de los webhooks). Ahora sólo se ven al crear el webhook.
- **Límite de claves salteable:** contar y crear eran dos pasos, y peticiones simultáneas superaban el máximo de 10 (50 el administrador). Ahora es una transacción con un bloqueo por usuario: 16 creaciones simultáneas dejan exactamente 10.
- Un `PUT` podía poner `status: 'revoked'` o reactivar una clave revocada; ahora sólo `active`/`suspended`, y una clave revocada no se puede editar, rotar ni probar. Altas simultáneas de webhooks se pisaban (leer-modificar-guardar);
  ahora son atómicas, con un máximo de 20 por clave.
- `GET /api/developer/usage-stats/:address` es público (sin sesión) y buscaba por un campo `owner` que el modelo pg no tiene; ahora suma las claves vivas de la wallet (`users.wallet_address`) y exige una dirección válida.

**Para producción (usuarios):** aplicar la migración 032.

**Para producción (consola):** aplicar la migración 031 antes de desplegar. Es irreversible por diseño (borra las claves en claro); las claves existentes siguen siendo válidas.

**Lo que se encontró al migrar perfil, actividad y el modelo `User` (varios son vulnerabilidades):**
- **Cualquiera podía editar el perfil de cualquiera:** `PUT /api/users/profile/:address` no pedía sesión (importaba `requireAuth` y `requireOwnership` y no los usaba): nombre, email, avatar y portada de cualquier wallet.
  Ahora hace falta un JWT firmado y que la dirección sea la de la sesión (un administrador tampoco edita por esta vía). El cuerpo sólo puede llevar campos de perfil; rol, wallet, contraseña y suscripción se ignoran.
- **El email de cualquiera era público, y consultar un perfil creaba un usuario:** `GET /profile/:address` devolvía email, rol y suscripción, y daba de alta una cuenta por cada dirección consultada. Ahora el perfil público no lleva
  datos privados (sólo el dueño los ve), no crea nada (404 si no existe; el frontend ya tolera el 404 con un perfil local) y la búsqueda no distingue mayúsculas.
- **XSS almacenado en avatar y portada:** `z.string().url()` acepta `javascript:alert(1)` y `data:text/html,…`. Ahora sólo http(s). Intereses acotados (30 de 50 caracteres).
- **`requireAuth` y `protect` daban 500 en TODA petición autenticada:** `await User.findById(id).select('-password')` encadenaba `.select` sobre una promesa (el modelo pg es `async`). Con usuarios de Postgres ninguna ruta protegida
  por esos middlewares podía funcionar. `User.findById` devuelve ahora una consulta perezosa con `.select()` (exclusiones e inclusiones), `.lean()` y `.populate()`; arregla también los otros ocho sitios con el mismo patrón
  (`auth.routes`, `admin.auth.routes`, `social.routes`, `vip.controller`, `subscription.service`). Un id que no es UUID da «no existe», no un error de Postgres.
- **`user.save()` fallaba siempre:** volcaba todos los campos del objeto, incluidos alias como `is2FAEnabled` (→ columna inexistente `is2_f_a_enabled`). Entre otras cosas, el ascenso automático de las wallets de `ADMIN_WALLETS`
  (`ensureSuperAdminRole`) lanzaba un error SQL en cada inicio de sesión de esas cuentas. Ahora guarda sólo lo que cambió y que es columna real, y los alias heredados (`isVIP`, `vipTier`…) van a su columna; los campos de
  Mongoose sin columna (`isVerified`, `isBanned`) se ignoran.
- **Actividad y estadísticas en memoria, sin dueño ni tope:** tres `Map` de proceso (se perdían al reiniciar y crecían sin límite: cada petición anónima añadía una entrada) y `track-visit`/`sync-activity`/`track-interaction` aceptaban
  cualquier dirección sin sesión. Ahora exigen sesión y la dirección de la cuenta, validan y acotan lo que reciben (segundos por llamada, interacciones, longitud de textos, tamaño de `metadata`), los contadores son atómicos
  (25 visitas simultáneas suman 25) y el historial guarda las últimas 500 entradas por usuario. Historial y estadísticas son sólo del dueño.
- Un email cambiado queda sin verificar. `username` pasa a ser único sin distinguir mayúsculas (409 si choca); si una base ya tiene duplicados, el índice no se crea y la migración avisa.

**Modelo de roles (decidido el 2026-11-29) y lo que se encontró al migrar la administración de usuarios:**
- **Modelo:** `users.roles` (lista) es la fuente de verdad; `role` es el rol más alto de esa lista (ADMIN > MODERATOR > EDITOR > HUMAN_RESOURCES > DEVELOPER > CERTIFIED_USER > USER), calculado al cargar el usuario
  (`config/userRoles.js`). Baneo y verificación del perfil son columnas (migración 033); la verificación del perfil no es la del email (`is_email_verified`).
- **Ningún administrador real podía usar las rutas de administración:** `requireAdmin` leía `req.user.role`, que el usuario de Postgres no tenía (sólo `roles`). Y las rutas trabajaban sobre el `User` en memoria de `mockModels`:
  nada se guardaba de verdad (baneos, roles, contraseñas, verificaciones).
- **`DEVELOPER` ya no es administrador:** `requireAdmin`, `requireModerator` y `authAdmin` (panel de plugins, que además exigía un rol «Admin o Developer») aceptaban `DEVELOPER`. Es un desarrollador de la API
  (claves, webhooks): con ese rol se podía banear usuarios y cambiar contraseñas. Ahora `requireAdmin` exige `ADMIN` y `requireModerator`, `MODERATOR` o `ADMIN`.
- **Un administrador normal no crea ni destituye administradores:** dar o quitar `ADMIN`, banear a otro administrador o cambiarle la contraseña (equivale a tomar su cuenta) sólo lo hacen las wallets de
  `SUPER_ADMIN_WALLETS`. Se mantiene que un Super Admin no se modifica, banea ni cambia de contraseña desde aquí, y que nadie se baja el rol ni se banea a sí mismo.
- **Un baneado seguía entrando con `protect`:** sólo `requireAuth` comprobaba el baneo. Ahora `protect` también, y un administrador baneado deja de administrar. Al banear se guarda cuándo, quién y por qué.
- **Auditoría:** cada cambio de rol/suscripción/verificación, baneo, desbaneo y restablecimiento de contraseña queda en `audit_logs` (quién, a quién, antes y después; la contraseña no se registra).
- **Contraseñas:** mínimo 8 caracteres (antes 6), máximo 128, bcrypt con coste 12 (antes 10).
- `requireOwnership` lanzaba un `TypeError` (500) con una cuenta sin wallet (sólo email). El bypass de desarrollo generaba un `ObjectId` de Mongo como id, que Postgres rechaza: ahora un UUID.
- El listado pagina (máximo 100 por página; antes cargaba todos los usuarios en memoria y filtraba en JS), busca sin distinguir mayúsculas en usuario, email, wallet y nombre tratando `%` y `_` como texto, y filtra por el rol
  más alto. Un id mal formado es 404, no un error de Postgres; los 500 no devuelven el mensaje interno.

**Para producción (administración de usuarios):** aplicar la migración 033 (después de la 032). **Cuentas con rol `DEVELOPER` que hoy administran** dejarán de poder hacerlo: si alguna debe seguir administrando, hay que darle el
rol `ADMIN` (un Super Admin, desde `PUT /api/admin/users/:id`).

**Pendiente de usuarios:** `middleware/authAdmin.js` (`validateAdminSignature`, usado por `routes/pluginRoutes.js`) valida una firma sobre un `message` que elige el cliente y no lleva nonce ni caducidad: quien capture una
cabecera firmada puede repetirla sin límite. Arreglarlo cambia el protocolo del cliente (el mensaje tiene que incluir un nonce o una marca de tiempo que el servidor compruebe). `subscription.service` escribe
columnas (`subscription_tier`, `token_lock_data`…) de una migración antigua que no están en todas las bases.

**Lo que se encontró al migrar afiliados y leads B2B:**
- `/api/affiliate/me` leía y escribía `user.affiliate.referralCode`, un campo de Mongo que el usuario de Postgres no tiene (el código vive en
  `users.affiliate_referral_code`): regeneraba un código en cada petición y `user.save()` intentaba escribir una columna `affiliate` inexistente.
  Ahora `User.ensureReferralCode` lo genera una vez, de forma atómica y sin pisar el existente.
- Aprobar un lead era leer-modificar-guardar: dos aprobaciones simultáneas (doble clic, dos administradores) **enviaban el mismo mensaje dos
  veces**. Ahora `B2BLead.approve` es un `UPDATE … WHERE outreach_status = 'needs_approval'`: sólo una pasa y el resto recibe «not pending approval».
- El código de referido usaba `nanoid`, ESM puro que no se podía cargar con `require` en las pruebas: se sustituye por `crypto.randomInt`.
- No hay quien escriba eventos `click`/`signup` todavía (sólo la lectura estaba conectada): `AffiliateEvent.record` queda listo para cuando se conecte.

**Lo que se encontró al migrar `contact`** (el modo Postgres ya estaba roto, no sólo el modelo):
- El worker buscaba al usuario con `User.findOne({$or: [{emailHash}, {phoneHash}]})`, una consulta de Mongo que el modelo pg ignora y
  devuelve `null`: **ningún contacto se emparejaba nunca**. Ahora `User.findByContactHashes` consulta `users.email_hash/phone_hash`.
- `User.update(id, {$set: ...})` generaba una columna `$set`: la marca de «ha sincronizado» no se guardaba.
- La recompensa de 50 BEZ no podía anotarse: `bezcoin_transactions.wallet_address` es NOT NULL y la llamada no lo enviaba, ni la moneda
  (caía en `EUR`) ni el estado. Ahora lleva wallet (409 `WALLET_REQUIRED` sin ella), `currency: 'BEZ'` y el contacto en `metadata`.
- La recompensa se podía cobrar varias veces con peticiones simultáneas (`findOne` + `save`). Ahora el paso a `invited` es un
  `UPDATE … WHERE status = 'is_user'` atómico y un contacto ya invitado no se reabre al re-sincronizar. Si falla el pago, el contacto
  se devuelve a `is_user`.

**Para producción:** aplicar la migración 021 (flujo de despliegue del Hub) antes de desplegar esta versión. Al no haber migración de
datos, los contactos que existieran en Mongo no se copian; como el emparejamiento en Postgres no funcionaba, no hay nada válido que perder.

## Hecho en la primera ronda

- Retirados tres modelos que nadie referenciaba (`ClothingRental.model.js`, `affiliateEvent.model.new.js`, `contact.model.new.js`).
- `MIGRATION_DIRECTIVE.md` corregido: decía que el gestor de paquetes destino era npm; es pnpm.
