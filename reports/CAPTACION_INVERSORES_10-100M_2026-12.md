# Captación de 10 a 100 M€: lo que hay que saber antes de proponerla a inversores

**Fecha:** 2026-12-05 · **Para:** Yoel y el equipo que prepare la ronda.
**Relacionado:** `reports/PLAN_ID_POSCUANTICO_2027-2029.md` (plan y presupuesto, §16-17),
`reports/PRODUCTOS_EN_DESARROLLO_2026-12-05.md`, `MEMO_ESTRUCTURA_MICA_EXENTA.md`.

> No es asesoramiento legal, fiscal ni financiero. Los límites legales citados son los que dan
> las fuentes al final a esta fecha; varios están cambiando (umbral de folleto, límite del
> crowdfunding). Todo lo que se vaya a ofrecer a inversores lo tiene que revisar por escrito un
> despacho especializado en mercado de valores y MiCA.

---

## 0. Conclusión en una página

1. **«Crowdfunding de 10 a 100 M€» no existe como figura legal en la UE.** El crowdfunding
   regulado de inversión (Reglamento UE 2020/1503) tiene un tope de **5 M€ por empresa en 12
   meses**. Por encima hay que ir a inversores cualificados (sin límite, pero no al público
   general) o a una **oferta pública con folleto** aprobado por la CNMV. En España hoy la oferta
   pública está exenta de folleto por debajo de **8 M€** (la UE ha subido su referencia a 12 M€,
   pendiente de confirmar en España).
2. **Dividendos y regalías convierten lo que se vende en un valor.** Si el inversor recibe
   dividendos o regalías, lo que compra es una participación o un instrumento financiero: aplica
   la normativa de valores, no MiCA. **No se puede vender BEZ prometiendo dividendos ni
   regalías.** Hay que separar dos cosas: capital de la sociedad (con retorno) y token de uso
   (sin retorno).
3. **10 M€ es alcanzable en 12-18 meses combinando vías; 100 M€ no lo es hoy.** Las rondas de
   2026 en criptografía poscuántica con equipos experimentados y fondos de primer nivel fueron de
   11,5 a 20 M$. Pedir 100 M€ con la tracción actual implica una valoración que ningún inversor
   profesional aceptará, y daña la credibilidad de la petición de 10 M€.
4. **Hay que arreglar cinco cosas antes de enseñar nada a un inversor**: la plataforma caída, el
   multisig con una sola firma, la clave expuesta en el repositorio público, los contratos sin
   auditar y material público de venta de BEZ con afirmaciones incorrectas (§6). Cualquier
   inversor serio las encontrará en la primera hora de revisión.
5. **Propuesta:** ronda escalonada de **10 M€ para 2027** (privada con inversores cualificados +
   crowdfunding de hasta 5 M€ + financiación pública) y una **Serie A de 15-30 M€ en 2028-2029**
   si se cumplen hitos. 100 M€ como cifra acumulada a 2030, no como ronda.

---

## 1. Qué vehículo permite qué importe

| Vía | Quién puede invertir | Importe máximo | Documento | Encaje para BeZhas |
|---|---|---|---|---|
| **Crowdfunding de inversión** (Reglamento UE 2020/1503, plataforma autorizada) | Público, también minorista, en toda la UE | **5 M€ por empresa en 12 meses** (la industria pide subirlo a 12 M€; sin propuesta formal confirmada) | Ficha de datos fundamentales de la inversión | Sí, para comunidad, clientes y socios. Repetible cada 12 meses |
| **Colocación privada a inversores cualificados** (profesionales MiFID II, fondos, family offices) | Solo cualificados | Sin límite legal | Contrato de inversión; sin folleto | **Vía principal** para el grueso |
| **Oferta a menos de 150 personas no cualificadas por Estado** | Ángeles y particulares invitados | Sin límite legal | Sin folleto | Complemento de la ronda privada |
| **Oferta pública exenta de folleto** | Público | **8 M€ en 12 meses en España** hoy; 12 M€ en la referencia de la UE desde junio 2026 si España lo transpone | Documento informativo exigido por la CNMV si aplica | Posible en 2028, con tracción |
| **Oferta pública con folleto** (o documento de emisión de crecimiento de la UE para pymes) | Público | Sin límite | Folleto aprobado por la CNMV; cuentas auditadas | Solo con estructura y cifras maduras; coste alto |
| **Salida a un mercado de pymes** (BME Growth / BME Scaleup) | Público | Sin límite | Documento de incorporación, asesor registrado | Horizonte 2029-2030 |
| **Subvenciones y préstamos públicos** (Horizonte Europa, Europa Digital, EIC, CDTI, ENISA, Junta de Andalucía) | Organismos | Por convocatoria | Memorias técnicas | No diluye; ya planificado (1,4 + 1,1 + 0,3 M€) |
| **Venta de BEZ-Coin** (MiCA, título II) | Público o cualificados | Sin white paper: < 1 M€ en 12 meses, < 150 personas por Estado o solo cualificados; o token de uso de un servicio **ya existente**. Por encima, white paper notificado a la CNMV | White paper MiCA | **No es una vía de inversión** y no puede llevar dividendos ni regalías (§2) |
| **Inversores de EE. UU.** | Inversores acreditados | Reg D sin límite; el crowdfunding de EE. UU. (Reg CF) tiene un tope de 5 M$ | Formularios SEC | Solo con asesor de EE. UU.; no prioritario |

