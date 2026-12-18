# Plan de Investigación y Desarrollo 2027-2029
## BeZhas: confianza poscuántica para la economía real

**Documento estratégico.** Dirección de Estrategia, Comunicación y Marketing.
**Fecha:** 2026-12-05 · **Horizonte:** enero 2027 – diciembre 2029.
**Complementa a:** `reports/PRODUCTOS_EN_DESARROLLO_2026-12-05.md` (inventario de productos).

> **Cómo leer este documento.** Las cifras del panorama externo llevan su fuente al final.
> Lo que se dice de BeZhas sale del código y de la documentación del repositorio a esta fecha.
> Los plazos, equipos y KPIs del plan son **propuestas** para aprobar, no compromisos.
> Nada aquí es asesoramiento legal ni financiero: las líneas que tocan valores, derivados,
> nóminas o salud llevan su condición regulatoria al lado.

---

## Índice

1. Resumen ejecutivo
2. El panorama: qué cambia con la computación cuántica
3. Punto de partida de BeZhas (honesto)
4. La tesis: una capa de confianza poscuántica
5. Arquitectura de la capa criptográfica (Q-Trust)
6. Los canales: API, Marketplace, MCP, SDK, OPERANT y Gas Tank
7. Sectores: qué aporta BeZhas en cada uno
8. Liquidez y valor añadido: contratos, facturas, nóminas y futuros
9. Programa de investigación: 10 líneas
10. Hoja de ruta a 3 años
11. Servicio premium poscuántico: oferta y precio
12. Estrategia de comunicación y marketing
13. Alianzas, financiación pública y modelo de fundación
14. Gobernanza, riesgos y condiciones previas
15. KPIs consolidados
16. Presupuesto estimado y plan de financiación
17. Retorno para quienes financien y colaboren: dividendos, regalías y gas
18. Fuentes

---

## 1. Resumen ejecutivo

**El problema.** Toda la infraestructura blockchain que usa hoy la economía (Bitcoin, Ethereum,
Polygon y por tanto BEZ-Coin) firma con criptografía de curva elíptica (ECDSA sobre secp256k1).
Un ordenador cuántico suficientemente grande la rompe con el algoritmo de Shor. En 2026 las
estimaciones de lo que hace falta han caído de forma brusca: un trabajo de Google de marzo de
2026 calcula que bastarían menos de 500.000 qubits físicos para obtener una clave privada
secp256k1 en minutos, y un diseño de átomos neutros habla de unos 26.000 qubits. El hardware
real sigue lejos (los mejores equipos tienen del orden de mil qubits físicos y como mucho un
centenar lógicos), pero la distancia ya se mide en años, no en décadas.

**Por qué importa ya.** Hay dos amenazas que no esperan al ordenador cuántico:

- *Recolectar ahora, descifrar después.* Lo que se cifra hoy con RSA o ECDH (contratos,
  historiales clínicos, nóminas, datos de energía) puede guardarse y leerse dentro de diez años.
- *Firmas permanentes.* En una blockchain la clave pública de quien ha firmado queda expuesta
  para siempre. El día que exista el ordenador, cualquier cuenta que ya haya enviado una
  transacción es vulnerable, y un documento «firmado y anclado» deja de probar quién lo firmó.

Los reguladores ya han puesto fechas: la UE pide empezar la transición antes de que acabe 2026,
infraestructuras críticas migradas como tarde en 2030 y el resto en 2035. Ethereum se ha marcado
diciembre de 2029 para su protección poscuántica completa.

**La oportunidad para BeZhas.** BeZhas no compite en ser «otra blockchain». Su producto es la
*confianza operativa* entre empresas: anclar documentos, tokenizar activos, cobrar, coordinar
agentes de IA. Si esa confianza caduca con la llegada de la computación cuántica, el producto
caduca. Si BeZhas la hace **poscuántica, demostrable y auditable antes que el mercado**, ese es
su servicio premium para la década.

**La propuesta.** Construir en tres años **Q-Trust**, una capa criptográfica que:

1. es **híbrida** (clásica + poscuántica: hay que romper las dos);
2. es **ágil** (cambiar de algoritmo es un cambio de configuración, no una reescritura);
3. es **verificable por terceros** (inventario criptográfico público, auditorías, pruebas abiertas);
4. se **vende como servicio**: notaría, bóveda, identidad, anclaje y firma de agentes poscuánticos
   para logística, energía, RWA, salud, ciudades y finanzas.

**Lo que cuesta y cómo se financia.** Estimación propia: **≈5,6 M€ entre diciembre de 2026 y
diciembre de 2029** (año 0 y tres años de plan), con un escenario reducido de ≈3,7 M€ y uno
ampliado de ≈8,2 M€; ≈11 M€ si se extiende a cinco años (§16). Se propone cubrirlo con una mezcla
de subvenciones europeas y nacionales, préstamos públicos, capital privado, patrocinio de socios
industriales e ingresos propios. Quien financie o colabore recibe, según su vía de entrada,
**dividendos** (socios de la sociedad comercial), **regalías** (licencias, Marketplace, acuerdos
de reparto de ingresos) o **créditos de gas** del Gas Tank (§17).

**Mensaje honesto, que es también el diferencial.** Ninguna criptografía es «irrompible». Lo que
se puede ofrecer es: estándares aprobados (NIST FIPS 203, 204 y 205), dos capas independientes,
claves en hardware, capacidad de migrar en días y pruebas de que todo eso es cierto. Prometer más
destruye credibilidad; prometer esto con evidencia es lo que nadie en el segmento B2B está
haciendo todavía.

---

## 2. El panorama: qué cambia con la computación cuántica

### 2.1 Qué rompe y qué no

| Primitiva | Uso típico en BeZhas | Ataque cuántico | Situación |
|---|---|---|---|
| ECDSA secp256k1 | Cuentas y transacciones en Polygon, Safe, Hot Wallet, KMS | Shor: rota | **Crítica.** Hay que migrar |
| ECDH / RSA (TLS clásico) | HTTPS, conexiones a Postgres, Redis, proveedores | Shor: rota | Ya hay sustituto híbrido (X25519MLKEM768) |
| EdDSA, firmas EIP-712 | Aprobaciones del `tx-signer`, webhooks | Shor: rota | Migrar a firma poscuántica |
| Pairings (BN254, BLS) | zk-SNARKs, firmas agregadas | Shor: rota | Usar pruebas basadas en hash (STARK) |
| AES-256, ChaCha20 | Cifrado en reposo, bóveda | Grover: 256 → ~128 bits efectivos | **Seguro** con claves de 256 bits |
| SHA-256, SHA-3, Keccak | Árboles de Merkle, anclajes, hashes de documentos | Grover/BHT: margen suficiente | **Seguro.** Los anclajes por hash sobreviven |
| HMAC-SHA256 (JWT HS256) | Sesiones de la API | Grover | Seguro con secreto de 256 bits |

Consecuencia práctica: **los anclajes por hash que ya hace BeZhas sobreviven**; lo que no sobrevive
es la *firma* que dice quién ancló, ni las cuentas que mueven BEZ y activos.

### 2.2 Estándares disponibles (diciembre 2026)

| Estándar | Algoritmo | Para qué | Estado |
|---|---|---|---|
| FIPS 203 | ML-KEM (Kyber) | Intercambio de claves / cifrado | Final (agosto 2024) |
| FIPS 204 | ML-DSA (Dilithium) | Firma general | Final (agosto 2024) |
| FIPS 205 | SLH-DSA (SPHINCS+) | Firma basada solo en hash, conservadora | Final (agosto 2024) |
| FIPS 206 | FN-DSA (Falcon) | Firma compacta | Borrador; final esperado finales 2026 – inicio 2027 |
| — | HQC | KEM de respaldo con otra base matemática | Seleccionado por NIST en 2025, en estandarización |
| SP 800-208 | XMSS / LMS | Firma con estado basada en hash (firmware, anclajes) | Final |

### 2.3 Calendario regulatorio

- **UE (hoja de ruta coordinada, junio 2025):** empezar la transición y tener hojas de ruta
  nacionales antes de finales de 2026; infraestructuras críticas y casos de alto riesgo como tarde
  a finales de 2030; riesgo medio y todo lo posible del bajo en 2035.
- **EE. UU. (NIST IR 8547 y CNSA 2.0):** RSA y curva elíptica obsoletos hacia 2030 y prohibidos
  hacia 2035; los sistemas de seguridad nacional, en exclusiva poscuántica hacia 2030-2033.
