# Fase 4 — Interoperabilidad y tokenomics

Fecha: 2026-12-05. Rama `feat/fase0-contencion`. Commit local; sin push, sin despliegues y sin transacciones.
Cadena: solo lectura en Polygon (137), bloque 98508079.
Fases anteriores: `FASE0_CONTENCION.md` … `FASE3_INTEGRACIONES.md`.
Documentos de esta fase:
- `docs/adr/ADR-005-politica-de-puentes.md`
- `FASE4_REVISION_LEGAL.md`
- `onchain/tokenomics-98508079.json`

> El repositorio de GitHub es **público** (F0-10). No subir estos documentos mientras lo sea.

## Estado por punto de la fase

| Punto | Estado | Dónde |
|---|---|---|
| Sin puente por defecto | HECHO: política vacía y validada al arrancar | `api/config/bridge-policy.js`, ADR-005 |
| Caso de negocio, confianza, límites, pausa y salida por puente | HECHO: una entrada sin las cinco piezas no carga | `validarPuente()` |
| API de puentes honesta | HECHO: `initiate` y `fees` responden 409 sin ruta; límites 422 con ruta; `status` solo de los traspasos propios | `api/routes/gateway.js` |
| Oferta y roles en cadena | VERIFICADO (abajo) | `onchain/tokenomics-98508079.json` |
| Emisión | Sin tope en el token; controlador escrito en F2 con topes fijados el 2026-12-05 (sin desplegar) | ADR-003, `BEZEmissionController` |
| Liquidez | VERIFICADO: no hay liquidez real | idem |
| Escenarios de estrés | HECHO: modelo puro con pruebas y script de solo lectura | `api/services/tokenomics/stress.js`, `api/scripts/tokenomics-stress.js` |
| Revisión legal (MiCA/CASP, DAC8, RGPD, PSD2, travel rule, DORA, NIS2, eIDAS 2, Data Act, RWA) | HECHA como mapa de exposición; conclusiones PENDIENTES de abogado | `FASE4_REVISION_LEGAL.md` |

## Interoperabilidad

### Qué había (VERIFICADO 2026-12-05)

- **`POST /api/gateway/v1/bridge/initiate`** (producción) guardaba el traspaso como `initiated` aunque no existe ningún puente desplegado: la operación quedaba registrada sin que nada la ejecutase.
- **`GET /bridge/fees`** devolvía tarifas y tiempos fijos en el código.
- **`GET /bridge/status/:id`** dejaba a cualquier credencial con scope `bridge` leer el traspaso de otra persona.
- **La web pública** anunciaba puentes con Ethereum y Solana.
- **La documentación** describía rutas L2 ↔ Polygon, BNB y Ethereum.
- **La base de conocimiento del chat** decía que BEZ «se usa para gas fees», lo que contradice que el gas se paga en POL.

### Cambio

- **Política vacía.** `api/config/bridge-policy.js` define `PUENTES_APROBADOS = []`. Cada entrada debe incluir:
  - caso de negocio aprobado y fechado;
  - modelo de confianza (canónico, validadores con umbral ≥ 2, optimista o ZK) con auditoría;
  - límites por transferencia y por 24 h como enteros en texto;
  - guardián que pause en ≤ 60 min;
  - salida con plazo.
- **Gateway.**
  - Sin ruta: 409 `BRIDGE_NO_APROBADO` y nada se escribe.
  - Con ruta: exige titularidad del `sender`, importe como texto con ≤ 18 decimales, y aplica el límite por transferencia y la suma de 24 h (suma e inserción en una transacción con candado por ruta; corregido en la revisión: antes dos peticiones simultáneas podían superar el límite).
  - `status` comprueba que el remitente o el destinatario sean del llamante.
- **Textos públicos.**
  - Landing `/bridges`: «sin rutas activas, solo Polygon».
  - Documentación `puentes-cross-chain.md` reescrita con la política y las respuestas de la API.
  - Base de conocimiento: «opera solo en Polygon, sin ningún puente activo, gas en POL».

## Tokenomics en cadena (VERIFICADO, Polygon, bloque 98508079)

