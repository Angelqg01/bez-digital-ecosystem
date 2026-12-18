#!/usr/bin/env bash
# ============================================================================
# Comprobación LOCAL antes de desplegar. No usa gcloud, no despliega y no lee
# ningún secreto. Sale con 1 si algo falla.
#
# Uso:  ./deploy/gcp/preflight.sh            todo (varios minutos)
#       SKIP_TESTS=1 ./deploy/gcp/preflight.sh   solo repositorio, secretos y dependencias
#       POLYGON_FORK_URL=https://… ./deploy/gcp/preflight.sh   incluye pruebas en fork
# ============================================================================
set -uo pipefail
cd "$(dirname "$0")/../.."
ROOT=$PWD
export PATH="$HOME/.foundry/bin:$PATH"
LOG=$(mktemp -d "${TMPDIR:-/tmp}/bz-preflight.XXXXXX")
fallos=0
# Las pruebas no deben dejar ficheros en el repositorio.
export SKILL_INTERACTIONS_DIR="$LOG/interactions"
mkdir -p "$SKILL_INTERACTIONS_DIR"

paso() {  # paso "nombre" comando…
  local nombre=$1 f; shift
  f="$LOG/$(printf '%s' "$nombre" | tr -c 'A-Za-z0-9' '_').log"
  if "$@" >"$f" 2>&1; then
    echo "  OK     $nombre"
  else
    echo "  FALLA  $nombre  (registro: $f)"; fallos=$((fallos + 1))
  fi
}

arbol_limpio() { local s; s=$(git status --porcelain) || return 1; [[ -z "$s" ]] || { echo "$s"; return 1; }; }

sintaxis() { local f r=0; for f in deploy/gcp/*.sh scripts/gcp-deploy.sh; do bash -n "$f" || r=1; done; return $r; }

# El escáner imprime fragmentos de las claves locales: su salida no se guarda.
secretos() { node scripts/security/scan-secrets.cjs >/dev/null 2>&1 || { echo "Ejecuta: node scripts/security/scan-secrets.cjs"; return 1; }; }

# Ficheros ignorados por git que .gcloudignore sí subiría a Cloud Build y que
# por el nombre parecen material secreto. Solo se miran nombres.
subida() {
  local lista malos
  lista=$(git ls-files -o -i --exclude-standard -- api agent-lib aegis ai-engine bezhas-edge-node control-center modules sdk deploy) || return 1
  malos=$(printf '%s\n' "$lista" \
    | grep -Ev '(^|/)(node_modules|\.next|__pycache__|\.git)/|(^|/)\.env(\..*)?$|\.log$|^deploy/gcp/dns-backups/' \
    | grep -Ei '\.(pem|key|p12|pfx|keystore)$|(^|/)[^/]*(secret|credential|service-?account|private-?key)[^/]*\.(json|txt|ya?ml|env)$' || true)
  [[ -z "$malos" ]] || { echo "$malos"; return 1; }
}

secretos_declarados() {
  grep -Eq '^BEZHAS_PQC_SEED[[:space:]]+api[[:space:]]+obligatorio' deploy/gcp/secrets.list \
    && grep -q 'poner BEZHAS_PQC_SEED' deploy/gcp/00-generar-env.sh
}

auditoria() { (cd "$1" && pnpm audit --audit-level high); }
en() { local d=$1; shift; (cd "$d" && "$@"); }

echo "Comprobación previa ($(git rev-parse --short HEAD), rama $(git rev-parse --abbrev-ref HEAD))"
paso "árbol de git limpio" arbol_limpio
paso "sintaxis de los scripts de despliegue" sintaxis
paso "sin secretos en ficheros versionados" secretos
paso "nada sensible en la subida a Cloud Build" subida
paso "secreto PQC declarado" secretos_declarados
for d in . api control-center/frontend; do paso "dependencias sin high/critical: $d" auditoria "$d"; done

if [[ "${SKIP_TESTS:-0}" != 1 ]]; then
  paso "pruebas api" en "$ROOT/api" pnpm test
  paso "pruebas agent-lib" en "$ROOT/agent-lib" pnpm test
  paso "pruebas web" en "$ROOT/control-center/frontend" pnpm test
  paso "lint web" en "$ROOT/control-center/frontend" pnpm lint
  paso "compilación web" en "$ROOT/control-center/frontend" pnpm build
  paso "pruebas de contratos" en "$ROOT/smart-contracts" forge test
else
  echo "  --     pruebas omitidas (SKIP_TESTS=1): no vale como visto bueno para desplegar"
fi

if ((fallos)); then echo "NO APTO: $fallos comprobaciones fallan."; exit 1; fi
if [[ "${SKIP_TESTS:-0}" == 1 ]]; then echo "Sin fallos en lo comprobado (parcial)."; else echo "APTO para desplegar."; fi