- **Marco que ya aplica a BeZhas y que convive con lo anterior:** MiCA (criptoactivos), DORA
  (resiliencia digital de entidades financieras y sus proveedores TIC: exige gestionar el riesgo
  criptográfico), NIS2, DAC8 (desde enero 2026), eIDAS 2 y la cartera europea de identidad digital,
  el Espacio Europeo de Datos de Salud y la Data Act.

**Lectura estratégica:** todo cliente regulado de BeZhas (banca, energía, puertos, salud) va a
tener que demostrar entre 2027 y 2030 que su proveedor tecnológico tiene un plan poscuántico.
Llegar con el plan hecho y auditado es una ventaja de venta directa.

### 2.4 El sector blockchain

- **Ethereum** creó un equipo de seguridad poscuántica en enero de 2026 y apunta a protección
  completa en diciembre de 2029. La vía para las cuentas es la *abstracción de cuentas*
  (EIP-8141): cada cuenta inteligente decide con qué algoritmo valida sus firmas.
- **Optimism** describe la misma idea para su ecosistema: las cuentas delegan la firma en
  contratos que verifican firmas poscuánticas.
- Las firmas poscuánticas son **mucho más grandes** (ML-DSA-65: unos 3,3 KB frente a 65 bytes de
  ECDSA) y verificarlas en la EVM es caro hoy. Es un problema de ingeniería abierto y, por tanto,
  un campo de I+D donde una fundación pequeña puede aportar.
- Polygon, la red donde vive BEZ-Coin, heredará lo que haga Ethereum en la EVM, pero su calendario
  propio no está publicado en las fuentes revisadas: hay que seguirlo (línea I+D 4).

### 2.5 El mercado que BeZhas quiere servir

Los activos del mundo real tokenizados y distribuidos en cadenas públicas rondaban 34.000-38.000
millones de dólares en julio-agosto de 2026 (rwa.xyz), con la deuda pública estadounidense
tokenizada como mayor segmento (≈43 %) y el crédito privado mucho mayor si se mide por préstamos
activos que por tokens. Son activos de vida larga (inmuebles, deuda a 10-30 años, contratos de
energía de 15 años): **su registro tiene que seguir siendo válido después de que exista el
ordenador cuántico.** Esa es la conexión directa entre tokenización y criptografía poscuántica.

---

## 3. Punto de partida de BeZhas (honesto)

| Pieza | Qué hay hoy | Valor para el plan |
|---|---|---|
| Firma ML-DSA-65 en la API (`api/lib/apiPQC.js`) | Firma poscuántica del JWT, fuera de banda, con `@noble/post-quantum`. **Opcional**: ninguna autorización depende de ella y sin semilla persistente la clave es efímera | Base técnica real; hoy no es una protección y no debe anunciarse como tal |
| `tx-signer` | Firmante aislado: verifica intención, política y aprobaciones EIP-712 antes de firmar | Lugar natural para la firma híbrida y la política criptográfica |
| Anclajes por hash (ERP, CargoLink, PureScan, OPERANT, `TelemetryAnchor`) | Hojas de Merkle, sal por cliente | Resistentes por diseño; falta firma poscuántica del lote |
| Clave KMS del paymaster | secp256k1 en HSM | Hay que sumar claves poscuánticas en HSM |
| Gas Tank / paymaster ERC-4337 | Escrito, sin desplegar | Puerta de entrada a cuentas inteligentes con firma poscuántica |
| RWAFactory, venta primaria y rentas | Factory en Polygon; venta y rentas escritas sin desplegar | Producto estrella para el registro poscuántico de títulos |
| MCP, API Gateway, SDK, OPERANT | En producción (cuando GCP está activo) | Canales de distribución del servicio premium |
| Bóveda de claves y `VAULT_KEY` | Cifrado simétrico | Añadir envoltura con ML-KEM |

**Condiciones previas.** El documento de fase 5 (`docs/arquitectura-blockchain/FASE5_PRODUCCION.md`)
declara la plataforma «no apta para mainnet» hasta cerrar sus puertas (multisig con umbral ≥ 2,
auditoría externa, dictamen legal MiCA, rotación de claves, plataforma en línea). **Ningún mensaje
de «seguridad poscuántica» puede salir antes de cerrarlas**: vender seguridad del futuro con
huecos de seguridad del presente es el mayor riesgo reputacional de este plan.

---

## 4. La tesis: una capa de confianza poscuántica

### 4.1 Posicionamiento

> **«BeZhas hace que una prueba firmada hoy siga siendo prueba en 2040.»**

No es una promesa de «criptografía irrompible». Es una promesa de **durabilidad de la evidencia**:
que un conocimiento de embarque, una garantía de origen, un consentimiento médico o el título de
una fracción inmobiliaria sigan siendo verificables y atribuibles a quien los firmó cuando la
criptografía de curva elíptica ya no sirva.

### 4.2 Cinco principios de diseño

1. **Híbrido por defecto.** Cada firma y cada intercambio de claves combinan un algoritmo clásico
   y uno poscuántico. Si uno cae (por un ataque cuántico o por un fallo matemático nuevo en un
   algoritmo joven), el otro sostiene. ML-KEM y ML-DSA tienen menos de diez años de criptoanálisis
   público; el híbrido cubre ese riesgo.
2. **Diversidad matemática.** No depender solo de retículos: SLH-DSA y XMSS/LMS (solo hash) para
   lo de vida más larga, HQC (códigos) como respaldo de ML-KEM.
3. **Agilidad criptográfica.** Cada firma lleva su identificador de algoritmo y versión; las
   políticas viven en configuración; existe un procedimiento probado para rotar todo en días.
4. **Evidencia pública.** Inventario criptográfico (CBOM) publicado, pruebas reproducibles,
   auditorías externas y un programa de recompensas por fallos.
5. **Coste razonable.** Lo pesado fuera de cadena; en cadena solo raíces, compromisos y pruebas
   compactas.

### 4.3 Qué no es

- No es QKD (distribución cuántica de claves): requiere fibra dedicada, no escala a clientes B2B
  dispersos, y las agencias europeas y estadounidenses recomiendan la criptografía poscuántica
  como vía principal. Se vigila, no se construye.
- No es una blockchain nueva «resistente a la cuántica» para sustituir a Polygon. La L2 2708 no
  está en producción (ADR-004); el plan funciona sobre Polygon y es trasladable.
- No es un producto de inversión ni una razón para comprar BEZ.

---

## 5. Arquitectura de la capa criptográfica (Q-Trust)

Siete capas, de la red a la cadena. Cada una se puede construir, probar y vender por separado.

```
 ┌──────────────────────────────────────────────────────────────────────┐
 │ Q7  Gobierno criptográfico: CBOM, política, rotación, monitor cuántico │
 ├──────────────────────────────────────────────────────────────────────┤
 │ Q6  Cuentas en cadena: smart accounts con verificación híbrida / ZK   │
 │ Q5  Anclaje: raíces Merkle + firma SLH-DSA/XMSS del lote + doble red  │
 │ Q4  Identidad: credenciales verificables híbridas, agentes firmados   │
 │ Q3  Datos en reposo: AES-256-GCM + envoltura ML-KEM en HSM            │
 │ Q2  API y mensajes: peticiones, webhooks y JWT con firma híbrida      │
 │ Q1  Transporte: TLS 1.3 con X25519MLKEM768 extremo a extremo          │
 └──────────────────────────────────────────────────────────────────────┘
```

### Q1 · Transporte
TLS 1.3 con intercambio híbrido X25519MLKEM768 (ya soportado por navegadores principales y
balanceadores de nube) en el balanceador, entre servicios internos y hacia Postgres y Redis.
*Entregable:* informe de cobertura por conexión. *Dificultad:* baja. *Plazo:* año 1.

### Q2 · API, mensajes y webhooks
- Firma híbrida (Ed25519 + ML-DSA-65) de peticiones de clientes B2B y de webhooks salientes,
  con marca de tiempo (ya existe la marca de tiempo de la fase 3).
- La firma ML-DSA actual del JWT pasa de opcional a **obligatoria en el plan premium**, con
  semilla persistente en HSM y verificación del lado servidor y del SDK.
- Cabecera de algoritmo y versión para permitir la rotación.

### Q3 · Datos en reposo y bóveda
- Cifrado por envoltura: datos con AES-256-GCM; claves de datos envueltas con ML-KEM-768 + X25519.
- Claves maestras en HSM con soporte poscuántico (los principales proveedores de nube y de HSM
  publican soporte de ML-KEM/ML-DSA; hay que verificar el del proveedor elegido).
- Prioridad absoluta a los datos con vida larga y riesgo de «recolectar ahora»: salud, nóminas,
  contratos, datos de clientes del ERP.