**Consecuencia:** la cifra de 10 M€ en 2027 se puede reunir, pero no con un solo crowdfunding. Se
reúne con 3-6 M€ de inversores cualificados, hasta 5 M€ de crowdfunding y 1-3 M€ públicos.

---

## 2. La regla que no se puede romper: token y capital son productos distintos

En el plan de I+D (§17) se propone dar **dividendos, regalías y créditos de gas** a quien financie
o colabore. Para la captación eso significa:

| Lo que recibe el inversor | Qué es jurídicamente | Normativa | ¿Se puede hacer con BEZ? |
|---|---|---|---|
| Dividendos | Participación en el capital | Sociedades de capital, valores, crowdfunding o folleto | **No.** Vinculados a la tenencia de BEZ lo convertirían en un valor no autorizado |
| Regalías / reparto de ingresos | Instrumento financiero si se ofrece como inversión | Valores (MiFID II, folleto) | **No** como producto para el público. Sí como contrato con partes concretas (licencias, Marketplace, universidades) |
| Créditos de gas | Prepago de servicios, nominativo y en euros | Contrato de servicios | Sí, mientras no sean transferibles ni se presenten como inversión |
| Token BEZ | Criptoactivo de uso | MiCA | Sí, como acceso a servicios, **sin promesa de valor ni rendimiento** |

**Qué hacer:** la ronda vende **participaciones de la sociedad BeZhas** (dividendos cuando haya
beneficio) y, si se quiere, **créditos de gas** como incentivo a los socios industriales. BEZ se
queda fuera de la ronda o, como mucho, se ofrece aparte con su propio white paper y sin hablar de
retorno.

El memo MiCA de septiembre ya preveía una venta de BEZ con un tramo público topado en 1 M€ y un
tramo para cualificados; ese esquema sigue valiendo **solo para el token** y no debe mezclarse con
la ronda de capital ni en los mismos documentos ni en la misma página web.

---

## 3. ¿Es realista? Comparables y valoración implícita

### 3.1 Rondas recientes en seguridad poscuántica

| Empresa | Ronda | Importe | Inversores líderes |
|---|---|---|---|
| Project Eleven (enero 2026) | Serie A | 20 M$ (26 M$ acumulados) | Castle Island Ventures, Coinbase Ventures |
| QIZ Security (julio 2026) | Semilla | 17 M$ | Bessemer Venture Partners, Merlin Ventures |
| Q.security (noviembre 2026) | Semilla | 11,5 M$ | Castle Island Ventures; New York Life Ventures, Coinbase Ventures |
| QuSecure | Serie A ampliada | 28 M$ acumulados | — |
| PQShield (2024) | Serie B | 37 M$ | — |

Todas tienen en común: equipos con salidas previas o trayectoria en criptografía, un fondo líder
especializado y un producto acotado. Ninguna levantó 100 M€ en una ronda.

### 3.2 Qué valoración implica cada cifra

Una ronda suele ceder entre el 15 y el 25 % de la empresa.

| Importe | Valoración previa implícita | Comentario |
|---|---|---|
| 10 M€ | ≈30-57 M€ | Exigente para la tracción actual, defendible solo con clientes de pago, pilotos firmados y equipo ampliado |
| 25 M€ | ≈75-140 M€ | Serie A con ingresos recurrentes demostrados |
| 100 M€ | ≈300-570 M€ | Fuera de mercado para una empresa sin ingresos recurrentes significativos, con un fundador y sin auditoría |

