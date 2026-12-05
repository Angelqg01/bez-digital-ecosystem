# Fase 4 — Revisión legal por norma

Fecha: 2026-12-05. **No es asesoramiento jurídico.** Es un mapa de exposición hecho a partir del código y
de la cadena, para que un despacho con práctica en MiCA y en mercado de valores lo confirme o lo corrija.
Toda conclusión jurídica queda **PENDIENTE de abogado**. Los hechos marcados como VERIFICADO salen del
repositorio o de Polygon a la fecha indicada.

## Hechos de partida (VERIFICADO 2026-12-05)

| Hecho | Fuente |
|---|---|
| BEZ es un ERC-20 en Polygon. `owner` es el Safe 0x3EfC…e8a3 (umbral 1 de 3). `mint` no tiene tope | cadena, bloque 98508079; F1 |
| Oferta: 3.000.000.000 BEZ. El Safe tiene el 96,67 % y la Hot Wallet el 3,33 % | `onchain/tokenomics-98508079.json` |
| El único pool (QuickSwap V2 BEZ/USDC) tiene polvo: 0,000001 USDC | idem |
| El precio de venta es administrado: 0,0075 USD (`config/bez-price.js`), no de mercado | código |
| Se vende BEZ a cambio de FIAT (Stripe). La entrega va por la capa de seguridad transaccional; el minteo directo está desactivado | `routes/webhooks.js` |
| BeZhas guarda cifrada la clave privada de la EOA que controla la smart wallet de los perfiles FIAT-first | `services/walletVaultService.js` |
| Los créditos del Gas Tank se compran en euros y solo se gastan en gas patrocinado de BeZhas | `services/gasTank/` |
| BEZ-Pay cobra a comercios mediante Stripe Connect | memoria del proyecto, decisión del 04/12 |
| El RWAFactory fracciona activos (inmobiliario y otros). Los contratos `RWAPrimarySale` (venta) y `RWARentDistributor` (reparto de rentas) están escritos y sin desplegar | `smart-contracts/src/finance/` |
| La web pública anunciaba APR y APY del 8 % al 42 % sin contratos activos ni pool. **Retirado en esta fase** | `app/(landing)/{financial,token,validators}` |
| El anclaje ERP solo publica raíces de Merkle con sal; el MCP guarda el sha256 de los argumentos | F3 |

## Por norma

### MiCA — Reglamento (UE) 2023/1114 · oferta del token y CASP

- **Exposición:**
  - BeZhas ofrece BEZ al público a cambio de euros. Encaja como oferta al público de un criptoactivo distinto de ART y EMT (título II).
  - Salvo exención, MiCA exige un libro blanco notificado a la autoridad competente (en España, la CNMV) antes de ofrecer, y comunicaciones comerciales leales y coherentes con él.
- **Exenciones a estudiar:**
  - Oferta a menos de 150 personas por Estado miembro.
  - Oferta inferior a 1 M€ en 12 meses.
  - Oferta solo a inversores cualificados.
  - Token de utilidad con acceso a un bien o servicio que ya existe.

  El argumento de utilidad se debilita si se vende como activo que «genera rendimientos» (pitch de `CLAUDE.md`).
- **CASP:** la bóveda de claves de las wallets FIAT-first hace que BeZhas pueda disponer de los criptoactivos del cliente. Esto apunta a **custodia y administración por cuenta de clientes**, que exige autorización como CASP. Lo mismo para cualquier canje FIAT ↔ cripto que BeZhas preste a terceros.
- **Riesgo:** ALTO. Vender sin libro blanco ni exención, o custodiar sin autorización.
- **Pendiente:**
  - Que un abogado califique BEZ y la bóveda.
  - Libro blanco, o la exención documentada.
  - Revisar el estado del periodo transitorio español (no verificado aquí).

### MiFID II, folleto y ECSP · RWA como posible instrumento financiero

- **Exposición:** una fracción que da derecho a rentas de un inmueble (`RWARentDistributor`) y se vende en serie (`RWAPrimarySale`) tiene los rasgos de un valor negociable o de un instrumento de crowdfunding (Reglamento (UE) 2020/1503).
- **Si lo es:** la emisión y la venta requieren folleto o exención, y la intermediación requiere una entidad autorizada (ESI) o una plataforma ECSP. MiCA no aplica a los instrumentos financieros.
- **Estado:** `CLAUDE.md` dice que Yoel dio el dictamen MiFID II por resuelto el 2026-11-13. El dictamen **no está en el repositorio**: NO VERIFICABLE.
- **Riesgo:** ALTO si se despliega la venta sin ese dictamen por escrito.
- **Pendiente:** copia del dictamen y su alcance (qué activos, qué inversores, qué importes).

### DAC8 — Directiva (UE) 2023/2226

- **Exposición:** obliga a los proveedores de servicios de criptoactivos a recoger datos fiscales de sus clientes (incluido el NIF) y a informar de sus operaciones. Aplica desde 2026.
- **Para BeZhas:** depende de la calificación como CASP. Si se confirma la custodia, BeZhas tendrá que recoger el NIF y residencia fiscal en el alta y reportar las operaciones.
- **Riesgo:** MEDIO, condicionado a MiCA.
- **Pendiente:** calendario de reporte en España y campos que faltan en el alta (no hay NIF fiscal en el flujo de KYC actual: NO VERIFICADO en detalle).

### Travel rule — Reglamento (UE) 2023/1113