### Q4 · Identidad y agentes
- Credenciales verificables W3C con prueba híbrida, alineadas con eIDAS 2 / cartera europea.
- **Identidad de agentes de IA:** cada agente (OPERANT, clientes vía MCP) firma sus intenciones con
  una clave poscuántica delegada, con alcance y caducidad. El `tx-signer` exige esa firma.
  Esto convierte el MCP de BeZhas en un canal donde un agente **no puede hacerse pasar por otro**
  ni hoy ni con un ordenador cuántico.

### Q5 · Anclaje poscuántico («Q-Notary»)
- Los documentos ya se anclan por hash (seguro). Se añade la **firma del lote** con SLH-DSA o
  XMSS (solo hash: la opción más conservadora para evidencia a 30 años) y la de ML-DSA.
- La firma completa vive fuera de cadena (almacenamiento replicado y con sello de tiempo); en
  cadena va la raíz y un compromiso de la firma.
- **Doble anclaje** opcional (Polygon + una segunda red pública) para no depender de una sola cadena.
- Re-anclaje periódico: cuando un algoritmo se debilite, se re-firma el histórico con el siguiente
  sin perder la cadena de evidencia («renovación de pruebas», como en el archivado de firma
  electrónica a largo plazo).

### Q6 · Cuentas y transacciones en cadena
Es la capa más difícil, porque depende de la EVM.
- **Fase puente (2027):** cuentas inteligentes ERC-4337 de BeZhas (ya hay paymaster escrito) con
  validación **híbrida mediante cofirmante**: la transacción requiere la firma ECDSA del usuario y
  una aprobación del `tx-signer` verificada con firma poscuántica fuera de cadena. No es
  poscuántica pura, pero un atacante necesita romper las dos.
- **Fase nativa (2028-2029):** verificación en cadena de firmas poscuánticas (verificadores de
  Falcon/ML-DSA en EVM o prueba STARK de que la firma es válida), siguiendo EIP-8141 y las
  precompilaciones que adopte Ethereum.
- **Migración de cuentas:** procedimiento para que cada cliente traslade activos y RWA a una cuenta
  con validación poscuántica antes de que su clave pública ECDSA sea un riesgo.
- **Privacidad:** pruebas de conocimiento cero basadas en hash (STARK) en vez de pairings.

### Q7 · Gobierno criptográfico
- **CBOM** (Cryptographic Bill of Materials): inventario automático de todo algoritmo, clave,
  biblioteca y certificado de la plataforma y de cada SubApp, publicado por versión.
- **Política** central (qué algoritmos, qué tamaños, qué fechas de retirada), aplicada por el
  `tx-signer`, el Gateway y el SDK.
- **Simulacro de rotación** anual: cambiar un algoritmo en toda la plataforma en menos de 7 días.
- **Monitor de exposición cuántica:** extiende el vigía de cadena actual para listar qué cuentas
  de BeZhas y de sus clientes tienen la clave pública expuesta y cuánto valor custodian.
- **Observatorio cuántico:** seguimiento trimestral del hardware y de las estimaciones de recursos,
  con un umbral publicado que dispara la migración acelerada.

---

## 6. Los canales: API, Marketplace, MCP, SDK, OPERANT y Gas Tank

| Canal | Qué es hoy | Qué aporta en este plan |
|---|---|---|
| **API Gateway** | Acceso por api-key con scopes, planes y cuotas | Endpoints `q-trust/*`: firmar, anclar, verificar, cifrar, emitir credenciales. Firma híbrida de cada petición en el plan premium |
| **API Marketplace** | Diseño de mercado de APIs de terceros con cobro sin custodia (`MarketplaceSettlement`) | Sello «Q-Ready» para las APIs publicadas que cumplan la política; cobro con liquidación en la misma transacción |
| **MCP** | Herramientas para agentes de IA (catálogo propio, auditoría de llamadas de la fase 3) | El canal más diferencial: agentes que firman intenciones con claves poscuánticas delegadas. Herramientas `qtrust_sign`, `qtrust_anchor`, `qtrust_verify` |
| **SDK (`@bezhas/sdk`)** | SDK Web3 para clientes | Verificación local de firmas y anclajes (el cliente no tiene que fiarse de BeZhas) |
| **OPERANT** | Agentes de gestión por departamento | Cada acción autónoma queda firmada y anclada con Q5; la auditoría sobrevive al cambio de era |
| **Gas Tank** | Patrocinio de gas ERC-4337 | Las cuentas poscuánticas son más caras: el Gas Tank absorbe ese sobrecoste para el cliente |
| **RWAFactory** | Tokenización de activos en Polygon | Registro de títulos con evidencia poscuántica y cuentas migrables |

**Idea central para ventas:** el cliente no compra «criptografía». Compra *ancla este documento*,
*tokeniza este activo*, *deja que mi agente pague esta factura*. La criptografía poscuántica va
dentro y se demuestra con un certificado verificable.

---

## 7. Sectores: qué aporta BeZhas en cada uno

Para cada sector: problema, qué ofrece BeZhas, por qué lo poscuántico importa ahí, línea de I+D y
KPI del piloto.

### 7.1 Logística, puertos y aduanas (BZ CargoLink, ERP, anclaje)
- **Problema.** Decenas de actores (naviera, transitario, aduana, terminal, banco, aseguradora)
  con documentos en papel o PDF que se reenvían; fraude documental y retrasos de días.
- **BeZhas.** Conocimiento de embarque y documentos aduaneros anclados con hash; eventos de
  contenedor (IoT) en `TelemetryAnchor`; agentes MCP que concilian llegadas, facturas y despacho.
  Tokenización de la carga como garantía para financiar el tránsito (ver §8).
- **Por qué poscuántico.** Un conocimiento de embarque es un título de propiedad de la mercancía y
  los litigios marítimos se resuelven años después. La firma tiene que seguir valiendo.
- **Ventaja local.** Algeciras es uno de los mayores puertos de contenedores del Mediterráneo y la
  sede de BeZhas: piloto de proximidad.
- **I+D.** Interoperabilidad con los estándares de documento electrónico de transporte marítimo y
  con la ventanilla única aduanera; firma de lotes de telemetría a bajo coste.
- **KPI piloto.** Documentos anclados/mes, horas ahorradas por despacho, disputas resueltas con la prueba.

### 7.2 Energía (BEZ Energy, VPP, edge-gateway)
- **Problema.** Generación distribuida, comunidades energéticas, baterías y grupos electrógenos que
  necesitan medirse, agregarse y liquidarse con confianza; garantías de origen y PPA a 10-15 años.
- **BeZhas.** Planta virtual (VPP) con lectura Modbus/SunSpec en el borde, telemetría anclada,
  liquidación entre miembros de una comunidad y trazabilidad de garantías de origen.
- **Por qué poscuántico.** La red eléctrica es infraestructura crítica (plazo UE: 2030). Un
  dispositivo de campo instalado en 2027 seguirá en servicio en 2040: si su firma es ECDSA, alguien
  podrá falsificar lecturas o comandos. Firmware y telemetría con firma basada en hash (LMS/XMSS).
- **I+D.** Firma poscuántica en microcontroladores con recursos limitados; agregación de firmas
  de miles de contadores.
- **KPI piloto.** Equipos reales conectados (hoy cero), kWh liquidados, latencia de anclaje.

### 7.3 Tokenización de activos y propiedades (RWAFactory, BZ Capital)
- **Problema.** Inmuebles, maquinaria, flotas o carteras de crédito ilíquidos; inversores que no
  pueden entrar por tíquets pequeños; registros que dependen de intermediarios.
- **BeZhas.** RWAFactory en Polygon, venta primaria sin custodia (`RWAPrimarySale`), reparto de
  rentas por Merkle (`RWARentDistributor`), pantallas en BZ Capital y en el Hub.
- **Por qué poscuántico.** Un título de propiedad tokenizado puede durar 30 años; la cuenta que lo
  custodia no puede quedarse en ECDSA. Q6 (cuentas migrables) y Q5 (registro con firma hash) son
  aquí requisitos de producto, no extras.
- **Regulación.** Si la fracción es un instrumento financiero aplica MiFID II y, para negociación y
  liquidación en DLT, el Régimen Piloto DLT de la UE; si no, MiCA. La venta a público necesita el
  dictamen correspondiente (abierto según la fase 4).
- **I+D.** Estándar de «expediente del activo» con evidencia poscuántica (tasaciones, seguros,
  inspecciones) y su verificación por notarios y registradores.

### 7.4 Finanzas empresariales: contratos, facturas, nóminas y futuros
Desarrollado en §8.