**Dato que los inversores cruzarán:** la página de venta de BEZ fija un precio de 0,0075 $ sobre
una oferta total de 3.000 M BEZ, es decir, ≈22,5 M$ de valor total del token. Con el ≈96,7 % de la
oferta en un Safe que controla BeZhas, un inversor preguntará qué relación hay entre el valor de
la empresa y el del token, y quién controla ese 96,7 %.

---

## 4. Estructura propuesta

### 4.1 Tramos

| Tramo | Cuándo | Vía | Objetivo | Para qué |
|---|---|---|---|---|
| **0. Puesta a punto** | Dic 2026 – mar 2027 | — | — | Arreglar §6; sociedad, pacto de socios, cuentas, sala de datos |
| **1. Semilla privada** | T1-T2 2027 | Inversores cualificados + < 150 ángeles | **3-6 M€** | Año 1 del plan; necesita un **inversor líder** que fije valoración y condiciones |
| **2. Crowdfunding** | T3 2027 | Plataforma ECSP autorizada | **hasta 5 M€** | Comunidad, clientes, socios del puerto y de la energía; misma valoración o superior a la semilla |
| **3. Financiación pública** | 2027-2029 | Subvenciones y préstamos | **2,8 M€** (plan I+D) | Investigación sin dilución; cofinancia los tramos 1-2 |
| **4. Serie A** | 2028-2029 | Fondos | **15-30 M€** | Escala comercial y certificación, con hitos cumplidos |
| **5. Mercado** | 2029-2030 | Oferta pública con folleto o BME Growth | a definir | Solo si las cifras lo justifican |

Suma razonable a finales de 2027: **≈10 M€**. Acumulado a 2030 en un escenario bueno: 30-45 M€.
Llegar a 100 M€ acumulados exige que la Serie A y la salida a mercado salgan bien; se puede contar
como aspiración, no como plan.

### 4.2 Uso de fondos para 10 M€

| Destino | Importe | % |
|---|---|---|
| Programa de I+D poscuántico (plan, año 0 a 2029) | 5,63 M€ | 56 % |
| Ventas y expansión (equipo comercial, pilotos fuera de España) | 1,80 M€ | 18 % |
| Operación de la plataforma, soporte y SubApps existentes | 0,90 M€ | 9 % |
| Reserva de caja (12 meses de costes fijos mínimos) | 1,20 M€ | 12 % |
| Coste de la captación (comisión de la plataforma de crowdfunding, legal, documentación) | 0,47 M€ | 5 % |
| **Total** | **10,0 M€** | 100 % |

Las comisiones de las plataformas de crowdfunding y los honorarios legales se han estimado sin
presupuesto: confirmar con dos plataformas y dos despachos.

### 4.3 Condiciones que pedirán (y conviene ofrecer)

- **Tramos ligados a hitos** (por ejemplo, 40 % al cierre, 60 % al cumplir hitos del año 1:
  auditoría cerrada, multisig 2-de-3, tres clientes de pago, piloto del puerto en marcha).
- **Derechos de información** trimestral, asiento o observador en el consejo para el líder.
- **Antidilución**, derechos de acompañamiento y arrastre, preferencia de liquidación 1x simple.
- **Plan de opciones** para empleados (10-15 % reservado) para atraer el equipo de §13.4 del plan.
- **Cláusula de persona clave** y seguro, mientras la empresa dependa de Yoel.
- **Política sobre el token:** compromiso de no vender BEZ del Safe sin aprobación del consejo y
  calendario de bloqueo y liberación de la tesorería de BEZ.

---

## 5. Lo que el inversor comprobará (y qué hay hoy)

Leyenda: ✅ existe · ⚠️ existe con problemas · ❌ no consta en el repositorio

