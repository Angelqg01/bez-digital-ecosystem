# Vídeo «MCP de BeZhas + API Marketplace» — guion y plan de producción

| | |
|---|---|
| Formatos | **A)** YouTube 16:9 1920×1080, 9:00 · **B)** Reel Instagram 9:16 1080×1920, 1:45 (máx. 2:00) |
| Idiomas | ES y EN, 4 renders: `mcp-es-16x9`, `mcp-en-16x9`, `reel-es-9x16`, `reel-en-9x16` |
| Voz | Masculina, tono «CTO vendedor»: directo, ritmo rápido, frases cortas, cifras con pausa. Edge-TTS: `es-ES-AlvaroNeural` (+8 %) y `en-GB-RyanNeural` / `en-US-ChristopherNeural` (+8 %) |
| Música | Electrónica/synthwave energética, 120–128 BPM, −18 dB bajo la voz, *ducking* −8 dB al hablar, subida en cada cambio de bloque |
| Cierre | «Visita **bezhas.com**» + QR + CTA «Conecta tu IA al MCP de BeZhas» |

---

## 0. Reglas de veracidad (leer antes de grabar)

Heredadas de `marketing/video-tokenizacion/GUION.md` y comprobadas contra el código.

| Se puede decir | No se dice | Motivo |
|---|---|---|
| El MCP vive en `https://mcp.bezhas.com/mcp`, transporte `http`, cabecera `x-api-key`. **38 herramientas**: 28 de cliente + 10 de alta/despliegue (`docs/reference/CATALOGO_MCP.md`) | «Tu IA mueve dinero sola» | Las herramientas **preparan transacciones sin firmar**; firma la wallet y, según importe, 1 o 2 personas aprueban (`bezhas_tx_prepare`) |
| Tokenizar: `bezhas_tokenize_prepare` → fracciones ERC-1155 en Polygon (RWAFactory). Tarifa 100 BEZ. El emisor **declara** valoración y rendimiento | «Rentabilidad garantizada», «título de propiedad en blockchain», «regulado/auditado» | Es una cifra declarada; los derechos los fija la estructura legal de cada oferta |
| API Marketplace: el proveedor publica un *listing*; el consumidor llama a `/api/gateway/v1/marketplace/call/<slug>/…` con su api-key; el gateway valida, reenvía, mide y emite recibo; el cobro es en BEZ sin custodia | «Ya está en producción» | **Sin desplegar**: migraciones 076-079 sin aplicar, proxy apagado (`MARKETPLACE_PROXY_ENABLED`), `MarketplaceSettlement` sin desplegar ni auditar. Rotular las escenas **«Entorno de demostración»** |
| Nóminas (**fase beta**, decisión de Yoel 2026-11-27): hoy `bezhas_tx_prepare` admite propósito `payroll` (política, simulación, aprobaciones firmadas). Además **estamos desarrollando, en fase beta, un sistema para reducir impagos y demoras de las nóminas aportando liquidez con BEZ-Coin** | Que ya reduce impagos, plazos o cifras de ahorro; «nómina tokenizada» como producto de inversión | Es un objetivo en desarrollo: se rotula «FASE BETA» en pantalla y «el alcance y las condiciones pueden cambiar». Sin cifras hasta tener datos |
| BEZ solo existe en Polygon. Precio 0,0075 USD = **precio fijo de la fase semilla**, no de mercado | Pool, liquidez, cotización, BNB Chain | CLAUDE.md |
| Planes: herramientas de tokenización y pagos desde **Creator Pro** | «Gratis» | Starter solo ve información |

**Cifras externas (consultadas el 2026-11-27; verificar el día de publicar y rotular fuente en pantalla).** «Cuánto genera» = **valor on-chain**, no ingresos de las empresas.