### 7.5 Biotecnología y salud (BZ Genesis)
- **Problema.** Cadena de frío de medicamentos y muestras, consentimientos, ensayos clínicos y datos
  de pacientes que no pueden salir de su custodia pero sí deberían servir a la investigación.
- **BeZhas.** El plan de Genesis (G0-G5): cadena de frío y notarización (G1), credenciales y leasing
  de equipos (G2), consentimiento no transferible y bóveda FHIR (G3), computación sobre datos sin
  extraerlos (G4).
- **Por qué poscuántico.** Los datos genómicos y clínicos son el ejemplo más claro de «recolectar
  ahora, descifrar después»: un genoma no se puede cambiar como una contraseña. Q3 (envoltura
  ML-KEM) es requisito desde el primer día.
- **Regulación.** RGPD (datos de categoría especial), Espacio Europeo de Datos de Salud, Directiva de
  medicamentos falsificados (en España, complementar SEVeM, no sustituirlo). Evaluación de impacto
  y delegado de protección de datos antes de tocar datos de pacientes.
- **I+D.** Computación confidencial + cifrado poscuántico; consentimiento revocable con prueba.

### 7.6 Ciudades inteligentes
- **Problema.** Sensores, movilidad, aparcamiento, residuos, licencias y subvenciones gestionados por
  silos; poca trazabilidad de decisiones automatizadas; datos de ciudadanos sensibles.
- **BeZhas.** Gemelo digital con datos anclados; credenciales verificables para licencias y permisos
  (compatibles con la cartera europea de identidad); trazabilidad de fondos públicos y
  subvenciones; agentes MCP para trámites con registro auditable.
- **Por qué poscuántico.** Infraestructura pública con vida de décadas y exigencia de NIS2; un
  semáforo o una válvula de agua con firma de firmware débil es un riesgo físico.
- **I+D.** Arquitectura de referencia «ciudad Q-Ready» para un ayuntamiento mediano del Campo de
  Gibraltar o de la provincia de Cádiz.

### 7.7 Industria, IoT y calidad (PureScan, Vision, Edge)
- **BeZhas.** Inspección y trazabilidad de calidad (PureScan), visión artificial (Vision Scan),
  nodos de borde. Pasaporte digital de producto (exigido por la UE para varias categorías).
- **Por qué poscuántico.** Firmware de máquinas y certificados de calidad con vida larga.
- **Estado.** Vision y Edge son prototipos: entran en el plan en el año 2, con datos reales.

### 7.8 Agroalimentación
- Trazabilidad de origen, cadena de frío y certificaciones (ecológica, denominaciones de origen)
  sobre PureScan y el anclaje. Mismos componentes que logística y salud.

### 7.9 Legal, compliance y notarías
- Notarización de documentos con sello de tiempo y firma híbrida; preservación de evidencia a largo
  plazo con renovación de pruebas (Q5). Encaja con la firma electrónica cualificada de eIDAS sin
  sustituirla: BeZhas aporta la capa de evidencia, el prestador cualificado la firma legal.

### 7.10 Trading e inteligencia de mercado (SaaS)
- Bots y análisis existentes: firma y anclaje de cada señal y orden propuesta para auditoría de
  decisiones algorítmicas. Nada de ejecución por cuenta de terceros sin licencia.

---

## 8. Liquidez y valor añadido: contratos, facturas, nóminas y futuros

Principio rector, heredado de las decisiones ya tomadas en el repositorio: **el dinero de terceros
no pasa por cuentas de BeZhas.** BeZhas aporta la *infraestructura de confianza* (registro,
evidencia, conciliación, cobro sin custodia); el riesgo financiero y la licencia los pone un socio
regulado. Así se crea liquidez sin convertir a BeZhas en entidad de pago, banco o empresa de
servicios de inversión.

### 8.1 Contratos y facturas → liquidez inmediata
- **Mecanismo.** Un contrato o una factura emitida (ya obligatoria en formato electrónico en España)
  se ancla; la entrega o el hito se demuestra con eventos anclados (CargoLink, PureScan, Energy).
  Con esa evidencia, la factura pasa a ser un activo verificable que un financiador puede adelantar
  (factoring, confirming) o agrupar en una cartera tokenizada de crédito privado.
- **Valor añadido.** El financiador reduce su coste de verificación y fraude (facturas duplicadas,
  entregas no hechas); la pyme cobra en días en vez de 60-90.
- **Rol de BeZhas.** Registro, prueba de entrega, reparto automático de cobros (contratos de pago
  sin custodia), cumplimiento de la normativa de morosidad.
- **Socio necesario.** Entidad financiera o plataforma de financiación autorizada.

### 8.2 Nóminas → evidencia, previsión y anticipo responsable
- **Qué SÍ hacer.**
  - *Nómina verificable:* hash de cada nómina y de su pago anclado con firma poscuántica (protege al
    trabajador y a la empresa ante inspecciones y litigios; datos personales nunca en cadena).
  - *Previsión de tesorería:* los agentes de OPERANT anticipan picos (pagas extra, finiquitos) y
    proponen financiación a la empresa con sus facturas pendientes (8.1).
  - *Anticipo de salario devengado* a través de un socio autorizado, con el devengo demostrado por
    los registros de jornada anclados.
- **Qué NO hacer.** Pagar salarios en BEZ ni en criptoactivos: la normativa laboral española exige
  pago en dinero y limita el salario en especie; además BEZ no tiene mercado secundario (riesgo F4-3).
- **Por qué poscuántico.** Datos de nómina: personales, sensibles y de conservación obligatoria
  durante años (Q3).

### 8.3 Futuros, coberturas y derivados → infraestructura, no emisión
- **Contexto.** Los futuros y opciones son instrumentos financieros (MiFID II, EMIR): emitirlos,
  negociarlos o liquidarlos requiere licencia. BeZhas no debe hacerlo.
- **Qué puede aportar BeZhas a entidades autorizadas:**
  - *Subyacentes verificables:* precios de energía (OMIE), telemetría de producción, índices de
    fletes o de calidad, publicados con firma poscuántica y anclados (oráculo auditable).
  - *Gestión de colateral tokenizado:* registro y movimiento de garantías (RWA, facturas) con
    evidencia, para el margen de contratos de cobertura.
  - *Cobertura para clientes de BEZ Energy:* un PPA o un contrato de cobertura de precio firmado con
    un comercializador, con liquidación automatizada a partir de lecturas ancladas.
- **I+D.** Oráculos con firma híbrida y prueba de procedencia; liquidación en entorno del Régimen
  Piloto DLT con un socio del mercado.

### 8.4 Dónde entra BEZ-Coin
BEZ es la unidad de uso de la plataforma (gas patrocinado, servicios, gobernanza), no el activo que
se financia. Mientras no tenga libro blanco MiCA o exención documentada y mercado secundario real,
**no se comunica como medio de pago a terceros ni como inversión**. Los flujos de §8 se liquidan en
euros o en stablecoins autorizadas a través de socios.

---

## 9. Programa de investigación: 10 líneas

| # | Línea | Pregunta de investigación | Resultado esperado | Año |
|---|---|---|---|---|
| L1 | Inventario y agilidad | ¿Cómo se rota un algoritmo en toda una plataforma Web2+Web3 en < 7 días? | CBOM automático, política central, simulacro anual | 1 |
| L2 | Firma híbrida de API y webhooks | ¿Qué sobrecoste de latencia y tamaño es aceptable para B2B? | Especificación abierta + SDK + banco de pruebas | 1 |
| L3 | Q-Notary | ¿Cómo se preserva una evidencia 30 años a través de cambios de algoritmo? | Formato de prueba con renovación; verificador independiente | 1-2 |
| L4 | Cuentas poscuánticas en EVM | ¿Verificación nativa, por STARK o por cofirmante? ¿A qué coste en Polygon? | Prototipo de smart account + medición de gas + guía de migración | 1-3 |
| L5 | Agentes de IA firmados | ¿Cómo delegar a un agente una clave poscuántica con alcance, límite y revocación? | Estándar de «intención firmada» para MCP | 2 |
| L6 | Borde y dispositivos | ¿Firma basada en hash viable en microcontroladores de contadores y sensores? | Firmware de referencia para el edge-gateway | 2 |
| L7 | Privacidad poscuántica | STARK y computación confidencial para salud y nóminas | Piloto de consulta agregada sin extraer datos | 2-3 |
| L8 | Oráculos de procedencia | ¿Cómo demostrar que un precio o una lectura no fue alterada desde la fuente? | Oráculo con firma híbrida y prueba de cadena de custodia | 2-3 |
| L9 | IA aplicada a la seguridad | Detección de anomalías en firmas, claves y transacciones; cripto-análisis asistido para revisar implementaciones | Motor de alertas integrado en el vigía | 2-3 |
| L10 | Observatorio cuántico | ¿Cuándo hay que acelerar? Indicadores de hardware y de recursos de ataque | Informe trimestral público y umbral de alerta | 1-3 |