| Área | Qué pedirán | Estado |
|---|---|---|
| Sociedad | Escrituras, CIF, estatutos, pacto de socios, tabla de capitalización | ❌ No consta en el repositorio qué sociedad es la titular |
| Fundación | Estatutos, patronato, convenio de licencia con la sociedad | ❌ Propuesta, no constituida |
| Cuentas | Cuentas anuales depositadas (auditadas para el tramo 4 y el folleto), situación con Hacienda y Seguridad Social | ❌ No consta |
| Deudas | Proveedores pendientes | ⚠️ Facturación de GCP desactivada dos veces (octubre y diciembre 2026): explicar y regularizar |
| Ingresos | Ingresos por producto, recurrentes, clientes de pago, margen bruto, tasa de abandono | ⚠️ BeZhas Pay cobra en producción y OPERANT tiene planes; falta un informe consolidado |
| Tracción | Clientes, pilotos firmados, cartas de intención | ⚠️ Hay al menos una carta de intención redactada (NauticOps): aportar firmadas |
| Producto | Demo funcionando, arquitectura, plan | ⚠️ Plataforma caída; la mayoría de contratos nuevos sin desplegar |
| Seguridad | Auditorías, gestión de claves, incidentes | ⚠️ Contratos sin auditar; Safe 1-de-3; clave expuesta en el repositorio público |
| Propiedad intelectual | Titularidad del código, cesiones de colaboradores, licencias de terceros | ⚠️ Repositorio público; revisar licencias de dependencias y quién ha contribuido |
| Token | Oferta, distribución, quién lo controla, emisión, mercado, dictamen | ⚠️ 3.000 M BEZ, ≈96,7 % en el Safe, emisión sin tope hasta desplegar el controlador, sin mercado secundario, dictamen MiCA pendiente |
| Regulación | Licencias, dictámenes, protección de datos | ⚠️ Sin licencias propias (diseño sin custodia y Stripe Connect para comercios); dictámenes pendientes para enero 2027 |
| Equipo | Organigrama, dedicación, contratos | ⚠️ Dependencia de una persona |
| Plan financiero | Cuenta de resultados, tesorería y balance a 5 años | ⚠️ Hay presupuesto e ingresos previstos en el plan I+D; falta el modelo completo |
| Mercado | Tamaño, competidores, por qué ganará BeZhas | ⚠️ Hay datos de mercado RWA y poscuántico en el plan; falta el análisis de competencia |

---

## 6. Banderas rojas que hay que corregir antes de la primera reunión

| # | Problema | Por qué hunde la ronda | Acción |
|---|---|---|---|
| 1 | `*.bezhas.com` caído por facturación de GCP | El inversor abre la web y no carga | Reactivar facturación y añadir alertas de presupuesto |
| 2 | Safe con umbral 1 de 3 que controla el ≈96,7 % de BEZ y el token | Una sola clave puede emitir o mover todo | Umbral 2-de-3 con carteras hardware antes de la ronda |
| 3 | Clave privada con formato real en el historial del repositorio público | Se encuentra con una búsqueda; se lee como negligencia | Tratarla como comprometida, rotar, limpiar historial y hacer privado el repositorio |
| 4 | Contratos nuevos sin auditoría externa | Ningún fondo especializado invierte sin ella | Contratar la auditoría (alcance ya escrito) |
| 5 | `BEZ_COIN_SALE.html` en la raíz del repositorio: dice «Polygon + BNB Chain» (BEZ no existe en BNB), «precio semilla», «al precio más bajo» y «Cumplimiento MiCA» | Afirmación falsa sobre la red, sugiere revalorización y afirma un cumplimiento no dictaminado: riesgo con la CNMV y de credibilidad | Retirarla o corregirla con el abogado; revisar cualquier copia publicada |
| 6 | `BEZHAS_FUNDING_EXPANSION_PLAN.md` propone listar en DEX y «subir el valor del token» | Comunicación incompatible con MiCA y con el mensaje «no especulación» | Archivar en `docs/archivo/` y no usar |
| 7 | Cifras sin fuente en la web (p. ej. ahorro de auditoría del 32 %) | Cualquier cifra sin respaldo resta credibilidad a todas | Revisar toda la web y la documentación pública |
| 8 | Documentos antiguos que hablan de L2 con OP Stack, wBEZ o BEP-20 | Contradicen el estado real | Ya marcados como históricos; asegurar que no se envían |

---

## 7. Sala de datos mínima

1. Presentación para inversores (12-15 diapositivas) y resumen de una página.
2. Plan de negocio y modelo financiero a 5 años (escenarios base, reducido y ampliado).
3. Plan de I+D poscuántico 2027-2029 con presupuesto (ya redactado).
4. Tabla de capitalización antes y después de la ronda; borrador de pacto de socios y hoja de términos.
5. Escrituras, estatutos, cuentas anuales, certificados de estar al corriente.
6. Inventario de productos y su estado (ya redactado), con métricas reales.
7. Informe de auditoría externa de los contratos y plan de corrección.
8. Política de gestión de claves, multisig y runbook de pausa y reversión (ya existe el runbook).
9. Dictamen MiCA sobre BEZ, dictamen sobre la estructura de la ronda, dictamen de protección de datos.
10. Documento sobre el token: oferta, distribución, controlador de emisión, bloqueos, política de tesorería.
11. Contratos y cartas de intención de clientes y pilotos.
12. Equipo, contratos clave y plan de contratación.
13. Factores de riesgo (técnicos, regulatorios, de mercado, de dependencia de personas).
14. Para el crowdfunding: ficha de datos fundamentales de la inversión exigida por la plataforma.

