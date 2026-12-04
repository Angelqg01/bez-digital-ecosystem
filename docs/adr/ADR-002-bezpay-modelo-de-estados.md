# ADR-002 · Modelo de estados de los pagos de BEZ-Pay

- **Estado:** aceptada (2026-12-04). Implementada en `api/services/bezpay/stateMachine.js`.

## Contexto

Las notificaciones de los proveedores llegan duplicadas, tarde y fuera de orden, y una llamada puede agotar el
tiempo sin saber si el cargo se creó. Un modelo que copie los estados de Stripe ataría el núcleo a un proveedor y
no distinguiría «falló» de «no sabemos».

## Decisión

Un solo modelo normalizado para la intención de pago (y sus intentos):

```
created → requires_action → processing → authorized → succeeded → partially_refunded → refunded
                                                          ↘ disputed ↗ (ganada: vuelve a succeeded)
cualquier estado previo al cobro → failed | cancelled | expired | unknown
unknown → cualquier estado previo al cobro o succeeded
```

- **Transiciones permitidas y nada más.** `decide(from, to)` devuelve `noop`, `apply` o `reject`. Un webhook con
  una transición no prevista se ignora (ya está guardado un estado más avanzado); una orden de la API con una
  transición no prevista da 409.
- **`unknown` es un estado de pleno derecho.** Se entra por timeout o respuesta inconclusa. Sólo sale por una
  consulta autenticada al proveedor (`refresh` o el barrido de pagos atascados). Nunca pasa solo a `failed` ni
  justifica crear otro cargo.
- **Terminales:** `failed`, `cancelled`, `expired`, `refunded`. **Cobrado confirmado:** `succeeded`,
  `partially_refunded`, `refunded`, `disputed`.
- **No se cree al webhook.** Un evento de pago del proveedor dispara la consulta del pago al proveedor, y el estado
  sale de esa respuesta, nunca del cuerpo del evento.
- Cada transición aplicada se registra en el libro (`ledger.recordTransition`) y en el buzón de eventos del
  comercio (`events.recordPaymentTransition`) dentro de la misma transacción.

Las devoluciones siguen su propio ciclo (`pending_approval → requested → pending → succeeded | failed`, `rejected`, y
`unknown` con la misma regla que los pagos), con doble aprobación por encima de `BEZPAY_REFUND_APPROVAL_THRESHOLD_MINOR`.

## Consecuencias

- Reprocesar webhooks o barridos es seguro: el resultado converge al mismo estado.
- El panel y los webhooks salientes muestran `unknown` como «Sin confirmar» en lugar de inventar un resultado.
- Añadir un proveedor exige traducir sus estados a este modelo dentro de su adaptador.