**Sobre la IA cuántica.** Los algoritmos de aprendizaje cuántico no tienen hoy ventaja práctica
demostrada en los problemas de BeZhas. La línea L10 los vigila; la inversión va a la IA clásica
aplicada a seguridad (L9) y a proteger a los agentes de IA (L5), que es donde está el riesgo real.

**Método de trabajo.** Cada línea publica: hipótesis, prototipo con pruebas, medición y un informe
técnico abierto. El código de criptografía no se escribe desde cero: se usan bibliotecas auditadas
(la plataforma ya usa `@noble/post-quantum`; se evaluarán también liboqs / Open Quantum Safe y las
implementaciones de los HSM) y la aportación de BeZhas está en la integración, el protocolo y la
medición.

---

## 10. Hoja de ruta a 3 años

### Año 0 (diciembre 2026 – marzo 2027): condiciones previas
No forma parte del presupuesto de I+D, pero sin ello nada de lo demás se puede comunicar.
- Cerrar las puertas de la fase 5: multisig con umbral ≥ 2, rotación de claves, plataforma en línea,
  auditoría externa contratada, dictamen MiCA.
- Repositorio de código privado o depurado antes de publicar nada sobre seguridad.

### Año 1 · 2027 — «Cimientos y agilidad»
**Objetivo:** que todo lo que BeZhas cifra y firma fuera de cadena sea híbrido y esté inventariado.

| Trimestre | Entregables |
|---|---|
| T1 | CBOM v1 de la plataforma y las SubApps en producción · Política criptográfica v1 · Observatorio cuántico, primer informe |
| T2 | TLS híbrido en todo el perímetro y entre servicios · ML-DSA obligatorio con semilla en HSM para clientes premium · Webhooks con firma híbrida |
| T3 | Q-Notary v1 (firma SLH-DSA/ML-DSA de lotes de anclaje) para CargoLink, PureScan y ERP · Envoltura ML-KEM en la bóveda |
| T4 | Smart accounts con cofirmante poscuántico en Amoy · Primer simulacro de rotación · Auditoría externa de la capa Q1-Q5 |

**Pilotos:** 1 logístico (puerto) y 1 de anclaje documental para pymes.
**Hitos de comunicación:** documento técnico «Q-Trust v1», CBOM público, primer informe del observatorio.

### Año 2 · 2028 — «Productos y pilotos sectoriales»
**Objetivo:** vender el servicio premium y demostrarlo en cuatro sectores.

| Trimestre | Entregables |
|---|---|
| T1 | Oferta comercial Q-Trust Premium (§11) · Herramientas MCP `qtrust_*` · Intención firmada para agentes v1 |
| T2 | Credenciales verificables híbridas (licencias, certificados de calidad, títulos profesionales) · Piloto energía con equipos reales y firmware con firma hash |
| T3 | Expediente poscuántico de activos RWA · Piloto de financiación de facturas con un socio autorizado |
| T4 | Genesis G1-G2 con Q3 obligatorio · Prototipo de verificación poscuántica en cadena (nativa o STARK) con medición de coste |

**Pilotos:** energía, RWA, salud (sin datos de pacientes), financiación de facturas.
**Hitos:** segunda auditoría externa, programa de recompensas por fallos, primeras publicaciones
académicas con universidades socias.

### Año 3 · 2029 — «Escala y certificación»
**Objetivo:** cuentas y activos de clientes protegidos de extremo a extremo antes de 2030.

| Trimestre | Entregables |
|---|---|
| T1 | Migración asistida de cuentas de clientes a validación poscuántica (siguiendo lo que adopte Ethereum/Polygon) |
| T2 | Arquitectura de referencia «ciudad Q-Ready» con un ayuntamiento · Oráculo de procedencia en producción |
| T3 | Genesis G3 (consentimiento y bóveda) si la evaluación de impacto lo aprueba · Firma de agentes obligatoria en OPERANT |
| T4 | Certificaciones de seguridad aplicables al servicio (p. ej., esquemas de certificación de la UE y del CCN en España, a confirmar) · Informe «BeZhas preparada para 2030» |

**Meta 2029:** 100 % de firmas y cifrados fuera de cadena en modo híbrido; 100 % de activos RWA en
cuentas migrables; rotación completa demostrada en menos de 7 días.

### Dependencias externas que pueden mover las fechas
FIPS 206 final; precompilaciones o EIP de Ethereum para firmas poscuánticas y su adopción en
Polygon; soporte del HSM elegido; dictámenes legales; avance real del hardware cuántico (si se
acelera, se adelanta el año 3).

---

## 11. Servicio premium poscuántico: oferta y precio

### 11.1 Catálogo propuesto

| Producto | Qué recibe el cliente | Para quién |
|---|---|---|
| **Q-Notary** | Anclaje con firma híbrida y basada en hash, certificado verificable, renovación de pruebas | Logística, legal, industria, salud |
| **Q-Vault** | Cifrado de documentos y datos con envoltura ML-KEM en HSM, en región UE | Salud, RR. HH., finanzas |
| **Q-Identity** | Credenciales verificables híbridas para empresas, profesionales, dispositivos y agentes | Ciudades, colegios profesionales, industria |
| **Q-Agents** | Claves delegadas y firma de intenciones para agentes vía MCP | Clientes de OPERANT y de la API |
| **Q-Accounts** | Cuentas inteligentes con cofirmante y, después, verificación nativa; gas patrocinado | RWA, tesorería de empresas |
| **Q-Readiness** | CBOM del cliente, informe de exposición, plan de migración alineado con DORA/NIS2 | Cualquier empresa regulada |

### 11.2 Modelo de precio (propuesta para validar)
- Encaje con los planes existentes: Q-Notary y Q-Agents básicos incluidos en Business y Enterprise
  VIP; resto como módulos con precio por plan, igual que OPERANT.
- Precio por uso en créditos (1 crédito = 0,001 €) para firmas y anclajes, con el sobrecoste de gas
  absorbido por el Gas Tank.
- Q-Readiness como servicio profesional de precio cerrado: es la puerta de entrada comercial.

### 11.3 Precios orientativos (hipótesis para el plan financiero)

Precios de partida para construir la previsión de ingresos. Se revisan al final del año 1 con el
coste real medido; ningún precio puede dejar un margen bruto inferior al 50 % (regla de OPERANT).

| Producto | Unidad | Precio orientativo |
|---|---|---|
| Q-Readiness | Proyecto cerrado (CBOM, exposición, plan de migración) | 6.000 € pyme · 12.000 € mediana · 25.000 €+ grande o regulada |
| Q-Notary | Anclaje con firma híbrida y certificado | 20-100 créditos (0,02-0,10 €) por documento; lotes con descuento |
| Q-Notary | Módulo mensual con renovación de pruebas | 49 € (Creator Pro) · 149 € (Business) · incluido en Enterprise VIP |
| Q-Vault | Módulo mensual (almacenamiento y claves en HSM, región UE) | 99 € · 290 € · 490 € según plan y volumen |
| Q-Identity | Credencial verificable emitida | 0,50-2 € por credencial; tarifa plana para colegios y ayuntamientos |
| Q-Agents | Clave delegada y firma de intenciones | Incluido en Business y Enterprise VIP; 0,005 € por intención firmada fuera de cuota |
| Q-Accounts | Cuenta inteligente con cofirmante poscuántico | 5 €/mes por cuenta + gas al coste vía Gas Tank |

### 11.4 Previsión de ingresos (hipótesis)

| Año | Supuestos | Ingresos |
|---|---|---|
| 2027 | 10 proyectos Q-Readiness a 12.000 € de media + pilotos de pago | ≈0,15 M€ |
| 2028 | 30 Q-Readiness + 40 clientes con módulos a ≈500 €/mes de media | ≈0,60 M€ |
| 2029 | 50 Q-Readiness + 150 clientes con módulos a ≈550 €/mes de media | ≈1,59 M€ |
| **Total 3 años** | | **≈2,34 M€** |

Es una previsión prudente para la solicitud de financiación, no un objetivo comprometido. La
conversión real de los pilotos del año 1 decide si se sube o se baja.

---

## 12. Estrategia de comunicación y marketing

### 12.1 Posicionamiento
> **BeZhas: la evidencia que sobrevive a la computación cuántica.**
> *Tu empresa es una isla. BeZhas es el puerto común — y el puerto está preparado para 2030.*

### 12.2 Mensajes por audiencia