---

## 8. Protección del inversor, fiscalidad y prevención del blanqueo

- **Inversor minorista en crowdfunding:** la plataforma le hace una prueba de conocimientos, le
  avisa si invierte más de 1.000 € o del 5 % de su patrimonio y tiene un periodo de reflexión de
  4 días para desistir. Hay que explicar el riesgo de pérdida total y la falta de liquidez.
- **Deducción fiscal en IRPF:** la Ley 28/2022 de empresas emergentes eleva la deducción por
  invertir en empresas de nueva o reciente creación al **50 %** sobre una base máxima de
  **100.000 € al año** (deducción máxima de 50.000 €). Obtener la **certificación de empresa
  emergente de ENISA** antes de la ronda y comprobar requisitos y redacción vigente en el BOE.
  Es un argumento de venta potente para ángeles españoles.
- **Prevención del blanqueo:** identificación de todos los inversores y del origen de los fondos,
  sobre todo si alguien quiere invertir con criptoactivos (no aceptar aportaciones en cripto a la
  ronda de capital sin un procedimiento revisado).
- **DAC8:** desde 2026 los proveedores de criptoactivos informan a Hacienda de las operaciones;
  relevante si se combina con ventas de BEZ.
- **Comunicaciones:** todo anuncio de la ronda dirigido al público es publicidad de un producto
  de inversión; lo revisa el abogado y, en crowdfunding, lo canaliza la plataforma.

---

## 9. A quién dirigirse

| Tipo | Por qué encaja | Nota |
|---|---|---|
| Fondos especializados en seguridad poscuántica y cripto | Han liderado las rondas comparables | **Castle Island Ventures** lideró Project Eleven y Q.security, pero ya recibió dos correos de BeZhas sin respuesta y el registro dice no volver a escribirle sin orden expresa. Una presentación por un contacto común es la única vía razonable |
| Fondos europeos de ciberseguridad y deep tech | Encaje con el calendario regulatorio europeo 2030 | Buscar los que invierten en semilla y Serie A en España |
| Inversores corporativos (puertos, energía, banca, aseguradoras, salud) | Son también clientes y socios de pilotos | Pueden entrar en el capital y recibir créditos de gas |
| Ángeles de la red española de empresas emergentes | Deducción del 50 % | Buenos para completar el tramo 1 |
| EIC Accelerator | Subvención + capital para deep tech europea | Convocatorias muy competitivas; requiere equipo y tracción |
| Plataformas de crowdfunding autorizadas en España | Tramo 2 | Elegir una con experiencia en tecnología B2B; comparar comisiones |

---

## 10. Calendario hasta abrir la ronda

| Semana | Acción |
|---|---|
| 1-2 | Reactivar GCP; multisig 2-de-3; rotar la clave expuesta y hacer privado el repositorio; retirar `BEZ_COIN_SALE.html` |
| 2-4 | Elegir despacho (valores + MiCA); confirmar sociedad, tabla de capitalización y cuentas; pedir certificación ENISA |
| 3-8 | Contratar y ejecutar la auditoría externa de contratos |
| 4-8 | Modelo financiero a 5 años; métricas reales de Pay y OPERANT; firmar 2-3 cartas de intención |
| 6-10 | Presentación, resumen, sala de datos; hoja de términos con el despacho |
| 8-12 | Primeras reuniones con posibles líderes; constitución de la fundación en paralelo |
| 12-20 | Cierre del tramo 1 con un líder |
| 20-28 | Campaña de crowdfunding (tramo 2) con la valoración ya fijada por el líder |

---

## 11. Preguntas que tiene que responder Yoel antes de seguir

1. ¿Qué sociedad existe hoy, quién tiene el capital y hay inversores o promesas previas (incluida
   la venta directa de BEZ)? ¿Cuánto BEZ se ha vendido ya y a cuántas personas?