| Dato | Valor |
|---|---|
| Oferta total | 3.000.000.000 BEZ (igual que la inicial: no hay quema neta) |
| `owner` (puede acuñar sin tope y pausar) | Safe 0x3EfC…e8a3, umbral 1 de 3 (F0) |
| Safe | 2.899.999.999,99… BEZ · **96,67 %** |
| Hot Wallet 0x52Df…044E | 100.000.000 BEZ · **3,33 %** |
| «Treasury DAO» 0x89c2…9b12 (es una EOA, F1) | 0 BEZ |
| RWAFactory (las dos) | 0 BEZ |
| Resto (polvo) | 0,0001 % |
| Concentración (HHI, 0–10.000) | **9.356**: un solo titular efectivo |
| Pool QuickSwap V2 BEZ/USDC 0x4edc…45A9 | 0,000001 USDC y 3,65·10⁻⁸ BEZ: **solo polvo** |
| Otros pools (QuickSwap V2 con WPOL, USDC.e, USDT o WETH; Uniswap V3 al 0,05/0,3/1 %) | no existen |
| Precio de venta | 0,0075 USD, **administrado** (`config/bez-price.js`), no de mercado |

El precio marginal del pool de polvo sale a 27,39 USD/BEZ: unas 3.650 veces el precio administrado.
`bezMarketWatcher` ya lo descarta por estar bajo su mínimo de 5.000 USD de liquidez. Ningún cálculo de cobro
lee el pool.

## Escenarios de estrés

Calculados con `node scripts/tokenomics-stress.js`, de solo lectura. Suposiciones:

- Precio administrado: 0,0075 USD.
- Ventas FIAT de 10.000 USD/mes. Es una cifra ESTIMADA de ejemplo: no hay dato real de clientes, que sigue PENDIENTE.

| Id | Escenario | Resultado | Lectura |
|---|---|---|---|
| E1 | La Hot Wallet vende sus 100 M BEZ en el pool actual | Obtiene 0 USD; el precio cae un 100 % | No hay mercado secundario: quien recibe BEZ no puede venderlo |
| E2 | Liquidez para que vender 1 M BEZ (7.500 USD) no mueva el precio más del 10 % | ≈ 18,5 M BEZ + 138.651 USDC (≈ 277.000 USD en total) | Hoy hay 0,000001 USDC. El umbral de 5.000 USD del vigilante de precio es bajo: un pool de 5.000 USD se mueve un 10 % con unos 130 USD |
| E3 | Una firma del Safe acuña una cantidad igual a la oferta | Dilución del 50 % para todos los demás | Con umbral 1 de 3 basta una clave comprometida (F0-2) |
| E4 | Emisión máxima en 30 días con `BEZEmissionController` | Tope de 30 M BEZ: dilución del 0,99 % por ventana; acumulado 300 M (9,09 %) | Solo cuando el controlador sea el `owner`. Hoy el Safe puede emitir sin tope |
| E5 | Meses que la Hot Wallet cubre la entrega de BEZ comprado con FIAT | 75 meses con 10.000 USD/mes | No es el cuello de botella; sí lo es la legalidad de la venta (L1, L2) |
| E6 | Quema anual si se ejecutase el 1 % de comisión | 160.000 BEZ/año = 0,0053 % de la oferta | Irrelevante frente a la emisión discrecional. Hoy no se quema nada (F2) |

### Comunicación corregida

La web pública anunciaba rendimientos sin respaldo:

- `/financial`: APR del 8,2 % y 12,4 %, APY del 14,2 % y 42,6 %, en un «pool BEZ-USDT» que no existe.
- `/token`: hasta el 25,5 % APY, con retornos en dólares calculados a 0,10 USD/BEZ, un precio antiguo.
- `/validators`: hasta el 24,6 % APR «efectivo».
- La frase «modelo económico auditado».

Los contratos de staking y farming desplegados tienen 0 BEZ (F2). Ahora todas esas cifras dicen «No activo»
y los textos dicen que no hay rendimiento garantizado. Bajo MiCA, una comunicación comercial con
rendimientos que no existen es el riesgo más inmediato (ver revisión legal).

## Pruebas (VERIFICADO 2026-12-05)