| Audiencia | Su preocupación | Mensaje |
|---|---|---|
| Director general | Riesgo regulatorio y de reputación | «Su proveedor ya cumple el calendario europeo de 2030» |
| CISO / CTO | Inventario, agilidad, auditoría | «CBOM público, híbrido por defecto, rotación probada en 7 días» |
| Director financiero | Liquidez y coste | «Facturas verificables que se financian en días; menos fraude» |
| Responsable legal / DPO | Prueba a largo plazo, RGPD | «Evidencia que sigue valiendo en un juicio en 2040; datos fuera de cadena y cifrados» |
| Sector público | NIS2, soberanía, ciudadanos | «Arquitectura de referencia abierta, datos en la UE» |
| Comunidad técnica | Rigor | Código abierto de los verificadores, informes, recompensas por fallos |
| Inversores institucionales | Durabilidad del activo | «Activos tokenizados con registro preparado para su vida completa» |

### 12.3 Reglas de comunicación (lo que no se dice)
- No decir «irrompible», «a prueba de cuántica al 100 %», «inhackeable». Decir «híbrido»,
  «estándares NIST», «auditado», «rotación probada».
- No anunciar la capa ML-DSA actual como protección: hoy es opcional (ver §3).
- No usar el riesgo cuántico para vender BEZ ni prometer revalorización.
- No publicar cifras sin fuente (riesgo F4-6 ya identificado).
- Ningún anuncio de seguridad antes de cerrar las condiciones previas del año 0.

### 12.4 Plan de contenidos (3 años)
- **Pilar 1 · Observatorio cuántico** (trimestral): dónde está el hardware, qué dicen las nuevas
  estimaciones, qué cambia para las empresas. Formato informe + vídeo corto + hilo en LinkedIn.
- **Pilar 2 · Casos reales**: un caso por piloto con cifras medidas (antes/después).
- **Pilar 3 · Ciencia abierta**: informes técnicos de cada línea L1-L10, código y bancos de prueba.
- **Pilar 4 · Educación**: curso corto «Transición poscuántica para pymes» con universidades y
  cámaras de comercio; webinar mensual para clientes.
- **Hitos públicos**: Q-Trust v1 (2027), primera auditoría (2027), premio o reto universitario de
  criptografía aplicada (2028), informe «Preparados para 2030» (2029).

### 12.5 Canales
LinkedIn (decisores B2B), web y `/developers` (documentación técnica), boletín para clientes,
eventos sectoriales de puertos, energía y salud, foros técnicos de criptografía y de Ethereum,
prensa especializada en ciberseguridad y en economía regional (Campo de Gibraltar, Andalucía).

### 12.6 Métricas de comunicación
Descargas de informes técnicos, asistentes a webinars, menciones en prensa especializada, leads
cualificados atribuidos a contenido poscuántico, solicitudes de Q-Readiness, citas académicas.

---

## 13. Alianzas, financiación pública y modelo de fundación

### 13.1 Por qué una fundación
Separar la **investigación abierta** (especificaciones, verificadores, observatorio, formación)
de la **explotación comercial** (BeZhas como empresa que vende Q-Trust). La fundación da
credibilidad científica, accede a financiación pública y colabora con universidades sin conflicto
de interés. Requiere estatutos, patronato y una política clara de propiedad intelectual (abierta
para estándares y verificadores; comercial para la operación del servicio).

### 13.2 Alianzas a buscar
- **Universidades y centros de investigación** con grupos de criptografía y computación cuántica
  (Andalucía y resto de España) para L3, L4, L6 y L7.
- **Autoridad portuaria y comunidad logística** de Algeciras para el piloto 7.1.
- **Comercializadora o comunidad energética** para 7.2 y 8.3.
- **Entidad financiera o plataforma de financiación autorizada** para 8.1 y 8.2.
- **Clínica privada o CRO** para Genesis, con asesoría en derecho sanitario.
- **Ayuntamiento** mediano para 7.6.
- **Proveedor de HSM** con soporte poscuántico y **prestador cualificado de servicios de confianza**
  (eIDAS) para 7.9.
- **Ecosistema Ethereum/Polygon**: participación en grupos de trabajo poscuánticos.

### 13.3 Financiación pública (convocatorias a vigilar)
Horizonte Europa (clústeres de seguridad y digital), programa Europa Digital (ciberseguridad y
despliegue), EIC Accelerator para la parte comercial, CDTI (proyectos de I+D e innovación) e
incentivos fiscales españoles a la I+D+i, y programas autonómicos de Andalucía. Las bases y fechas
cambian cada año: el equipo debe confirmarlas antes de planificar ingresos con ellas.

### 13.4 Equipo propuesto (estimación a validar)

| Perfil | Año 1 | Año 2 | Año 3 |
|---|---|---|---|
| Ingeniería criptográfica / seguridad | 2 | 3 | 3 |
| Ingeniería de contratos y EVM | 1 | 2 | 2 |
| Plataforma / backend | 2 | 2 | 3 |
| Investigación (con universidad, doctorandos) | 1 | 2 | 3 |
| Producto y desarrollo de negocio sectorial | 1 | 2 | 3 |
| Comunicación, marketing y comunidad | 1 | 2 | 2 |
| Legal y cumplimiento (interno + despacho) | 0,5 | 1 | 1 |
| **Total aproximado (personas)** | **8,5** | **14** | **17** |

Partidas no salariales principales: auditorías externas (al menos una por año), HSM y nube en la
UE, recompensas por fallos, certificaciones, pilotos con hardware (energía, IoT), eventos.
El coste en euros de este equipo y de esas partidas está en §16.

---

## 14. Gobernanza, riesgos y condiciones previas

### 14.1 Gobernanza
- **Comité de criptografía** (trimestral): aprueba la política, los algoritmos y las retiradas.
- **Consejo asesor científico** de la fundación con miembros externos.
- **Regla de las dos firmas** para cualquier cambio de política o clave raíz, ejecutada por el
  multisig con umbral ≥ 2.

### 14.2 Riesgos principales

| Riesgo | Probabilidad | Impacto | Mitigación |
|---|---|---|---|
| Comunicar seguridad futura con huecos actuales abiertos | Alta si no se ordena | Muy alto | Año 0 obligatorio; ningún anuncio antes |
| Fallo matemático en un algoritmo poscuántico joven | Baja-media | Alto | Híbrido + diversidad (hash, códigos) + agilidad |
| Fallo de implementación (canales laterales, bibliotecas) | Media | Alto | Bibliotecas auditadas, HSM, auditorías, recompensas |
| Ethereum/Polygon tardan en dar verificación nativa | Media | Medio | Cofirmante híbrido y STARK como puente |
| Coste de gas de firmas grandes | Alta | Medio | Firmas fuera de cadena, compromisos en cadena, Gas Tank |
| Bloqueo regulatorio (MiCA, MiFID II, salud) | Media | Alto | Socios autorizados, dictámenes antes de cada producto |
| El hardware cuántico llega antes de lo previsto | Baja-media | Muy alto | Observatorio con umbral y plan de migración acelerada |
| Dependencia de una persona clave | Alta hoy | Alto | Equipo del §13.4, documentación, multisig real |
| Recursos insuficientes para 10 líneas | Alta | Medio | Priorizar L1, L2, L3, L4 y L5; el resto con universidades |

### 14.3 Priorización si los recursos no llegan
Orden de corte de abajo arriba: L10 y L9 pasan a colaboración universitaria; L7 y L6 se retrasan un
año; **L1, L2, L3, L4 y L5 no se recortan**, porque son el producto.

---

## 15. KPIs consolidados

| Área | KPI | 2027 | 2028 | 2029 |
|---|---|---|---|---|
| Seguridad | % de firmas y cifrados fuera de cadena en modo híbrido | 60 % | 90 % | 100 % |
| Seguridad | Tiempo de rotación completa de un algoritmo | < 30 días | < 14 días | < 7 días |
| Seguridad | Auditorías externas cerradas sin hallazgos críticos abiertos | 1 | 2 | 3 |
| Cadena | % de valor RWA de clientes en cuentas migrables | — | 50 % | 100 % |
| Producto | Clientes de pago con algún módulo Q-Trust | piloto | a fijar tras el año 1 | a fijar |
| Producto | Documentos anclados con Q-Notary / mes | medir base | ×5 | ×20 |
| Sectores | Pilotos con cifras publicadas | 2 | 4 | 6 |
| Liquidez | Volumen de facturas financiadas por socios con evidencia BeZhas | — | piloto | a fijar |
| Investigación | Informes técnicos abiertos / publicaciones | 3 | 6 | 8 |
| Comunicación | Solicitudes de Q-Readiness | medir base | a fijar | a fijar |

