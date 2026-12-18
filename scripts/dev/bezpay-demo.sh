#!/usr/bin/env bash
# ============================================================================
# Cuenta demo de desarrollo de BeZhas (BEZ-Pay Fase 6) — SOLO contra la API LOCAL.
# ============================================================================
# Una sola cuenta fija (dev-demo@example.test, rol admin, plan enterprise_vip) dueña de la organización
# «BeZhas Demo Dev», con BEZ-Pay sobre el proveedor simulado y datos de ejemplo, para ver la app desde dentro.
#
#   scripts/dev/bezpay-demo.sh create   crea o actualiza la cuenta (contraseña y api-key NUEVAS) y siembra si está vacía
#   scripts/dev/bezpay-demo.sh reset    archiva la organización demo (el libro no admite borrados) y crea otra sembrada
#   scripts/dev/bezpay-demo.sh info     estado, sin secretos
#   scripts/dev/bezpay-demo.sh inject   JavaScript para pegar en la consola del panel (http://localhost:3017)
#
# Credenciales: $DEMO_FILE (por defecto ~/.bezhas-dev-demo.json, permisos 600). Nunca se imprimen.
# Variables: API_URL (http://localhost:3001), API_CONTAINER (bezhas-api), DEMO_FILE.
# Rechaza cualquier API que no sea localhost / 127.0.0.1.
set -euo pipefail

API_URL="${API_URL:-http://localhost:3001}"
API_CONTAINER="${API_CONTAINER:-bezhas-api}"
DEMO_FILE="${DEMO_FILE:-$HOME/.bezhas-dev-demo.json}"
SEED="$(cd "$(dirname "$0")/../.." && pwd)/api/scripts/dev/bezpay-demo-seed.js"

case "$API_URL" in
  http://localhost:*|http://127.0.0.1:*|http://localhost|http://127.0.0.1) ;;
  *) echo "❌ API_URL debe ser local (localhost/127.0.0.1). Recibido: $API_URL" >&2; exit 2 ;;
esac
curl -sf -m 5 "$API_URL/api/health" >/dev/null || { echo "❌ La API local no responde en $API_URL" >&2; exit 2; }

# El script va por stdin: no hace falta reconstruir la imagen para cambiar la siembra.
# La API escribe trazas en stdout: sólo vale la línea marcada (y los errores, que van a stderr).
semilla() {
  docker exec -i -w /app "$API_CONTAINER" node - "$1" < "$SEED" | sed -n 's/^BEZHAS_DEMO_JSON=//p'
}

guardar() {
  local tmp; tmp="$(mktemp)"; chmod 600 "$tmp"
  semilla "$1" > "$tmp"
  python3 - "$tmp" <<'PY' || { rm -f "$tmp"; exit 1; }
import json,sys
d=json.load(open(sys.argv[1]))
assert d.get('token') and d.get('password') and d.get('apiKey'), 'respuesta incompleta'
PY
  install -m 600 "$tmp" "$DEMO_FILE"; rm -f "$tmp"
  python3 - "$DEMO_FILE" <<'PY'
import json,sys
d=json.load(open(sys.argv[1]))
b=d['bezpay']
print(f"✅ cuenta demo {d['email']} (plan {d['plan']}, organización {d['organizationId']})")
print(f"   BEZ-Pay: {b['pagos']} pagos, {b['enlaces']} enlaces, {b['devoluciones']} devoluciones, "
      f"{b['liquidaciones']} liquidaciones, {b['excepcionesAbiertas']} excepciones abiertas"
      + (" — sembrado ahora" if d['seeded'] else ""))
print(f"   credenciales y api-key en {sys.argv[1]} (600)")
PY
}

case "${1:-}" in
  create|reset) guardar "$1" ;;
  info) semilla info | python3 -m json.tool ;;
  inject)
    [[ -f "$DEMO_FILE" ]] || { echo "❌ Falta $DEMO_FILE: ejecuta create" >&2; exit 2; }
    python3 - "$DEMO_FILE" <<'PY'
import json,sys
d=json.load(open(sys.argv[1]))
print("localStorage.clear();localStorage.setItem('bezhas-jwt',%s);localStorage.setItem('bezhas_access_token',%s);"
      "localStorage.setItem('bezhas-user',JSON.stringify(%s));localStorage.setItem('bezhas-active-org',%s);"
      "location.href='/comercio';"
      % (json.dumps(d['token']), json.dumps(d['token']), json.dumps(d['user']), json.dumps(d['organizationId'])))
PY
    ;;
  *) sed -n '2,16p' "$0"; exit 2 ;;
esac