| Prueba | Resultado |
|---|---|
| `cd api && pnpm run test:unit` | 220 suites, **2949 pasan**, 118 saltadas, 0 fallan |
| `config/bridge-policy.test.js`: sin puente por defecto; 10 casos de ataque o fallo (sin caso de negocio, multisig de 1, modelo desconocido, sin auditoría, límites incoherentes o como número, pausa sin guardián o lenta, sin salida, misma cadena) y duplicados | 13 pasan |
| `routes/gateway-bridge-policy.test.js`: 409 sin escritura; importe numérico o con más de 18 decimales; límite por transferencia y de 24 h; lectura de un traspaso ajeno (403) | 7 pasan |
| `services/tokenomics/stress.test.js`: fórmula V2 con comisión, pool vacío, profundidad exacta al 10 %, HHI, dilución y escenarios con el pool real | 11 pasan |
| `routes/gateway.test.js`: `fees` sin puente da 409 y no devuelve tarifa | pasa |
| `routes/public-chat.test.js`: «solo Polygon», «ningún puente activo» y sin «gas fees» | 13 pasan |
| `control-center/frontend`: `pnpm test` y `tsc --noEmit` | 234 pasan · 0 errores |
| `scripts/tokenomics-stress.js` contra Polygon | foto y escenarios guardados en `onchain/tokenomics-98508079.json` |
| Segunda pasada con el tope fijado (2026-12-05) | `onchain/tokenomics-98534628.json`: E4 = 0,99 % por ventana |

## No verificado

- **Precio y volumen reales:** no hay ventas FIAT medidas. E5 y E6 usan 10.000 USD/mes como ejemplo.
- **Calificación jurídica** de BEZ, de la bóveda de claves y de las fracciones RWA: PENDIENTE de abogado. El dictamen MiFID II citado en `CLAUDE.md` no está en el repositorio.
- **Contratos de staking y farming:** no se ha comprobado si su `owner` podría activarlos con otros parámetros.
- **Código de puentes no expuesto:** no se ha retirado. `api/server.js`, `bridge-manager.js`, `BridgePortal.tsx` y `app/dashboard/bridge` siguen en el repo, fuera del camino de producción. `docs/api-reference.md` del portal aún menciona `/bridge/initiate` sin el 409.
- **Script en bloque histórico:** con `--bloque` falla contra el nodo público, que no sirve estado de bloques pasados. Se ejecutó sobre el último bloque.

## Riesgos abiertos

| Id | Riesgo | Responsable | Fecha |
|---|---|---|---|
| F4-1 | Venta de BEZ por FIAT sin libro blanco MiCA ni exención documentada | Yoel + despacho | decisión inmediata (L2); dictamen 2027-01-31 |
| F4-2 | La bóveda de claves FIAT-first puede ser custodia de criptoactivos (CASP) | Yoel + despacho | 2027-01-31 |
| F4-3 | BEZ no tiene mercado secundario: quien lo recibe no puede venderlo (E1) | Yoel | antes de comunicar BEZ como medio de pago a terceros |
| F4-4 | Una sola clave del Safe acuña sin límite (E3) | Yoel | depende de F0-2 (umbral ≥ 2) y del tope de E4 |
| F4-5 | Umbral de liquidez del vigilante de precio en 5.000 USD: manipulable con unos 130 USD | Yoel | subirlo antes de publicar un precio de mercado |
| F4-6 | Quedan comunicaciones con cifras sin fuente (p. ej. «Ahorro de auditoría ~32 %» en `/token`) | Yoel | 2027-01-15 (L4) |
| F4-7 | El código de puentes no expuesto puede volver a montarse por error | Yoel | limpieza 2027-01-31 |

## Coste

0 €. Lecturas `eth_call` en un nodo público. El escenario E2 cifra en unos 277.000 USD la liquidez para un
mercado mínimo. Es ESTIMADO, y no se propone gastarlo antes del dictamen legal.

## Requiere aprobación

1. Commit local de la fase 4.
2. ~~Aceptar ADR-005~~ Aceptado por Yoel el 2026-12-05; `CLAUDE.md` actualizado.
3. Decisión L2 de la revisión legal: pausar o limitar la venta pública de BEZ por FIAT hasta tener el dictamen.
4. Encargar el dictamen jurídico (L1, L3). Es una comunicación externa.
5. ~~Topes de `BEZEmissionController`~~ Fijados el 2026-12-05 (ADR-003). Falta elegir el guardián.
6. Pasar a la fase 5.
