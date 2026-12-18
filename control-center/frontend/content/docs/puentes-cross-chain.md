# Puentes cross-chain

**Hoy no hay ningún puente activo.** BEZ-Coin es un ERC-20 que opera solo en Polygon (chainId 137), en
`0xEcBa873B534C54DE2B62acDE232ADCa4369f11A8`. No existe BEZ en BNB Chain, Ethereum ni otras redes, y la red
BeZhas (2708) no tiene uso en producción.

## Política

Por defecto no hay puente. Una ruta entre redes solo se abre si cumple las cinco condiciones de la política
de puentes (ADR-005):

| Condición | Qué exige |
| --- | --- |
| Caso de negocio | Un cliente o un requisito regulatorio que no pueda resolverse en Polygon, aprobado por escrito |
| Modelo de confianza | Quién puede acuñar o liberar en destino: canónico, validadores con umbral ≥ 2, optimista o ZK, con auditoría externa |
| Límites | Máximo por transferencia y por 24 horas |
| Pausa | Un guardián que pueda pausar en 60 minutos o menos |
| Salida | Procedimiento y plazo para recuperar los fondos si el puente se cierra |

## Qué responde la API

Mientras no haya una ruta aprobada, `POST /api/gateway/v1/bridge/initiate` y `GET /api/gateway/v1/bridge/fees`
responden **409** con `code: "BRIDGE_NO_APROBADO"`. No se registra ninguna operación ni se inventa una tarifa.

```json
{ "error": "No hay ningún puente aprobado para esa ruta. BEZ opera solo en Polygon (137).", "code": "BRIDGE_NO_APROBADO" }
```

Cuando exista una ruta aprobada, la API rechazará con **422** las transferencias que superen sus límites
(`BRIDGE_LIMITE_TRANSFERENCIA`, `BRIDGE_LIMITE_DIARIO`), y solo podrás consultar el estado de tus propios traspasos.

## Contratos de puente en el repositorio

`BeZhasBridgeL2`, `BEZPolygonBridge`, `WrappedBEZ` y `BeZhasL1Bridge` existen como código, pero **no están
desplegados en Polygon ni en ninguna red de producción** y no se han auditado. No los integres.

## Antes de puentear

- [ ] Confirma el `chainId` de origen y destino. Enviar a la red equivocada es, en la práctica, irreversible.
- [ ] Verifica que la dirección de destino existe y es controlable en la red destino. Una dirección de contrato válida en una cadena puede no serlo en otra.
- [ ] Prueba primero con un importe mínimo.
- [ ] Ten en cuenta el tiempo de finalidad: el destino no acredita hasta que el origen es firme.
- [ ] Guarda el identificador de la operación para seguimiento y soporte.

## Riesgos que debes comunicar a tus usuarios

Los puentes son, históricamente, el componente más atacado de la infraestructura cross-chain. Si integras esta funcionalidad:

- No presentes el bridge como instantáneo si depende de finalidad y relay.
- Muestra el estado real de la operación en cada fase, no una barra de progreso ficticia.
- No muestres un `txHash` de destino antes de que exista.
- Advierte de forma visible que la red destino no se puede cambiar una vez iniciada la operación.

## Ver también

- [BEZ-Coin](/docs/bez-coin)
- [Smart contracts y ABIs](/docs/smart-contracts)
- [Referencia de API](/docs/api-reference)