Los objetivos «a fijar» se cierran con los datos reales del año 1: inventarlos ahora sería
contradecir la regla de no publicar cifras sin fuente.

---

## 16. Presupuesto estimado y plan de financiación

> **Naturaleza de las cifras.** Estimación propia de la Dirección de Estrategia para buscar
> financiación, con los supuestos escritos al lado de cada partida. No son cotizaciones. Antes de
> presentar una solicitud concreta hay que sustituir las partidas grandes (auditorías, HSM,
> certificaciones, convenios universitarios) por presupuestos reales de proveedores.

### 16.1 Supuestos

| Supuesto | Valor |
|---|---|
| Coste empresa anual por perfil (salario bruto + seguridad social ≈ ×1,3; mercado español, base en Andalucía con trabajo remoto) | Criptografía/seguridad 90.000 € · Contratos/EVM 85.000 € · Plataforma/backend 65.000 € · Investigación (doctorandos y posdoc vía convenio, media) 40.000 € · Producto y negocio 70.000 € · Comunicación y marketing 50.000 € · Legal interno 70.000 € |
| Plantilla | La de §13.4 (8,5 · 14 · 17 personas) |
| Subida salarial | 3 % anual desde 2028 |
| Imprevistos | 10 % sobre cada año |
| IVA | Excluido |
| Lo que **no** incluye | El coste del equipo actual antes de 2027, la operación comercial ordinaria de las SubApps y cualquier liquidez para mercados de BEZ |

### 16.2 Año 0 (diciembre 2026 – marzo 2027): condiciones previas

| Partida | Importe |
|---|---|
| Auditoría externa de los contratos ya escritos (alcance de la fase 5, ≈1.600 líneas de Solidity + revisión del Gas Tank) | 90.000 € |
| Dictamen legal MiCA y estructura de la fundación y la sociedad | 40.000 € |
| Infraestructura en GCP durante la reactivación (3 meses) | 15.000 € |
| Rotación de claves, limpieza del repositorio y ensayos del multisig | 10.000 € |
| Carteras hardware para el multisig | 3.000 € |
| Imprevistos (10 %) | 15.800 € |
| **Total año 0** | **≈174.000 €** |

### 16.3 Años 1 a 3

| Partida | 2027 | 2028 | 2029 | Total |
|---|---|---|---|---|
| **Personal** (§13.4) | 590.000 | 989.000 | 1.204.000 | 2.783.000 |
| Auditorías externas (capa Q-Trust, contratos nuevos, re-revisiones) | 80.000 | 120.000 | 120.000 | 320.000 |
| Programa de recompensas por fallos | 20.000 | 50.000 | 80.000 | 150.000 |
| Nube en la UE, HSM con soporte poscuántico, entornos de prueba | 60.000 | 90.000 | 120.000 | 270.000 |
| Pilotos con hardware (energía, IoT, borde, puerto) | 30.000 | 120.000 | 100.000 | 250.000 |
| Certificaciones (ISO 27001, ENS y esquemas de la UE aplicables) | 25.000 | 60.000 | 120.000 | 205.000 |
| Legal y regulatorio (dictámenes sectoriales, financiación participativa, salud) | 80.000 | 100.000 | 80.000 | 260.000 |
| Convenios con universidades y centros de investigación | 40.000 | 80.000 | 100.000 | 220.000 |
| Comunicación, contenidos, eventos y comunidad | 60.000 | 120.000 | 150.000 | 330.000 |
| Gas en cadena y fondo inicial del Gas Tank para pilotos y colaboradores | 10.000 | 30.000 | 60.000 | 100.000 |
| Viajes y participación en grupos de estándares | 15.000 | 25.000 | 30.000 | 70.000 |
| *Subtotal* | *1.010.000* | *1.784.000* | *2.164.000* | *4.958.000* |
| Imprevistos (10 %) | 101.000 | 178.400 | 216.400 | 495.800 |
| **Total del año** | **1.111.000** | **1.962.400** | **2.380.400** | **5.453.800** |

**Total del plan (año 0 + 2027-2029): ≈5,63 M€.**
Reparto aproximado: personal 49 %, seguridad y auditoría (auditorías, recompensas, certificaciones)
14 %, infraestructura y pilotos 9 %, investigación con universidades 4 %, legal 5 %, comunicación
6 %, resto e imprevistos 12 % (no suma 100 por redondeo).

### 16.4 Escenarios

| Escenario | Qué incluye | Importe aproximado 2027-2029 (con año 0) |
|---|---|---|
| **Reducido** | Solo las líneas L1-L5 (§14.3); un piloto sectorial por año; L6-L10 con universidades sin coste propio | ≈3,7 M€ |
| **Base** | Este plan | ≈5,6 M€ |
| **Ampliado** | Base + Genesis G3-G4 con datos de pacientes, verificación poscuántica nativa propia en una cadena BeZhas y certificación de nivel alto | ≈8,2 M€ |

### 16.5 Vista a largo plazo (años 4 y 5, indicativa)

| Año | Enfoque | Coste estimado | Ingresos previstos (hipótesis) |
|---|---|---|---|
| 2030 | Operación, certificaciones mantenidas, expansión a otros puertos y ciudades | ≈2,6 M€ | ≈3,0 M€ |
| 2031 | Escala europea, nuevas líneas tras el observatorio | ≈2,9 M€ | ≈4,5 M€ |

Con esa hipótesis, el programa pasaría a autofinanciarse en 2030: **≈11,1 M€ de inversión
acumulada en cinco años**, de la que los ingresos propios cubrirían la parte creciente desde 2029.
Es la cifra a usar cuando un financiador pida la visión completa; la de tres años es la que se
compromete.

### 16.6 Necesidad de financiación y mezcla propuesta (base, año 0 + 3 años)

Necesidad bruta ≈5,63 M€. Los ingresos previstos (§11.4, ≈2,34 M€) no se descuentan enteros:
pagan sobre todo el coste comercial y de operación. Se asume que una cuarta parte se reinvierte en
el programa.

| Fuente | Tipo | Importe objetivo | % | Notas |
|---|---|---|---|---|
| Programas europeos de I+D (Horizonte Europa, Europa Digital) | Subvención, en consorcio | 1,40 M€ | 25 % | Convocatorias competitivas; BeZhas como socio tecnológico con universidades y socios de pilotos |
| CDTI y ENISA | Préstamo con tramo no reembolsable / préstamo participativo | 1,10 M€ | 20 % | Proyectos de I+D por fases anuales |
| Programas de la Junta de Andalucía y fondos regionales | Subvención | 0,30 M€ | 5 % | Ligados a empleo y pilotos en la región |
| Rondas de capital (ángeles, fondos, EIC Accelerator en su parte de capital) | Capital en la sociedad comercial | 1,70 M€ | 30 % | Da derecho a dividendos (§17) |
| Socios industriales y patrocinio de la fundación (puerto, energía, banca, salud) | Patrocinio, convenio o contrato de I+D | 0,60 M€ | 10 % | Contraprestación en acceso preferente, regalías o créditos de gas (§17) |
| Ingresos propios reinvertidos | Venta de Q-Readiness y módulos | 0,55 M€ | 10 % | ≈25 % de los ingresos previstos |
| **Total** | | **5,65 M€** | 100 % | |

Calendario de captación propuesto: año 0 y T1 2027 cierran el capital semilla y la primera
solicitud CDTI (cubren 2027); 2027 prepara los consorcios europeos que financian 2028-2029; la
ronda principal de capital se busca a finales de 2027 con los pilotos del año 1 como prueba.

Las subvenciones y préstamos públicos tienen bases, porcentajes y plazos que cambian por
convocatoria: confirmar cada una antes de contarla como ingreso.

---

## 17. Retorno para quienes financien y colaboren: dividendos, regalías y gas

### 17.1 Principio
Quien financia o construye BeZhas tiene que poder recibir un retorno. Ese retorno sale de
**ingresos y beneficios reales del servicio** (Q-Trust, Marketplace, módulos), no de la emisión de
BEZ ni de la revalorización del token. Así el modelo es sostenible, defendible ante el regulador y
coherente con el mensaje «el token es combustible, no especulación».

### 17.2 Estructura de dos entidades

```
  Financiadores públicos ──► FUNDACIÓN BeZhas I+D (sin ánimo de lucro)
  Mecenas y patrocinadores      · investiga, publica, forma, custodia la propiedad intelectual abierta
                                · NO reparte beneficios a patronos ni donantes
                                │ licencia la tecnología ▼   ▲ regalías por la licencia
  Inversores de capital ──► BeZhas (sociedad comercial)
  Socios industriales           · opera Q-Trust, SubApps, Marketplace y Gas Tank
                                · reparte DIVIDENDOS a sus socios
                                · paga REGALÍAS a la fundación, a universidades y a colaboradores
                                · entrega CRÉDITOS DE GAS a colaboradores y socios de pilotos
```