2. ¿Qué ingresos reales ha tenido BeZhas en 2026 por producto?
3. ¿Qué parte de los 10-100 M€ se espera de capital, de financiación pública y de token?
4. ¿Qué porcentaje de la empresa está dispuesto a ceder en 2027?
5. ¿Quién más entra en el equipo directivo antes de la ronda (técnico, financiero)?
6. ¿Se mantiene la venta directa de BEZ durante la ronda? (recomendación: pausarla hasta el dictamen)
7. ¿Hay alguna deuda pendiente con proveedores, Hacienda o la Seguridad Social?

---

## 12. Fuentes

Crowdfunding y folleto:
- European Digital Finance Association pide subir el tope del crowdfunding a 12 M€: https://www.crowdfundinsider.com/?p=260943
- Eurocrowd, crítica a esa subida: https://eurocrowd.org/ecsprs-e12m-threshold-push-a-solution-in-search-of-a-problem/
- LenderKit, sobre el tope de 5 M€ y la propuesta de 12 M€: https://lenderkit.com/blog/why-raising-the-eu-crowdfunding-cap-to-e12m-could-reshape-europes-private-capital-markets/
- Cuatrecasas, cambios del Listing Act al Reglamento de Folletos: https://www.cuatrecasas.com/en/spain/capital-markets/art/listing-act-changes-prospectus-regulation
- Cuatrecasas, anteproyecto ómnibus de mercados de capitales en España: https://www.cuatrecasas.com/en/spain/corporate/art/omnibus-draft-bill-capital-markets
- Pérez-Llorca, Listing Act: https://perezllorca.com/wp-content/uploads/2024/11/Legal-Briefing-Approval-of-the-Listing-Act.pdf
- CNMV, folletos simplificados y excepciones: https://www.cnmv.es/portal/sistemas-multilaterales-negociacion/Regulacion

MiCA:
- ESMA, artículo 4 de MiCA: https://www.esma.europa.eu/publications-and-data/interactive-single-rulebook/mica/article-4-offers-public-crypto-assets-other
- ESMA, Q&A 2671: https://www.esma.europa.eu/publications-data/questions-answers/2671
- A&O Shearman, white paper frente a folleto: https://www.aoshearman.com/en/insights/micar-under-the-microscopepart-8-white-paper-vs-prospectus
- Banco de Letonia, clasificación de criptoactivos: https://bank.lv/en/operational-areas/licensing/crypto-asset/classification-of-crypto-assets

Comparables:
- Project Eleven, Serie A: https://www.securityweek.com/project-eleven-raises-20-million-for-post-quantum-security/
- QIZ Security, semilla: https://siliconangle.com/2026/07/09/qiz-security-raises-17m-seed-round-post-quantum-readiness-platform/
- Q.security, semilla: https://www.channelinsider.com/news-and-trends/qsecurity-launch-post-quantum-cryptography/
- QuSecure, Serie A: https://www.securityweek.com/qusecure-banks-28m-series-a-for-post-quantum-cryptography-tech/amp/
- PQShield, Serie B: https://techcrunch.com/2024/06/20/pqshield-secures-37m-more-for-quantum-resistant-cryptography

Fiscalidad:
- La Moncloa, ventajas de la Ley de startups: https://www.lamoncloa.gob.es/serviciosdeprensa/notasprensa/transformacion-digital-y-funcion-publica/Paginas/2024/ley-startup-emprendimiento.aspx
- Osborne Clarke, deducciones por inversión en nuevas empresas: https://www.osborneclarke.com/es/insights/deducciones-fiscales-que-preve-la-legislacion-espanola-por-inversion-en-nuevas-empresas-y
- Deloitte, Ley 28/2022: https://www2.deloitte.com/content/dam/Deloitte/es/Documents/fiscal/deloitte-es-ley-28-2022-de-21-de-diciembre-de-fomento-del-ecosistema-de-las-empresas-emergentes.pdf

Internas: `BEZ_COIN_SALE.html`, `BEZHAS_FUNDING_EXPANSION_PLAN.md`, `MEMO_ESTRUCTURA_MICA_EXENTA.md`,
`docs/arquitectura-blockchain/FASE0_CONTENCION.md` a `FASE5_PRODUCCION.md`.

**Advertencias:** el umbral español de folleto (8 o 12 M€) y una posible subida del tope del
crowdfunding no están confirmados en fuentes oficiales; varias cifras de comparables vienen de
prensa especializada. Confirmarlas antes de usarlas en un documento para inversores.

> Este documento cita problemas de seguridad abiertos y el repositorio de GitHub es público:
> no subirlo mientras lo sea.
