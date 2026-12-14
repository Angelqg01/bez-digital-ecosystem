# Campaña de vídeo Q-Trust · YouTube y YouTube Ads

Preparado el 2026-12-14. No es asesoramiento legal ni financiero.

## 0. Antes de publicar (bloqueantes)

| # | Problema | Cómo se comprobó |
|---|---|---|
| 1 | `bezhas.com`, `api.` y `capital.` no responden (fallo TLS). El vídeo llevaría a una página caída | `curl` desde la máquina de desarrollo, 14-12; `google.com` respondía |
| 2 | El aviso legal tiene razón social, NIF, domicilio y registro como `[completar]` | `public/q-trust-web/legal.html` |
| 3 | La política de Google Ads [«Solicitation of funds»](https://support.google.com/adspolicy/answer/13528345) admite recaudar solo a políticos, partidos y entidades benéficas exentas. BeZhas no es ninguna: **los anuncios no deben pedir aportaciones**. Es una lectura de la política: confirmarla | Búsqueda del 14-12 |
| 4 | Crowdfunding sin meta, sin plazo de créditos ni devolución si la entidad no se constituye; falta confirmar con Stripe | `marketing/crowdfunding-bezhas/borrador-producto-stripe.md` |
| 5 | Riesgos ya anotados para inversores (multisig con una firma, clave expuesta en repositorio público, contratos sin auditar) | `reports/CAPTACION_INVERSORES_10-100M_2026-12.md`, 05-12. No reverificados |

## 1. Ficha de hechos

### Operativo o disponible

| Hecho | Etiqueta | Fuente |
|---|---|---|
| Diagnóstico Q-Readiness contratable: 6.000 €, 12.000 € o desde 25.000 € (sin IVA) | Disponible a la venta (la web está caída) | Web Q-Trust |
| BEZ-Coin, ERC-20 de utilidad en Polygon `0xEcBa…11A8` | En producción | `deployments/137.json` |
| Siete aplicaciones y OPERANT desplegados | Declarado en la web; **hoy no accesibles** | Web Q-Trust |
| 1.455 pruebas de contratos superadas, 0 fallos, 2 omitidas | Medido en local el 14-12 (`forge test`). No es una auditoría | Ejecución propia |

### Implementado o medido solo en pruebas

| Hecho | Etiqueta | Fuente |
|---|---|---|
| Firma ML-DSA-65 (FIPS 204) en la API | Implementada, por activar. Hoy no protege nada | `api/lib/apiPQC.js`, plan I+D §3 |
| Agrupar 80 eventos: de 199.676 a 1.485 unidades de gas por evento (134,5×) | Medido en cadena local, 21-08. El agrupado está apagado por defecto | Informe P&L (Drive), `cargoLinkBatcher.js` |
| BEZ-Pay para comercios | En pruebas | Web Q-Trust |

### En desarrollo, especificación o investigación

Q-Notary, Q-Vault, Q-Identity, Q-Agents y Q-Accounts · TLS híbrido X25519 + ML-KEM-768 (objetivo T2 2027) · sellado SLH-DSA y bóveda ML-KEM (T3 2027) · cofirmante poscuántico en testnet (T4 2027) · auditoría externa de las capas Q1–Q5 (objetivo finales de 2027) · credenciales y verificación en cadena (2028). Las fechas son objetivos.

### Las siete capas

| Capa | Qué protege | Mecanismo | Estado |
|---|---|---|---|
| Q1 Transporte | Conexiones | TLS híbrido | Especificación |
| Q2 API y avisos | Órdenes y webhooks | ML-DSA-65 | Implementada, por activar |
| Q3 Datos en reposo | Documentos | ML-KEM (FIPS 203) | Previsto |
| Q4 Identidad | Personas, empresas, agentes | Credenciales ML-DSA | Previsto |
| Q5 Sellado largo plazo | Contratos y actas | SLH-DSA (FIPS 205) | Previsto |
| Q6 Cuentas en cadena | Fondos y activos | Cofirmante poscuántico | Previsto, testnet |
| Q7 Gobierno | Inventario CBOM y rotación | Crypto-agility | Previsto |

### Cifras de tu guion anterior

| Cifra | Decisión | Motivo |
|---|---|---|
| 0,0043 € por operación | **Fuera** | Suma inferencia (3 llamadas) y coste L1 de una L2 sobre Ethereum que no está en producción |
| Retorno 2,3× a 4,1× | **Fuera** | Es un modelo, no una medición; sin línea base de ningún cliente |
| Seis organizaciones | **Fuera** | Son simuladas, no clientes. No nombrar navieras ni operadores |
| 1 de cada 3 decisiones en revisión | **Fuera** | Muestra de 9 tareas y 3 aprobaciones |
| 1.249 pruebas | Sustituida por 1.455 | Dato de hoy |
| 134,5× y 1.485 gas | Se usa con su etiqueta | Cadena de pruebas |
| «Más de 10.000 eventos/s» | **Fuera** | Cálculo teórico para una red propia sin uso en producción |
| Planes de 4.800 a 150.000 €/año | **Fuera** | La web vende hoy 99, 499 y 2.499 €/mes |
| «Falta gate-in y gate-out» | **Fuera** | El código ya los recoge; el informe era de agosto |

## 2. Objetivo: 10 M€ ahora y 100 M€ acumulados a 2030

Destino: investigación, seguridad de la IA, criptografía poscuántica e innovación I+D. El reparto entre las cuatro líneas está por decidir.

El vídeo anuncia los objetivos, pero **no invita a invertir**: quien quiera invertir pide el dossier privado. Las aportaciones desde 10 € compran créditos de uso y no son inversión, así que en pantalla no se les llama «inversores». El crowdfunding de inversión en la UE tiene un tope de 5 M€ por empresa en 12 meses. Vías según el informe del 05-12:

| Horizonte | Vía | Objetivo |
|---|---|---|
| 2027 | Inversores cualificados 3–6 M€, crowdfunding regulado hasta 5 M€, fondos públicos 1–3 M€ | 10 M€ |
| 2028–2029 | Serie A | 15–30 M€ |
| 2030 | Acumulado | 100 M€ |

El informe considera alcanzable el primer tramo en 12–18 meses; los 100 M€ dependen de clientes reales y auditoría publicada.

**Por confirmar con un abogado antes de publicar:** qué forma jurídica se constituye en Dubái; si puede recibir aportaciones de residentes en la UE y en Emiratos, y con qué permiso; qué entidad recibirá los 10 M€ (la organización o la sociedad BeZhas); y si anunciar las cifras en abierto cuenta como promoción de una oferta.

## 3. Guion maestro (3:42)

Rótulo fijo en toda cifra: **[En producción] [Implementado, por activar] [Medido en pruebas] [En desarrollo]**.

| Tiempo | En pantalla | Narración (ES) | Narration (EN) |
|---|---|---|---|
| 0:00–0:22 | Contrato «firmado en 2026»; línea de tiempo hasta 2035. Rótulo: «Ilustración» | Este contrato se firma hoy y tiene que seguir valiendo en 2035. La firma que lo protege se diseñó para ordenadores clásicos. Nadie sabe el año exacto en que un ordenador cuántico podrá romperla. Pero migrar lleva años, y el reloj ya ha empezado. | This contract is signed today and must still hold in 2035. The signature protecting it was designed for classical computers. Nobody knows the exact year a quantum computer will break it. But migration takes years, and the clock is already running. |
| 0:22–0:50 | Tres tarjetas: «Cosechar ahora, descifrar después» · «La firma vive más que el algoritmo» · «Blockchains con ECDSA» | Hay tres motivos para actuar. Lo que hoy viaja cifrado puede copiarse y leerse más adelante. Escrituras, certificados y garantías deben poder comprobarse durante décadas. Y redes como Bitcoin, Ethereum o Polygon firman con un método que el algoritmo de Shor puede romper. | Three reasons to act. Encrypted data sent today can be copied now and read later. Deeds, certificates and guarantees must remain verifiable for decades. And networks such as Bitcoin, Ethereum and Polygon sign with a scheme Shor's algorithm can break. |
| 0:50–1:08 | 2024 · 2026 · 2030 · 2035. Fuente: NIST y hoja de ruta UE (junio 2025) | En 2024, NIST publicó los estándares poscuánticos FIPS 203, 204 y 205. La Unión Europea pide empezar la transición en 2026, tener lo crítico en 2030 y completarla, donde sea viable, en 2035. | In 2024 NIST published the post-quantum standards FIPS 203, 204 and 205. The European Union asks to start the transition in 2026, cover critical systems by 2030 and complete it, where feasible, by 2035. |
| 1:08–1:50 | Las siete capas, cada una con su estado | Q-Trust es el diseño de BeZhas para hacerlo por capas: transporte, API, datos guardados, identidad, sellado a largo plazo, cuentas en cadena y gobierno. El principio es híbrido: clásico y poscuántico juntos. Y ágil: cambiar de algoritmo debe ser configuración, no reescribirlo todo. Hoy la firma ML-DSA está implementada en nuestra API, todavía por activar. El resto está en especificación o desarrollo, y lo decimos en cada capa. | Q-Trust is BeZhas's design to do it layer by layer: transport, API, stored data, identity, long-term sealing, on-chain accounts and governance. The principle is hybrid: classical and post-quantum together. And agile: changing an algorithm should be configuration, not a rewrite. Today ML-DSA signing is implemented in our API, not yet enabled. The rest is in specification or development, and we say so layer by layer. |
| 1:50–2:25 | «1.455 pruebas de contratos · 14-12-2026 · no es auditoría»; barra 199.676 → 1.485 «cadena de pruebas, lote de 80»; mapa de sectores «objetivos» | No pedimos fe. Nuestros contratos superan 1.455 pruebas automáticas, que no sustituyen a una auditoría externa. En una cadena de pruebas, agrupar ochenta eventos en un solo registro redujo el gas por evento 134 veces. Es la base para sellar evidencias en puertos y logística, energía, industria, finanzas y sector público. Esos usos son objetivos, no contratos firmados. | We do not ask for faith. Our contracts pass 1,455 automated tests, which do not replace an external audit. On a test chain, grouping eighty events into one record cut gas per event 134 times. It is the basis for sealing evidence in ports and logistics, energy, industry, finance and the public sector. These uses are goals, not signed contracts. |
| 2:25–2:42 | «Q-Readiness · desde 6.000 € + IVA»; inventario CBOM y plan | ¿Diriges una empresa? Empieza por saber qué firmas, qué guardas y con qué lo proteges. El diagnóstico Q-Readiness está disponible hoy: inventario de tu criptografía, medida del riesgo y plan por fases. | Do you run a company? Start by knowing what you sign, what you store and what protects it. The Q-Readiness assessment is available today: a cryptography inventory, a risk measure and a phased plan. |
| 2:42–3:02 | «Plan I+D · Primer objetivo: 10 M€ · 2030: 100 M€ acumulados» y cuatro líneas: investigación, seguridad de la IA, criptografía poscuántica, innovación I+D. Rótulo: «Objetivos, no fondos comprometidos» | Nuestro plan tiene cuatro líneas: investigación, seguridad de la inteligencia artificial, criptografía poscuántica e innovación. El primer objetivo es reunir diez millones de euros, y cien millones acumulados hasta 2030. Son objetivos, no dinero ya comprometido. | Our plan has four lines: research, AI security, post-quantum cryptography and innovation. The first goal is to raise ten million euros, and one hundred million in total by 2030. These are goals, not money already committed. |
| 3:02–3:25 | «Organización Q-Trust · en constitución en Dubái»; tramos 10 / 250 / 1.000 / 5.000 € y destino del dinero | La organización Q-Trust está en fase de constitución en Dubái, y cada aportación ayuda a completarla antes. Hoy cobra y factura BeZhas. Puedes apoyar desde diez euros y recibes créditos de uso y reconocimiento: constitución, auditoría, especificaciones e infraestructura. | The Q-Trust organisation is being incorporated in Dubai, and every contribution helps complete it sooner. Today BeZhas charges and invoices. You can support from ten euros and receive usage credits and recognition: incorporation, audit, specifications and infrastructure. |
| 3:25–3:42 | Aviso legal fijo ≥ 8 s + URL `bezhas.com/q-trust` | No es una inversión: no hay acciones, dividendos, rentabilidad ni tokens. Las fechas son objetivos. Entra en bezhas punto com barra q-trust, mide tu exposición en un minuto y habla con nosotros. | This is not an investment: no shares, dividends, returns or tokens. Dates are targets. Visit bezhas dot com slash q-trust, measure your exposure in one minute and talk to us. |

### Tramos (pantalla 2:42)

| Desde | Recibes |
|---|---|
| 10 € | Créditos por todo lo aportado, nombre en el muro (opcional), boletín trimestral |
| 250 € | Lo anterior, acceso anticipado y voto en encuestas de prioridades |
| 1.000 € | Lo anterior, sesión de 30 minutos y empresa destacada |
| 5.000 € | Lo anterior, taller para tu equipo y logotipo |
| Más de 10.000 € | Por transferencia, con identificación de la empresa (Ley 10/2010). Sin premio extra definido |

### Aviso legal en pantalla y descripción

> Información comercial. No es una oferta de valores ni una invitación a invertir. La aportación compra créditos de uso de Q-Trust y beneficios; no da acciones, participación en beneficios, intereses, dividendos ni BEZ-Coin, ni promete revalorización. BeZhas es una empresa con ánimo de lucro, no una fundación. La organización Q-Trust está en fase de constitución en Dubái; hasta entonces cobra y factura BeZhas. Los objetivos de 10 M€ y 100 M€ no son fondos comprometidos. Los beneficios se entregan cuando cada servicio esté disponible. Ninguna criptografía es irrompible. Las fechas son objetivos.

> Commercial information. Not an offer of securities or an invitation to invest. Contributions buy Q-Trust usage credits and benefits; they grant no shares, profit share, interest, dividends or BEZ-Coin, and no appreciation is promised. BeZhas is a for-profit company, not a foundation. The Q-Trust organisation is being incorporated in Dubai; until then BeZhas charges and invoices. The EUR 10M and 100M goals are not committed funds. Benefits are delivered when each service is available. No cryptography is unbreakable. Dates are targets.

### Descripción de YouTube

Lo que firmas hoy tiene que seguir valiendo en 2035. Mide tu exposición: https://bezhas.com/q-trust · Apoyar la organización: https://bezhas.com/q-trust-web/index.html#apoya · Contacto: yoelceo@bezhas.com
Capítulos: 0:00 El problema · 0:50 Plazos · 1:08 Las siete capas · 1:50 Pruebas · 2:25 Empresas · 2:42 Plan I+D · 3:02 Apoyar · 3:25 Aviso legal
(Pegar el aviso legal y los créditos de música.)

Si el vídeo maestro se promociona como anuncio, usar un corte sin el tramo 2:42–3:25 (cifras de captación y aportaciones).

## 4. Anuncios (sin pedir aportaciones, sin BEZ)

### 15 s · urgencia (no saltable o bumper largo)

| Tiempo | Pantalla | Voz ES / EN |
|---|---|---|
| 0–4 | Contrato; salta de 2026 a 2035 | ¿Tu firma de hoy valdrá en 2035? / Will today's signature hold in 2035? |
| 4–11 | «UE: empezar en 2026» | La computación cuántica obliga a migrar, y lleva años. / Quantum computing forces a migration that takes years. |
| 11–15 | URL y «No es oferta de inversión» | Mide tu exposición en Q-Trust. / Measure your exposure with Q-Trust. |

### 30 s · dirección y B2B

| Tiempo | Pantalla | Voz ES / EN |
|---|---|---|
| 0–5 | Sala de dirección | Si te piden tu plan poscuántico, ¿qué enseñas? / If asked for your post-quantum plan, what do you show? |
| 5–14 | 2030 · 2035 | La Unión Europea ya ha puesto plazos: lo crítico, en 2030. / The EU has set dates: critical systems by 2030. |
| 14–24 | Inventario, riesgo, plan | Q-Readiness inventaría tu criptografía, mide el riesgo y ordena la migración. / Q-Readiness inventories your cryptography, measures risk and orders the migration. |
| 24–30 | «Reserva 30 minutos sin coste» + URL | Empieza con treinta minutos, sin coste. / Start with a free thirty-minute call. |

### 45 s · retargeting (a quien vio ≥ 50 % del maestro)

| Tiempo | Pantalla | Voz ES / EN |
|---|---|---|
| 0–6 | Las siete capas | Ya conoces el problema. Esto es lo que hay y lo que falta. / You know the problem. Here is what exists and what does not. |
| 6–18 | «Disponible» frente a «En desarrollo» | Disponible: el diagnóstico. Implementada y por activar: la firma ML-DSA en la API. El resto, en desarrollo. / Available: the assessment. Implemented, not yet enabled: ML-DSA signing in the API. The rest is in development. |
| 18–32 | CBOM y fases | Sales con un inventario de qué proteger primero y un plan por fases, sin cambiar de sistemas para hacerlo. / You leave with an inventory of what to protect first and a phased plan, without changing systems to get it. |
| 32–45 | Precio y URL | Desde 6.000 euros más IVA. Reserva 30 minutos en bezhas.com/q-trust. / From 6,000 euros plus VAT. Book 30 minutes at bezhas.com/q-trust. |

Segmentación sugerida: dirección, TI y cumplimiento en logística, legal, finanzas, energía e industria de España y la UE. No fijar presupuesto hasta medir con una prueba pequeña.

## 5. Prompts de imagen y sonido

Base común para vídeo generativo:
`Dark-mode editorial tech style, background #0B1220, teal #00D4AA and gold #FFD700 accents, slow camera movement, 16:9, no logos, no brand names, no readable fake text, no identifiable people, no watermarks.`

| Escena | Prompt (añadir a la base) | Alternativa de archivo (Pexels) |
|---|---|---|
| Contrato | `close-up of a glowing digital contract seal developing a thin crack as light sweeps across it` | «signing contract» |
| Cosechar ahora | `streams of encrypted data flowing into a silent dark storage vault, clock reflection` | «data center» |
| Plazos | `minimal horizontal timeline with four glowing nodes lighting up one by one` (rótulos en montaje) | Animación propia |
| Siete capas | `seven translucent concentric shields assembling around a core, one solid and bright, six drawn as wireframes` | Animación propia |
| Economía real | `aerial shipping container port at dusk, then wind and solar grid, then server room` | «container port aerial», «solar farm» |
| Lotes | `eighty small light particles converging into a single block` | Animación propia |
| Organización | `network of nodes forming a circle around an open document` | «team meeting hands» |

- **Música (generador):** `Minimal electronic ambient with subtle strings, 100 BPM, gentle build, no drops, no vocals, sits under voiceover, 3:30.`
- **Música ya descargada:** `marketing/video-energia/musica/M1.mp3` (Rising Tide) para 0:00–1:50 y `M5.mp3` (At Launch) para el resto. Créditos obligatorios: «"Rising Tide", "At Launch" — Kevin MacLeod (incompetech.com), CC BY 4.0, http://creativecommons.org/licenses/by/4.0/», indicando si se recortan.
- **Efectos (Freesound, filtrar CC0):** `subtle glass crack`, `clean digital whoosh`, `soft data lock chime`, `low sub pulse`; todos de menos de 2 s.
- **Voz (TTS):** `Voz en español de España, serena y directa, ritmo de 140–150 palabras por minuto, sin tono de anuncio.`
- **Licencias:** guardar de cada archivo su URL, licencia y fecha. La Biblioteca de audio de YouTube está pensada para YouTube; no reutilizarla fuera sin revisar condiciones.

Para la locución y las animaciones, usar la GPU (`h264_nvenc`), como en `marketing/video-como-funciona/pipeline/`.