Motivo: una fundación española no puede repartir beneficios entre sus patronos ni sus donantes;
todo su excedente debe ir a sus fines. A cambio puede recibir donaciones con ventajas fiscales
(régimen de mecenazgo) y es la figura que mejor encaja con convocatorias de investigación. La
sociedad comercial es la que puede pagar dividendos.

### 17.3 Las tres vías de retorno

| Vía | Quién la recibe | De dónde sale | Instrumento | Condición regulatoria |
|---|---|---|---|---|
| **Dividendos** | Socios de la sociedad comercial (fundadores, ángeles, fondos, socios industriales que entren en el capital) | Beneficio distribuible de la sociedad | Participaciones o acciones; notas convertibles; financiación participativa | Solo con beneficio y reservas legales cubiertas. Si se ofrece al público: plataforma de financiación participativa autorizada (Reglamento UE 2020/1503) o folleto / su exención. Si las participaciones se representan como token, es un valor: MiFID II y, para negociarlo en DLT, el Régimen Piloto |
| **Regalías** | Fundación (licencia de la tecnología), universidades (propiedad intelectual compartida), desarrolladores y proveedores del Marketplace, colaboradores técnicos | Ingresos de Q-Trust y del Marketplace | Contrato de licencia; contrato de transferencia de tecnología; reparto automático del Marketplace (`MarketplaceSettlement`); acuerdo de reparto de ingresos | Entre partes identificadas es un contrato mercantil. Si un derecho a regalías se ofrece al público como inversión, pasa a ser un instrumento financiero y aplica lo de los dividendos |
| **Créditos de gas** | Socios de pilotos, colaboradores técnicos, universidades, primeros clientes | Fondo del Gas Tank (§16.3) y aportaciones de socios | Créditos en euros, nominativos y no transferibles en el libro del Gas Tank, canjeables solo por operaciones de la plataforma | Mientras sean nominativos, en euros y no transferibles no son criptoactivos. Si se convirtieran en un token transferible, aplica MiCA |

### 17.4 Reparto propuesto (para negociar y validar)

| Concepto | Propuesta |
|---|---|
| Regalía de la sociedad a la fundación por la licencia de Q-Trust | 5-8 % de los ingresos netos de Q-Trust |
| Fondo de regalías para colaboradores técnicos (código, investigación, auditoría comunitaria) | 2-3 % de los ingresos netos de Q-Trust, repartido por contribución medida y aprobada |
| Universidades con propiedad intelectual compartida | Según el convenio de cada proyecto (habitualmente un porcentaje de la explotación) |
| Proveedores del API Marketplace | 80-90 % del precio de cada llamada (la comisión de BeZhas está entre 10 y 20 % y el contrato no permite subirla por encima del máximo fijado al desplegar) |
| Política de dividendos de la sociedad | Ninguno hasta 2030 (reinversión mientras el programa no se autofinancia); después, a decidir por la junta según beneficio |
| Créditos de gas para socios de pilotos | Proporcionales a la aportación en especie o en dinero; caducidad de 24 meses |
| Créditos de gas para colaboradores técnicos | Asignación anual del fondo de §16.3 |

### 17.5 ¿Y BEZ-Coin?
- Se puede usar BEZ para que los colaboradores paguen servicios de la plataforma y como derecho de
  gobernanza del proyecto, **sin promesa de valor**.
- Pagar a colaboradores en BEZ es posible como contraprestación por trabajo, pero tributa como
  rendimiento en especie y, mientras BEZ no tenga mercado secundario real, el colaborador no puede
  convertirlo: hay que decírselo por escrito.
- Cualquier recompensa nueva en BEZ depende del `BEZEmissionController` (topes y retardo de
  emisión), que tiene que estar auditado y desplegado antes.
- **No** se vinculan dividendos ni regalías a la tenencia de BEZ: convertiría el token en un valor
  y rompería su posición de token de utilidad.

### 17.6 Qué no se promete en ningún material de captación
Rentabilidad garantizada o fija; dividendos antes de que haya beneficio; revalorización de BEZ;
«invertir en BEZ-Coin»; seguridad «irrompible». Cada documento de captación pasa por el asesor
legal antes de enviarse.

---

## 18. Fuentes

Panorama cuántico y estándares (consultadas el 2026-12-05):
- NIST, FIPS 206 (FN-DSA), estado y presentación: https://csrc.nist.gov/presentations/2025/fips-206-fn-dsa-falcon · foro PQC de NIST: https://groups.google.com/a/list.nist.gov/g/pqc-forum/c/1HXzjlMUU6Y/m/HUXz-ml0AQAJ
- Borrador IETF de FN-DSA en certificados (mayo 2026): https://www.ietf.org/archive/id/draft-ietf-lamps-fn-dsa-certificates-00.html
- Comisión Europea, hoja de ruta coordinada de transición poscuántica: https://digital-strategy.ec.europa.eu/en/library/coordinated-implementation-roadmap-transition-post-quantum-cryptography · nota de prensa: https://digital-strategy.ec.europa.eu/en/news/eu-reinforces-its-cybersecurity-post-quantum-cryptography
- ANSSI, publicación de la hoja de ruta: https://cyber.gouv.fr/en/publications/jointly-led-international-publications/roadmap-for-the-transition-to-pqc/
- CEPS, comentarios a la hoja de ruta: https://cdn.ceps.eu/2025/10/Task-FORCE-Comments-on-the-NIS-CG-Roadmap-on-PQC-Transition_FINAL.pdf
- Google Research, estimaciones de recursos para curva elíptica en criptomonedas: https://research.google/pubs/securing-elliptic-curve-cryptocurrencies-against-quantum-vulnerabilities-resource-estimates-and-mitigations-2/
- Resúmenes de prensa sobre esas estimaciones: https://siliconangle.com/2026/03/31/google-finds-quantum-computers-break-bitcoins-encryption-sooner-expected · https://www.coindesk.com/markets/2026/03/31/quantum-computers-could-break-crypto-wallet-encryption-with-just-10-000-qubits-researchers-say · https://postquantum.com/quantum-threat-crypto/resource-estimates-blockchain-cryptography/
- Artículos citados en esos resúmenes: https://eprint.iacr.org/2026/625 · https://arxiv.org/pdf/2603.28846

Blockchain:
- Ethereum, resistencia cuántica: https://ethereum.org/roadmap/security/quantum-resistance/ · https://pq.ethereum.org/ · https://ethereum.org/en/roadmap/future-proofing/
- The Block, objetivo de 2029: https://theblock.co/news/ecosystems/2026-09-08-ethereum-foundation-quantum-resistance-2029-413716
- Optimism, hoja de ruta poscuántica: https://optimism.io/blog/a-post-quantum-roadmap-for-the-superchain
- Cointelegraph, propuesta de cuatro áreas de Vitalik Buterin: https://cointelegraph.com/news/vitalik-proposes-4-fixes-quantum-resistance-roadmap-for-ethereum

Mercado RWA:
- Coinpaprika (datos de rwa.xyz, agosto 2026): https://coinpaprika.com/education/rwa-crypto-market-size/
- DeFiLlama, estado de RWAfi T1 2026: https://defillama.com/research/report/the-state-of-rwafi-q1-2026-report
- CryptoSlate, deuda pública tokenizada y crédito privado: https://cryptoslate.com/tokenized-treasuries-skyrocketed-125-creating-a-specific-programmable-cash-loop-that-traditional-banks-are-now-scrambling-to-copy/

Fuentes internas: `CLAUDE.md`, `api/lib/apiPQC.js`, `docs/arquitectura-blockchain/FASE0…FASE5`,
`docs/adr/ADR-003…005`, `docs/developer/PLAN_DESARROLLO_SUBAPPS_PAY_ENERGY_GAS_GENESIS.md`,
`reports/PRODUCTOS_EN_DESARROLLO_2026-12-05.md`.

**Advertencias sobre las fuentes.** Varias cifras del panorama vienen de resúmenes de prensa y no
de los artículos originales; las estimaciones de qubits dependen de supuestos de corrección de
errores muy distintos; las fechas de Ethereum difieren entre páginas. Antes de usar una cifra en un
material externo, comprobarla en la fuente primaria.

> El repositorio de GitHub es público. Este documento cita el estado de seguridad interno (§3,
> §10 año 0): no subirlo mientras lo sea.
