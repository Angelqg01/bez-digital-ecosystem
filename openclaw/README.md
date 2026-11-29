# `openclaw/` — orquestador multi-LLM interno de BeZhas

> **No confundir con la plataforma OpenClaw** (el Gateway/agente que se instala con
> `npm i -g openclaw` y que usa la propietaria como asistente). Esta carpeta es código
> **propio de BeZhas** en Python que decide qué modelo responde a cada petición de la
> plataforma. Comparten nombre por historia, no por código.
>
> El único punto de contacto es `package.json`, que declara la dependencia `openclaw`
> (la plataforma) para arrancar un Gateway desde esta carpeta (`pnpm start`). Los ficheros
> `.py` no la importan ni la necesitan.

## Qué hay aquí

| Fichero | Qué hace |
|---|---|
| `orchestrator.py` | Punto de entrada. Encadena gatekeeper → caché → router → Ollama → motor. |
| `aegis_gatekeeper.py` | Filtro previo por reglas (≈1 ms, sin modelos): `safe`, `suspicious` (solo modelo local) o `block`. |
| `response_cache.py` | Caché de respuestas con TTL en memoria; semántica con ChromaDB si está instalado. |
| `router.py` | Elige modelo (Claude, GPT-4o, DeepSeek, Ollama) por tipo de tarea, coste y disponibilidad, con cadena de reserva. |
| `ollama_lifecycle.py` | Decide cuándo cargar o descargar el modelo local (no lo carga él). |
| `openclaw_engine.py` | Llamadas a los proveedores, cuantización local, circuit breaker y reserva. |
| `openclaw_scheduler.py` | Tareas comerciales programadas (prospección por la mañana, respuestas por la noche). |
| `channels/` | Canales JS (Telegram) y aprobación humana (HITL). |
| `skills/` | Prompts de los agentes comerciales (growth, SDR, deal-bridge, solutions engineer). |
| `test_orchestrator.py`, `test_scheduler.py` | Tests con `unittest`: `python3 test_orchestrator.py`. |

`docker-compose.yml` levanta el motor (con GPU), Redis y nginx.

## Fronteras con otras piezas que se llaman parecido

| Pieza | Dónde | Qué es | Relación con esta carpeta |
|---|---|---|---|
| **Aegis Gatekeeper** | `openclaw/aegis_gatekeeper.py` | Reglas rápidas antes de gastar tokens | Parte de este orquestador |
| **Aegis AI** | `aegis/` (Python, `AEGIS_API_URL`, puerto 8001) | Motor de detección de fraude y agentes por departamento | Servicio aparte; el API lo llama desde `api/services/aegisService.js` |
| **Aegis on-chain** | `AegisSecurityProvider.sol`, `api/services/aegisOnChain.js` | Registro en cadena de las decisiones de Aegis | Sin relación directa |
| **OPERANT** | `business-ops` + `operant-postgres` | Operaciones de negocio, con base de datos separada (RLS) | Sin relación directa |
| **Config OpenClaw (JS)** | `integrations/sync-openclaw/lib/` | Librería de configuración compartida | Configura este orquestador; ver CLAUDE.md |
| **Plataforma OpenClaw** | fuera del repo | Gateway/asistente de la propietaria | Solo la dependencia de `package.json` |

## Notas

- `response_cache.py` se borró por error en `d7c47fad` (2026-07-31, un commit de seguridad
  del API sin relación) y `orchestrator.py` dejó de importar. Se restauró el 2026-11-29.
- No se ha renombrado la carpeta porque `CLAUDE.md`, la guía de despliegue y el estado del
  control-center la citan por su ruta. Si se renombra, hay que actualizar esas referencias
  y el `docker-compose.yml`.
