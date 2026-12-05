# ADR-005 · Política de puentes

- **Estado:** propuesto en la fase 4 (2026-12-05). Pendiente de que Yoel lo acepte.
- **Relacionados:** ADR-003 (red y token), ADR-004 (destino de la L2 2708).

## Contexto

BEZ-Coin opera solo en Polygon (137). Sin embargo, el repositorio arrastraba una capa de puentes que no
respondía a ningún caso real:

- `api/routes/gateway.js` aceptaba `POST /bridge/initiate`. Anotaba el traspaso como `initiated` sin que
  existiera ningún puente desplegado. Además, `GET /bridge/fees` devolvía tarifas y tiempos inventados.
- `GET /bridge/status/:id` no comprobaba de quién era el traspaso: cualquier credencial con scope `bridge`
  podía leer el traspaso de otra persona.
- `api/services/bridge-manager.js` (solo lo carga `api/server.js`, que no es el punto de entrada de producción)
  definía rutas hacia la L2 y hacia BNB Chain. En BNB Chain no hay contrato BEZ.
- La web pública anunciaba puentes con Ethereum y Solana.

Los puentes son el componente más atacado de la infraestructura entre cadenas. Un puente con BEZ añade una
segunda representación del token cuya garantía depende de quien controle el puente.

## Decisión

1. **Por defecto no hay puente.** `api/config/bridge-policy.js` define `PUENTES_APROBADOS = []`.
2. Una ruta solo existe si su entrada cumple las cinco piezas, y `validarPuente()` lo comprueba al arrancar:

   | Pieza | Mínimo exigido |
   |---|---|
   | Caso de negocio | Motivo concreto (cliente o requisito regulatorio), quién lo aprueba y fecha |
   | Modelo de confianza | `canonico`, `validadores` (umbral ≥ 2 de N), `optimista` o `zk`, con informe de auditoría |
   | Límites | Máximo por transferencia ≤ máximo por 24 h, en unidades base como texto (sin pérdida de precisión) |
   | Pausa | Guardián con dirección y pausa en ≤ 60 minutos |
   | Salida | Procedimiento escrito y plazo máximo en días para recuperar fondos |

3. **API.**
   - Sin ruta aprobada, `initiate` y `fees` responden 409 `BRIDGE_NO_APROBADO` y no escriben nada.
   - Con ruta aprobada, la API exige que quien llama sea titular del `sender` y aplica los límites (422).
   - `status` solo devuelve traspasos propios.
4. **Comunicación.** La web y la base de conocimiento dicen que no hay ningún puente activo.

## Consecuencias

- El puente a BNB Chain que mencionaba `CLAUDE.md` ya no es «pendiente» por defecto. Solo se abriría con un
  caso de negocio aprobado según esta política.
- Los contratos de puente del repositorio (`BeZhasBridgeL2`, `BEZPolygonBridge`, `WrappedBEZ`,
  `BeZhasL1Bridge`) quedan como código no desplegable sin auditoría y sin una entrada aprobada.
- Retirar `api/server.js`, `bridge-manager.js` y `BridgePortal` es limpieza pendiente (no bloquea): hoy no
  están en el camino de producción.

## Condiciones para revisar

Un cliente que liquide en otra red por contrato, o un requisito regulatorio que no pueda cumplirse en
Polygon, con el coste total del puente (auditoría, operación, seguro) frente a la alternativa.