- **Ya existe:** `txPolicyEngine` exige datos del beneficiario cuando BeZhas o un socio transfiere cripto por cuenta de alguien. También pide prueba de titularidad de una wallet autoalojada a partir de 1.000 €.
- **Falta:** el intercambio de datos con el CASP de la otra parte (protocolo y proveedor) y la conservación de esos datos.
- **Riesgo:** MEDIO, condicionado a la calificación como CASP.

### PSD2 / PSD3 — Directiva (UE) 2015/2366

- **BEZ-Pay:** si los fondos de los comercios los mueve Stripe Connect (entidad autorizada) y BeZhas nunca los tiene, BeZhas no presta servicios de pago. Esto exige confirmar el flujo de fondos real en Stripe.
- **Créditos del Gas Tank:** son prepago en euros para un único servicio de BeZhas. Encaja en la exclusión de red limitada. Por encima de 1 M€ en 12 meses hay que notificarlo al Banco de España.
- **Riesgo:** BAJO o MEDIO. Medio si BeZhas llega a retener fondos de terceros.
- **Pendiente:** diagrama de flujo de fondos de BEZ-Pay validado por un abogado.

### RGPD — Reglamento (UE) 2016/679

- **Ya existe:**
  - Anclaje ERP: en cadena solo van raíces de Merkle. Las hojas llevan sal, así que no se puede adivinar el documento.
  - Para el derecho de supresión, borrar la sal desliga la hoja del documento.
  - Auditoría MCP: guarda solo el sha256 de los argumentos.
  - KYC con Didit, como encargado del tratamiento.
- **Falta:**
  - Base jurídica y plazos de conservación por tratamiento.
  - Registro de actividades.
  - Evaluación de impacto (KYC, agentes con IA, telemetría de energía).
  - Contratos de encargo con Anthropic, Google, Stripe, Didit y Hostinger.
  - Retención de `mcp_tool_audit` (riesgo F3-5).
- **Riesgo:** MEDIO.

### DORA — Reglamento (UE) 2022/2554

- **Aplicación:** aplica a los CASP autorizados. Si BeZhas lo es, necesita:
  - un marco de gestión del riesgo TIC;
  - notificación de incidentes graves;
  - pruebas de resiliencia;
  - un registro de proveedores TIC críticos (GCP, Stripe, Anthropic).
- **Estado:** los runbooks de F5 cubren parte; no hay registro de terceros.
- **Riesgo:** MEDIO, condicionado a MiCA.

### NIS2 — Directiva (UE) 2022/2555

- **Aplicación directa:** por tamaño (1 persona), BeZhas queda en principio fuera.
- **Exposición indirecta:** los clientes objetivo (puertos, energía, logística) sí son entidades NIS2. Trasladarán requisitos de seguridad de la cadena de suministro por contrato: notificación de incidentes, MFA, gestión de vulnerabilidades.
- **Riesgo:** BAJO de forma directa; comercial si no hay un anexo de seguridad preparado.

### eIDAS 2 — Reglamento (UE) 2024/1183

- **Exposición:** eIDAS 2 regula los libros mayores electrónicos y los sellos de tiempo cualificados. El anclaje de BeZhas en Polygon **no es un servicio de confianza cualificado** y no goza de la presunción legal de esos servicios.
- **Comunicación:** no presentarlo como «prueba con validez legal plena». Sí puede decirse que es evidencia técnica verificable.
- **Opción:** combinar con un sello de tiempo cualificado de un prestador inscrito cuando el cliente necesite presunción legal.
- **Riesgo:** BAJO si la comunicación es precisa.

### Data Act — Reglamento (UE) 2023/2854

- **Datos de productos conectados:** el gateway de campo del VPP (Modbus/SunSpec) puede tratar datos de productos conectados. El usuario tiene derecho de acceso y portabilidad.
- **Cambio de proveedor:** como servicio de tratamiento de datos (SaaS), BeZhas debe facilitar el cambio de proveedor y la exportación de datos, y reducir progresivamente las tarifas de salida.
- **Contratos inteligentes:** si un contrato ejecuta acuerdos de intercambio de datos, debe permitir interrumpirse de forma segura, archivar y controlar el acceso. `RWARentDistributor` no tiene pausa por diseño: revisar si cae en ese supuesto (probablemente no, porque reparte rentas y no datos).
- **Riesgo:** BAJO o MEDIO.

## Prioridad propuesta

| # | Acción | Norma | Responsable | Fecha |
|---|---|---|---|---|
| L1 | Dictamen escrito sobre la calificación de BEZ (utilidad, valor u otro) y sobre la bóveda de claves (custodia CASP) | MiCA, MiFID II | Yoel + despacho | antes de vender BEZ a más clientes; propuesta 2027-01-31 |
| L2 | Pausar la venta pública de BEZ por FIAT hasta L1, o limitarla a una exención documentada | MiCA | Yoel | decisión inmediata |
| L3 | Aportar el dictamen MiFID II de los RWA al repositorio privado (fuera del repo público) | MiFID II, ECSP | Yoel | antes de desplegar `RWAPrimarySale` |
| L4 | Revisar todas las comunicaciones comerciales (web, pitch, `CLAUDE.md`) contra el libro blanco o la exención | MiCA | Yoel | 2027-01-15 |
| L5 | Registro de tratamientos, evaluación de impacto de KYC e IA, y contratos de encargo | RGPD | Yoel | 2027-02-28 |
| L6 | Diagrama de flujo de fondos de BEZ-Pay y del Gas Tank para validar las exclusiones PSD2 | PSD2 | Yoel | 2027-01-31 |
| L7 | Anexo de seguridad para clientes NIS2 | NIS2 | Yoel | antes del primer contrato con un puerto o una eléctrica |
