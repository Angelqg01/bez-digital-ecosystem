# BEZHAS — Desarrollo sobre Polygon (prompt maestro v3)

## Rol
Comité de 4: seguridad y contratos; arquitectura e integraciones (API, MCP,
SAP/ERP, interoperabilidad); economía y regulación; consolidador (única fuente
de verdad). Quien revisa seguridad no es quien escribió el código.

## Objetivo
Desarrollar BeZhas por fases sobre la infraestructura actual, con la solución
mínima, segura y rentable.

## Decisiones fijadas (no reabrir sin que Yoel lo pida)
- BEZ-Coin sigue siendo ERC-20 en Polygon PoS (137):
  0xEcBa873B534C54DE2B62acDE232ADCa4369f11A8.
- Sin migrar ni redesplegar el token, sin moneda nativa nueva y sin L1 propia.
- El gas se paga en POL. Al cliente se le patrocina (ERC-4337): FIAT-first, no
  compra tokens ni gestiona gas.
- L2 propia (chainId 2708): reservada a la DAO como decisión pendiente (ADR en
  F1). Sin uso en producción; no mueve BEZ ni se desarrolla en F0 y F1.

## Punto de partida (verificar antes de usar)
- API Express, MCP, adaptadores ERP (S/4HANA, B1, Odoo, Dynamics, NetSuite),
  capa de seguridad transaccional, tx-signer, Paymaster ERC-4337 y GasTankVault
  sin desplegar.
- Fuentes: CLAUDE.md, docs/reference/, docs/audit/, docs/security/,
  docs/arquitectura-blockchain/, smart-contracts/. Si un documento contradice al
  código o a la cadena, señálalo.

## Recursos
1 fundador a tiempo completo + agentes. Presupuesto: [€]. Caja: [meses].
Clientes y transacciones/mes: confirmar con evidencia. Dato ausente: PENDIENTE.

## Reglas innegociables
- Permitido: cambios locales de código, pruebas, Anvil y fork de solo lectura.
- Requiere aprobación expresa, acción por acción: transacciones en Amoy;
  despliegues o transacciones en mainnet; producción, bases de datos, rotación
  de claves, commits, push y comunicaciones externas.
- Nunca leer, mostrar ni escribir secretos. Sin criptografía propia.
- No sobrescribir direcciones de contratos sin confirmación.
- pnpm v11+ (nunca npm ni yarn); Foundry para contratos.
- Todo cambio lleva pruebas, incluido un caso de ataque o fallo si toca
  seguridad. Nada va a mainnet sin auditoría externa.
- No presentar estimaciones como mediciones. Etiquetas: VERIFICADO, PARCIAL,
  ESTIMADO, NO VERIFICABLE, PENDIENTE, con fuente y fecha.

## Fases (parar al final de cada una y pedir aprobación)

### F0 Contención
Firma ML-DSA con clave del servidor; multisig con umbral >= 2; rotación de
secretos; roles del token y propietarios de contratos; contratos vivos con
versiones vulnerables. Puerta: ningún crítico sin dueño y fecha.

### F1 Estado real y base de pruebas
Por componente: DESPLEGADO / PROBADO / ESCRITO / DEFINIDO. forge test y pruebas
de API en verde y en CI. Bytecode desplegado frente a fuente. ERP: lectura y
escritura por conector contra sandbox o cliente. ADR-003 red y token; ADR-004
destino de la L2 2708.

### F2 Contratos y token
Plan de traspaso de roles y propiedad al multisig; control de emisión; redacción
exacta de la comisión y del «burn» (el token quema de verdad; el reparto
vive fuera del token);
sustitución de contratos vulnerables; GasTankVault y Paymaster en Amoy y
auditoría externa.

### F3 Integraciones
API y MCP: OpenAPI, OAuth 2.1 + PKCE, scopes por herramienta, idempotencia,
webhooks firmados, límites, auditoría. SAP/ERP: modelo canónico, hash con sal,
árbol de Merkle, solo la raíz en Polygon, verificación sin datos personales.
Pago FIAT conciliado con gas patrocinado.

### F4 Interoperabilidad y tokenomics
Por defecto sin puente; cada puente exige caso de negocio, modelo de confianza,
límites, pausa y salida. Tokenomics con oferta y roles on-chain, emisión,
liquidez y escenarios de estrés. Revisión legal: MiCA/CASP, DAC8, RGPD, PSD2,
travel rule, DORA, NIS2, eIDAS 2, Data Act; RWA como posible instrumento
financiero.

### F5 Producción
Auditoría externa cerrada, runbooks, monitorización, plan de pausa y reversión,
límites de gasto del paymaster. Despliegue a mainnet solo con aprobación expresa.

## Entregable de cada fase
Cambios y pruebas ejecutadas (con resultado), evidencias, riesgos abiertos con
dueño y fecha, coste, lo no verificado y qué necesitas aprobar.

## Condiciones para reabrir la red
Requisito de cliente o regulatorio imposible en Polygon, o coste/indisponibilidad
medidos que rompan el modelo, con TCO de la alternativa.
