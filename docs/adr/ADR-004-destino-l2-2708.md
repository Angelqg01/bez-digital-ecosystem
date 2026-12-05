# ADR-004 · Destino de la L2 2708

- **Estado:** propuesta, pendiente de decisión de Yoel.

## Contexto

La L2 2708 tiene código y configuración, sin uso en producción (`docs/reference/ESTADO_REDES_Y_TOKEN.md`).
Su idea es alojar la DAO. `deployments/2708.json` no acredita un despliegue (direcciones repetidas).
Hay además un contrato de gobernanza ya desplegado en Polygon (0x304Fd77f…05F3). No se ha comprobado
ningún nodo en marcha.

## Opciones

| Opción | Efecto |
|---|---|
| A. Archivar | Menos superficie y mantenimiento; la DAO vive en Polygon |
| B. Congelar como reserva | Se conserva el código; sin desarrollo, sin fondos, sin anunciarla |
| C. Operarla para la DAO | Exige secuenciador/validadores, puente para el voto con BEZ, monitorización y auditoría. Coste NO ESTIMADO |

## Propuesta

B, con la DAO en Polygon mientras tanto. Revisar al cerrar la fase 4. Pasar a C solo con un requisito
de gobernanza que Polygon no cubra, presupuesto con TCO y diseño del puente auditado.