| Dato | Cifra | Fuente |
|---|---|---|
| Valor distribuido de activos tokenizados (sin stablecoins) | ≈ **38–40 mil M USD** (rwa.xyz; otros rastreadores dan 24–43, según definición) | [rwa.xyz](https://app.rwa.xyz/) · [Cointelegraph](https://cointelegraph.com/news/tokenized-rwa-market-tops-43b-wall-street-pushes-deeper-onchain) |
| Bonos del Tesoro de EE. UU. tokenizados | ≈ **16 mil M USD**, 85 productos (ago-2026) | rwa.xyz |
| Valor «representado» | ≈ 390 mil M (**no usar como cifra de titular**: depende de Canton) | rwa.xyz |
| Dubái: Prypco Mint / DLD | piloto desde mayo-2025; 1.er proyecto agotado en 1 día con **224 inversores** (70 % primerizos); secundario desde 20-feb-2026; mínimo Dh 1.000; objetivo AED 60 mil M a 2033 (≈7 % de las transacciones) | [WAM](https://www.wam.ae/en/article/bjup30h-dld-launches-mena’s-first-tokenised-real-estate) · [Khaleej Times](https://www.khaleejtimes.com/business/property/dld-launches-tokenised-real-estate-project-prypco-mint) |
| Singapur: MAS Project Guardian | piloto con decenas de entidades; marco de colateral tokenizado v1.0 (19-nov-2026); SGD Testnet para liquidar con CBDC mayorista | [MAS](https://www.mas.gov.sg/schemes-and-initiatives/Project-Guardian) |
| California: Franklin Templeton (San Mateo) BENJI | primer fondo monetario registrado en la SEC con registro en cadena pública (2021); fondos monetarios tokenizados ≈ **2.600 M USD** | [Stellar](https://stellar.org/press/franklin-templeton-stellar-development-foundation-mark-five-years-of-benji-the-first-u-s-registered-tokenized-money-market-fund) |

No se afirma nada de la ley DFAL de California: la búsqueda no lo confirmó.

---

## 1. Cómo se hace: capturas + vídeo gratuito + pantalla «con cámara»

**Motor ya existente** en `marketing/video-como-funciona/pipeline/` (`tts.py` → `render.py` → NVENC en la RTX 5050, ver memoria de GPU). Se reutiliza con un `scenes.mcp.json` nuevo; no hace falta Premiere.

**El truco de «la cámara juega con el enfoque y el zoom»** = *virtual camera* sobre una grabación o captura en 4K:

1. Se graba la pantalla a **3840×2160** (o se captura cada pantalla a 2×). El plano final es 1080p, así que hay margen de **×2 de zoom sin pérdida**.
2. Cada escena define un `camera: {x, y, scale, t}` por *keyframes*; el reproductor HTML (`player.html`) aplica `transform: scale() translate()` con `cubic-bezier(.6,0,.2,1)`. Es lo que ya hacen el cursor y los resaltes de `video-tokenizacion/pipeline/overlay.js`.
3. **Enfoque:** el resto de la pantalla se desenfoca y oscurece (`filter: blur(6px) brightness(.55)` con máscara radial sobre la zona activa). Dos planos: *pantalla completa 1,0×* → *zoom 1,8× al campo* → *1,0×*.
4. **Reel 9:16:** la misma grabación con encuadre vertical que *sigue* el cursor (el recorte 1080×1920 se mueve sobre el 4K). Nunca se re-graba.
5. Marcas de paso: círculo numerado teal `#00D4AA` + *chip* con el comando.

**Qué se graba de verdad (no mockups):**

| Pieza | Cómo |
|---|---|
| Terminal: `claude mcp add --transport http bezhas https://mcp.bezhas.com/mcp --header "x-api-key: <CLAVE DE PRUEBA>"` | Con asciinema/`record.py`; **clave de prueba, nunca la real**. El resultado de `bezhas_tokenize_prepare` ya está en `video-tokenizacion/assets/mcp-tokenize-prepare.json` |
| Hub, BZ Capital, Pay | `video-tokenizacion/pipeline/record.py` (Playwright) sobre la **cadena local de demo** (`demo_env.sh`, chain id 137), rotulada «Entorno de demostración» |
| Marketplace | Llamada con `curl` al proxy con `MARKETPLACE_PROXY_ENABLED=true` en local, un *listing* de ejemplo, y el recibo devuelto |
| Chat con la IA (Claude Desktop/Cursor) | Grabación real usando las herramientas; se acelera ×1,5 con *speed ramp* |

**Metraje externo gratuito (licencia comprobada al descargar; guardar URL y licencia en `ATTRIBUTIONS.md`):**

| Uso | Dónde buscar (sin atribución obligatoria) |
|---|---|
| Ciudades: San Francisco/Silicon Valley, Dubái (Burj Khalifa, Marina), Singapur (Marina Bay) | **Pexels Videos**, **Pixabay Video** (buscar «Dubai skyline», «Singapore Marina Bay», «San Francisco aerial») |
| Puertos, contenedores, logística, oficina, manos con móvil | Pexels, Pixabay, Coverr, Mixkit |
| Grafismos de red/bloques | Los genera el propio motor (SVG/CSS), sin licencias |
| **Adobe Stock** | Solo si hay licencia de pago o *Express* con el plan que incluya Stock; los clips con marca de agua **no se publican**. El conector de Adobe de esta sesión requiere iniciar sesión (`/mcp`) y no lo he usado |
| Música | Pixabay Music o la sintética de `music.py` (sin licencias). Evitar pistas con Content ID |

Regla: nada de logos ni marcas de terceros (Franklin Templeton, DLD, MAS) como si fueran socios; si se citan, solo texto de fuente.

---

## 2. Escaleta del vídeo largo (9:00)

| T | Bloque | Imagen / cámara | Aprox. palabras ES |
|---|---|---|---|
| 0:00 | **Gancho + qué es BeZhas** | Corte rápido: puerto de noche → logo → mapa de SubApps; *zoom* a Hub | 150 |
| 0:50 | **Objetivo de la investigación** | Grafismo: 3 preguntas; recorte de docs | 120 |
| 1:30 | **Tipos de automatización** | Rejilla de 6 iconos; *zoom* uno a uno | 170 |
| 2:25 | **Tokenización hoy: sectores y cuánto vale** | Gráfico animado de barras (cifras de §0) | 170 |
| 3:20 | **Paso a paso 1: conectar el MCP** | Terminal 4K, zoom al comando y a la cabecera | 170 |
| 4:20 | **Paso a paso 2: tokenizar un activo desde tu IA** | Chat; zoom al JSON de `tokenize_prepare`; firma en wallet | 190 |
| 5:25 | **Paso 3: API Marketplace** | Terminal + Hub; recibo; flujo del dinero | 170 |
| 6:20 | **Beneficios: nóminas y activos** | Split de pantalla; lo que SÍ es hoy y lo que es hoja de ruta | 150 |
| 7:10 | **Ejemplos mundiales: California · Dubái · Singapur** | 3 tarjetas con metraje de ciudad + cifra rotulada | 190 |
| 8:15 | **Conclusión + CTA** | Pantalla de bezhas.com, QR | 100 |

---

## 3. Locución completa — ESPAÑOL (vídeo largo)

**[0:00 · GANCHO]** *(música a tope, 3 s sin voz y golpe)*
> ¿Y si tu inteligencia artificial pudiera tokenizar un edificio, cobrar una API y pagar una nómina… sin que tú toques un solo contrato? Eso es BeZhas. Una blockchain empresarial en Polygon, con su propio token, BEZ-Coin, y un conector, el MCP, que le da a tu IA las herramientas para trabajar con ella. Soy el CTO de BeZhas, y en nueve minutos te enseño cómo se conecta, paso a paso.

**[0:50 · OBJETIVO]**
> Antes, una pregunta: ¿por qué investigamos esto? Tres objetivos. Uno: que una empresa pase de cero a operar on-chain sin montar infraestructura. Dos: que cada operación tenga control humano y trazabilidad. Y tres: que cualquier IA, la que ya usas, pueda ser el panel de mando. No vendemos software. Ofrecemos un ecosistema de socios verificados.

**[1:30 · AUTOMATIZACIÓN]**
> Seis tipos de automatización. Pagos y cobros: SEPA, tarjeta o BEZ, con página de pago alojada. Logística y aduanas: trazabilidad de envíos y certificados de despacho. Tokenización: activos reales en fracciones. Recursos humanos: pagos de nómina con aprobaciones. Tesorería: swaps y staking de BEZ. Y agentes de IA por departamento, con OPERANT. Todo con política de importes: por encima de un límite, firma una persona; por encima de otro, dos.

**[2:25 · TOKENIZACIÓN HOY]** *(gráfico animado; rótulo «Fuente: rwa.xyz, nov-2026»)*
> ¿Cuánto hay hoy en juego? Los activos del mundo real tokenizados, sin contar stablecoins, rondan los treinta y ocho a cuarenta mil millones de dólares, según rwa.xyz. Solo los bonos del Tesoro tokenizados, unos dieciséis mil millones. Ojo: es valor en cadena, no facturación de nadie. Y crece por sectores: deuda pública, fondos monetarios, crédito privado, materias primas e inmuebles. Los inmuebles son la frontera, y por eso las ciudades que veremos después están compitiendo.

**[3:20 · PASO 1 — CONECTAR EL MCP]** *(terminal 4K; chip «PASO 1»)*
> Paso uno: conectar. Tienes tu clave de API en el panel de BeZhas. Abre tu terminal y escribe: claude mcp add, transporte http, nombre bezhas, la URL mcp punto bezhas punto com barra mcp, y tu clave en la cabecera x-api-key. *(zoom al comando)* Si usas Claude Desktop o Cursor, es lo mismo en el menú: nombre BeZhas, esa URL y la cabecera. Listo. Treinta y ocho herramientas disponibles, según tu plan. Sin clave puedes probar las de alta: preguntar qué hace la plataforma, o qué plan te conviene.

**[4:20 · PASO 2 — TOKENIZAR]** *(chat con la IA; zoom al JSON)*
> Paso dos: tokeniza. Le dices a tu IA: «Tokeniza este ático en Madrid, valorado en un millón doscientos mil dólares, en diez mil fracciones». Mira lo que hace. Llama a bezhas_tokenize_prepare. *(zoom)* Y devuelve las transacciones sin firmar, con el contrato RWAFactory en Polygon. Tu IA no firma: firma tu wallet. La tarifa, cien BEZ. El rendimiento lo declara el emisor, nadie lo garantiza. Después, con la venta primaria, otros compran fracciones pagando en BEZ, y las rentas se reparten a prorrata.

**[5:25 · PASO 3 — API MARKETPLACE]** *(rótulo «Entorno de demostración»)*
> Paso tres: el API Marketplace. Imagina una tienda de APIs. Un proveedor publica su servicio con su contrato OpenAPI y su precio. Tú, consumidor, llamas con tu misma clave a gateway, v1, marketplace, call, y el nombre del servicio. *(zoom al curl)* BeZhas valida, reenvía al proveedor, mide la llamada y te da un recibo. Y lo importante: el dinero no pasa por cuentas de BeZhas. Cobra el proveedor, en BEZ, con un contrato de reparto sin custodia. Lo estamos terminando: hoy lo enseñamos en entorno de demostración.

**[6:20 · BENEFICIOS]**
> ¿Qué ganas? Con activos: un inmueble o una planta industrial deja de ser un bloque indivisible; se vende por fracciones, con documentación anclada y un registro auditable. Con nóminas: hoy puedes pagar nóminas por rieles on-chain, con política, simulación y doble aprobación, en euros o en cripto, y liquidar en minutos. Y a futuro, la hoja de ruta incluye nómina como flujo programable. Menos intermediarios, menos fricción, cada operación con rastro.

**[7:10 · EJEMPLOS MUNDIALES]** *(tres tarjetas con metraje)*
> Y esto no es teoría. California: Franklin Templeton, en San Mateo, lleva desde dos mil veintiuno con un fondo monetario registrado ante la SEC cuyo registro vive en cadena pública. Hoy sus fondos tokenizados rondan los dos mil seiscientos millones. Dubái: el Departamento de Tierras lanzó en dos mil veinticinco el primer inmueble tokenizado; el primer proyecto se agotó en un día, con doscientos veinticuatro inversores, y desde febrero hay mercado secundario. Singapur: su banco central, con el Proyecto Guardian, prueba colateral y fondos tokenizados con decenas de entidades. Tres regiones, una dirección.

**[8:15 · CIERRE]** *(música sube)*
> Resumen: conecta el MCP en un minuto, tokeniza sin tocar contratos, cobra y paga con control. Tu IA propone, tu equipo aprueba, la blockchain registra. Empieza hoy en **bezhas.com**. Y si eres desarrollador, escribe «MCP» en el panel. Nos vemos dentro.

---

## 4. Full narration — ENGLISH (long video)

**[0:00 · HOOK]**
> What if your AI could tokenize a building, bill an API call and run payroll… without you touching a single smart contract? That's BeZhas. An enterprise blockchain on Polygon, with its own token, BEZ-Coin, and a connector, the MCP, that gives your AI the tools to work with it. I'm BeZhas's CTO, and in nine minutes I'll show you how to plug in, step by step.

**[0:50 · RESEARCH GOAL]**
> First, why we built this. Three goals. One: take a company from zero to on-chain without building infrastructure. Two: every operation gets human control and a trail. Three: any AI, the one you already use, becomes your control panel. We don't sell software. We offer an ecosystem of verified partners.

**[1:30 · AUTOMATION]**
> Six kinds of automation. Payments and collections: SEPA, card or BEZ, with hosted checkout. Logistics and customs: shipment tracking and clearance certificates. Tokenization: real assets in fractions. HR: payroll payments with approvals. Treasury: BEZ swaps and staking. And AI agents per department, with OPERANT. All under amount policies: above one limit, one person signs; above another, two.

**[2:25 · TOKENIZATION TODAY]**
> How big is this? Tokenized real-world assets, excluding stablecoins, sit around thirty-eight to forty billion dollars, according to rwa.xyz. Tokenized US Treasuries alone, about sixteen billion. Careful: that's value on-chain, not anyone's revenue. It spans government debt, money-market funds, private credit, commodities and real estate. Real estate is the frontier, which is why the cities we'll see next are racing.

**[3:20 · STEP 1 — CONNECT THE MCP]**
> Step one: connect. Grab your API key from the BeZhas dashboard. Open your terminal: claude mcp add, transport http, name bezhas, the URL mcp dot bezhas dot com slash mcp, and your key in the x-api-key header. If you use Claude Desktop or Cursor, it's the same in the menu: name BeZhas, that URL, that header. Done. Thirty-eight tools, depending on your plan. With no key you can still try the onboarding tools: ask what the platform does, or which plan fits you.

**[4:20 · STEP 2 — TOKENIZE]**
> Step two: tokenize. Tell your AI: "Tokenize this Madrid penthouse, valued at one point two million dollars, into ten thousand fractions." Watch. It calls bezhas_tokenize_prepare, and returns unsigned transactions for the RWAFactory contract on Polygon. Your AI doesn't sign — your wallet does. The fee: one hundred BEZ. The yield is declared by the issuer; nobody guarantees it. Then, through primary sale, others buy fractions paying in BEZ, and rent is distributed pro rata.

**[5:25 · STEP 3 — API MARKETPLACE]**
> Step three: the API Marketplace. Think of an API store. A provider publishes a service with its OpenAPI contract and a price. You, the consumer, call with your usual key: gateway, v1, marketplace, call, and the service name. BeZhas validates, forwards to the provider, meters the call and issues a receipt. And the key point: money never touches BeZhas accounts. The provider is paid in BEZ through a non-custodial settlement contract. We're finishing it: today we show it in a demonstration environment.

**[6:20 · BENEFITS]**
> What do you gain? With assets: a building or an industrial plant stops being an indivisible block; it's sold in fractions, with anchored documents and an auditable record. With payroll: today you can pay payroll over on-chain rails, with policy, simulation and dual approval, in euros or crypto, settled in minutes. Going forward, our roadmap makes payroll a programmable flow. Fewer intermediaries, less friction, every operation traceable.

**[7:10 · WORLD EXAMPLES]**
> And this isn't theory. California: Franklin Templeton, in San Mateo, has run an SEC-registered money-market fund recorded on a public blockchain since twenty twenty-one; its tokenized funds are about two point six billion today. Dubai: the Land Department launched its first tokenized property in twenty twenty-five; the first project sold out in a day, with two hundred twenty-four investors, and a secondary market since February. Singapore: its central bank, through Project Guardian, tests tokenized collateral and funds with dozens of institutions. Three regions, one direction.

**[8:15 · CLOSE]**
> Recap: connect the MCP in a minute, tokenize without touching contracts, collect and pay under control. Your AI proposes, your team approves, the blockchain records. Start today at **bezhas.com**. Developers: look for "MCP" in the dashboard. See you inside.

---

## 5. Reel 9:16 — 1:45 (ES / EN)

Ritmo: un plano nuevo cada 2–3 s, subtítulos grandes palabra a palabra (safe zone: 250 px abajo, 150 px arriba), gancho en los primeros 2 s, **loop**: la última frase enlaza con la primera.

| T | Imagen | ES | EN |
|---|---|---|---|
| 0:00 | Texto gigante «¿Tu IA puede tokenizar?» + golpe | ¿Y si tu IA tokenizara un edificio… sin tocar un contrato? | What if your AI tokenized a building… without touching a contract? |
| 0:08 | Logo + puerto | BeZhas: blockchain empresarial en Polygon, y un MCP para tu IA. | BeZhas: enterprise blockchain on Polygon, plus an MCP for your AI. |
| 0:20 | Terminal, zoom al comando, chip «1» | Paso uno. Una línea: claude mcp add, la URL, tu clave. Conectado. | Step one. One line: claude mcp add, the URL, your key. Connected. |
| 0:38 | Chat + JSON, zoom, chip «2» | Paso dos. Dile: «tokeniza este ático». Devuelve las transacciones sin firmar. Firma tu wallet, no la IA. | Step two. Say: "tokenize this penthouse." It returns unsigned transactions. Your wallet signs, not the AI. |
| 0:58 | curl + recibo, chip «3», «Demo» | Paso tres. API Marketplace: llamas, se mide, hay recibo. Y el cobro, en BEZ, sin custodia. | Step three. API Marketplace: you call, it's metered, you get a receipt. Paid in BEZ, non-custodial. |
| 1:15 | 3 ciudades en 3 s cada una | Dubái, California, Singapur ya tokenizan. El mercado ronda 40.000 millones. | Dubai, California, Singapore already tokenize. The market is around forty billion. |
| 1:35 | bezhas.com + QR | Entra en bezhas.com y conecta tu IA. | Go to bezhas.com and connect your AI. |

Texto del *pin*: «El rendimiento es declarado por el emisor. Entorno de demostración en el marketplace. Fuente: rwa.xyz.»

---

## 6. Orden de trabajo y entregables

1. `scenes.mcp.json` / `scenes.mcp.en.json` (campos `id, type, say, camera`) a partir de §3-§4; `short.mcp.json` desde §5.
2. Grabar los 4 clips de pantalla en 4K (§1) con **claves de prueba** y la cadena de demo.
3. Descargar metraje (Pexels/Pixabay) → `assets/stock/` + `ATTRIBUTIONS.md`.
4. `pipeline/render.sh` por formato: `1920x1080` y `1080x1920`; velocidad de voz +8 %.
5. Revisión: cifras de §0 contra la fuente el día de publicar; ningún dato personal ni clave visible; subtítulos SRT ES/EN.
6. Publicar con títulos y capítulos como en `../video-como-funciona/PUBLICACION.md`.

**Antes de grabar, decisión tuya:** (a) si el marketplace se enseña como «demostración» o se espera al despliegue; (b) si «nóminas tokenizadas» se vende como hoja de ruta (así está redactado) o se omite.

---

## 7. Estado de la producción (2026-11-27)

**Fuente de verdad de los textos:** `scenes.mcp.json` (ES) y `scenes.mcp.en.json` (EN) para el vídeo largo, `reel.mcp.json` y `reel.mcp.en.json` para el reel. Las secciones 3-5 de arriba son el borrador; las escenas ya incluyen la fase beta de nóminas, la liquidez con BEZ-Coin y seis escenas más (explorar la cuenta, venta y rentas, alta de proveedor, flujo de pago de nómina, seguridad y planes).

| Pieza | Estado |
|---|---|
| `player.html` (16:9 y 9:16 en el mismo fichero) | Hecho. Cámara virtual con zoom y foco (`cam` por escena), tipografía cinética, terminal con escritura, chat con herramientas MCP, barras, tarjetas, escena partida «Hoy / Fase beta» |
| **Slider dinámico de tipografías** | Escena `kinetic` (el gancho): cada palabra entra desde un lado con otra tipografía (Bebas Neue, Playfair itálica, Space Mono, Inter 900, Syne en contorno), con puntos de progreso y el nombre de la fuente. Se edita en `items` del JSON (`font`, `from`: left/right/up/down/zoom, `size`, `color`, `stroke`) |
| Música | `pipeline/music.py`: electrónica original a 124 bpm (numpy, sin licencias); la voz la baja con sidechain |
| Duración | YouTube ES 8:09 · YouTube EN 8:16 · Reel ES y EN 1:23 |
| Fotogramas de revisión | Renderizados en la RTX (largo ES y reel ES) y revisados |
| Vídeo final (mp4) | Renderizados los cuatro (RTX, NVENC) |

**Rótulos obligatorios en pantalla:** «Fase beta» en la escena de nóminas, «En desarrollo» en el API Marketplace y «Entorno de demostración» donde se enseñe tokenización, venta y rentas o el curl del marketplace.

**Salidas** (junto a este guion, con copia `-ligero` para móvil): `BeZhas-MCP-youtube-es.mp4`, `BeZhas-MCP-youtube-en.mp4`, `BeZhas-MCP-reel-es.mp4` y `BeZhas-MCP-reel-en.mp4`.

**Para volver a renderizar** (RTX con NVENC; necesita unos 3 GB de VRAM libres, así que hay que descargar el modelo de Ollama antes con `OLLAMA_HOST=127.0.0.1:11435 ollama stop <modelo>`; la voz usa edge-tts y necesita red, a veces da *timeout* y basta repetir):

```bash
JOBS=3 marketing/video-mcp-marketplace/pipeline/render-all.sh /tmp/bezhas-mcp-video
```

**Imágenes de ciudad (opcional, de Pexels/Pixabay):** `assets/stock/california.jpg`, `dubai.jpg` y `singapore.jpg`. Sin ellas las tarjetas usan un degradado. Anotar autor y licencia en `assets/stock/ATTRIBUTIONS.md`. El vídeo de stock (clips) se compone después con ffmpeg: el motor dibuja imágenes, no vídeo.

---

## 8. Versión con fondos de vídeo y música suave (2026-11-28)

Salidas: `BeZhas-MCP-youtube-es-fondos.mp4`, `BeZhas-MCP-youtube-en-fondos.mp4`, `BeZhas-MCP-reel-es-fondos.mp4` y `BeZhas-MCP-reel-en-fondos.mp4` (con copia `-ligero`). Las versiones sin fondo siguen intactas.

- **Fondos:** los 12 clips de Yoel están en `../brand/fondos/` (README con qué enseña cada uno) y `fondos.json` dice qué clip va en cada escena (hook → red mundial; conectar/seguridad → cubos de bloques, oscuros para que se lea el terminal; tokenizar → torre en construcción de Dubái; venta → Miami; nóminas → estetoscopio sobre dólares con la lluvia de dólares recortada por croma; California/Dubái/Singapur en el orden de la locución; cierre → Marina Bay). Los clips cortos se alargan en ida y vuelta, entran y salen en fundido, y los claros se oscurecen más (`DIM` en `pipeline/compose_bg.py`).
- **Música:** `pipeline/music_soft.py`, ambient a 66 bpm (pads, campanas suaves, sub bajo y reverberación; sin percusión). La anterior, `music.py`, se conserva.
- **Logo de BEZ-Coin:** guardado en `../brand/bez-coin/` (ver su README). Sale como insignia flotante en las escenas donde se habla de BEZ. Limitación: la moneda de origen es una imagen de IA de ~110 px que dice «BeCoin»; sirve pequeña. Pendiente un logotipo oficial en SVG/PNG grande.
- **Render:** `JOBS=3 pipeline/render-all-bg.sh <dir>` (la interfaz se dibuja con transparencia y se compone sobre el fondo con ffmpeg/NVENC). Para cambiar sólo fondos u oscurecimiento sin repetir la voz ni la interfaz: `pipeline/recompose.sh`.
- **Adobe MCP:** no se usó. La composición necesita el fondo por escena sincronizado con la locución y la interfaz con transparencia, y hacerlo en local con ffmpeg es exacto y no sube los clips a ningún servicio.
