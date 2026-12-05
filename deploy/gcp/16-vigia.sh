#!/usr/bin/env bash
# ============================================================================
# 16 — Vigía de cadena programado (fase 5, riesgo F5-1)
# ============================================================================
# Despliega `api/scripts/vigia-cadena.js` como Cloud Run Job y lo ejecuta cada
# 15 minutos. El vigía es de SOLO LECTURA: no firma ni envía transacciones.
#
# El job falla cuando el vigía sale con un código distinto de 0 (avisos,
# crítico o sin lectura). Una alerta de Cloud Monitoring manda un email cuando
# alguna ejecución falla. Mientras el Safe siga con umbral 1 (F0-2), el vigía
# sale con 2 en cada pasada y la alerta queda abierta: es lo esperado.
#
# Con GAS_TANK_PAYMASTER y las VIGIA_PAYMASTER_* configuradas en el job vigila
# también el paymaster; con DATABASE_URL, además, el atraso del conciliador.
# Con EMISSION_CONTROLLER_ADDRESS (y EMISSION_GUARDIAN_ADDRESS) exportadas al
# ejecutar `job`, vigila también el controlador de emisión.
#
# Subcomandos:
#   job      despliega el job y lo programa (requiere imagen de la api subida)
#   alerta   crea el canal de email y la política de alerta (ALERT_EMAIL)
#   pasada   ejecuta el job una vez y muestra el resultado
#
# Uso:  ./deploy/gcp/16-vigia.sh job
#       ALERT_EMAIL=tu@correo ./deploy/gcp/16-vigia.sh alerta
#       ./deploy/gcp/16-vigia.sh pasada
set -euo pipefail
cd "$(dirname "$0")"
source ./config.env

JOB=bezhas-vigia-cadena
CRON=bezhas-vigia-cadena-15m
SA="${SA_BACKEND}@${PROJECT_ID}.iam.gserviceaccount.com"

tiene_version() {
  [[ -n "$(gcloud secrets versions list "${SECRET_PREFIX}$1" --filter=state=ENABLED --limit=1 --format='value(name)' 2>/dev/null)" ]]
}

case "${1:-}" in
  job)
    gcloud config set project "$PROJECT_ID" >/dev/null
    IMAGEN=$(gcloud run services describe "$BACKEND_SERVICE" --region="$REGION" \
               --format='value(spec.template.spec.containers[0].image)')
    [[ -n "$IMAGEN" ]] || { echo "No encuentro $BACKEND_SERVICE: ejecuta antes deploy.sh" >&2; exit 1; }

    # Solo se montan los secretos con versión; sin RPC propio se usa el nodo público.
    SECRETOS=""
    for k in POLYGON_RPC_URL DATABASE_URL; do
      if tiene_version "$k"; then SECRETOS+="${SECRETOS:+,}$k=${SECRET_PREFIX}$k:latest"; fi
    done

    # Emisión de BEZ: el vigía avisa de emisiones, migraciones o cambios de guardián anunciados.
    VARS=NODE_ENV=production
    for k in EMISSION_CONTROLLER_ADDRESS EMISSION_GUARDIAN_ADDRESS; do
      if [[ -n "${!k:-}" ]]; then VARS+=",$k=${!k}"; fi
    done

    echo "→ Job $JOB (imagen ${IMAGEN##*/})"
    gcloud run jobs deploy "$JOB" \
      --image="$IMAGEN" --region="$REGION" \
      --service-account="$SA" \
      --command=node --args=scripts/vigia-cadena.js \
      --network="$VPC_NETWORK" --subnet="$VPC_SUBNET" --vpc-egress=private-ranges-only \
      --set-env-vars="$VARS" \
      ${SECRETOS:+--set-secrets="$SECRETOS"} \
      --max-retries=0 --task-timeout=120s \
      --labels=app=bezhas,component=vigia-cadena \
      --quiet

    gcloud services enable cloudscheduler.googleapis.com --quiet
    gcloud run jobs add-iam-policy-binding "$JOB" --region="$REGION" \
      --member="serviceAccount:$SA" --role=roles/run.invoker --quiet >/dev/null
    URI="https://run.googleapis.com/v2/projects/${PROJECT_ID}/locations/${REGION}/jobs/${JOB}:run"
    if gcloud scheduler jobs describe "$CRON" --location="$REGION" >/dev/null 2>&1; then
      gcloud scheduler jobs update http "$CRON" --location="$REGION" --schedule="*/15 * * * *" --uri="$URI" \
        --http-method=POST --oauth-service-account-email="$SA" --quiet
    else
      gcloud scheduler jobs create http "$CRON" --location="$REGION" --schedule="*/15 * * * *" --uri="$URI" \
        --http-method=POST --time-zone="Europe/Madrid" --oauth-service-account-email="$SA" --quiet
    fi
    echo "✅ $JOB programado cada 15 min. Falta la alerta: ALERT_EMAIL=… $0 alerta"
    ;;

  alerta)
    command -v jq >/dev/null || { echo "Falta jq" >&2; exit 1; }
    [[ -n "${ALERT_EMAIL:-}" ]] || read -rp "Email que recibirá los avisos: " ALERT_EMAIL
    [[ "$ALERT_EMAIL" =~ ^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$ ]] || { echo "Email no válido" >&2; exit 2; }
    gcloud services enable monitoring.googleapis.com --project="$PROJECT_ID" >/dev/null
    API="https://monitoring.googleapis.com/v3/projects/${PROJECT_ID}"
    # El token va en un fichero de cabeceras, no en la línea de comandos (visible en `ps`).
    CAB=$(mktemp); trap 'rm -f "$CAB"' EXIT
    printf 'Authorization: Bearer %s\nContent-Type: application/json\n' "$(gcloud auth print-access-token)" > "$CAB"
    llamar() {
      local r; r=$(curl -sS -X "$1" -H @"$CAB" ${3:+--data "$3"} "${API}$2")
      if jq -e '.error' >/dev/null 2>&1 <<< "$r"; then echo "❌ Cloud Monitoring: $(jq -r '.error.message' <<< "$r")" >&2; exit 1; fi
      printf '%s' "$r"
    }
    CANAL=$(llamar GET "/notificationChannels?filter=$(jq -rn --arg e "$ALERT_EMAIL" '"type=\"email\" AND labels.email_address=\"\($e)\""|@uri')" \
              | jq -r '.notificationChannels[0].name // empty')
    if [[ -z "$CANAL" ]]; then
      CANAL=$(llamar POST "/notificationChannels" "$(jq -n --arg e "$ALERT_EMAIL" \
        '{type:"email", displayName:"BeZhas — \($e)", labels:{email_address:$e}}')" | jq -r '.name')
    fi
    POLITICA="BeZhas vigía de cadena: aviso o fallo"
    if [[ -z "$(llamar GET "/alertPolicies?pageSize=100" | jq -r --arg n "$POLITICA" '.alertPolicies[]? | select(.displayName == $n) | .name')" ]]; then
      llamar POST "/alertPolicies" "$(jq -n --arg n "$POLITICA" --arg c "$CANAL" --arg j "$JOB" '{
        displayName: $n,
        combiner: "OR",
        conditions: [{
          displayName: "Una ejecución de \($j) falla",
          conditionThreshold: {
            filter: "metric.type=\"run.googleapis.com/job/completed_execution_count\" AND resource.type=\"cloud_run_job\" AND resource.label.job_name=\"\($j)\" AND metric.label.result=\"failed\"",
            aggregations: [{alignmentPeriod: "900s", perSeriesAligner: "ALIGN_SUM"}],
            comparison: "COMPARISON_GT", thresholdValue: 0, duration: "0s", trigger: {count: 1}}}],
        notificationChannels: [$c],
        alertStrategy: {autoClose: "3600s"},
        documentation: {mimeType: "text/markdown", content:
          "El vigía de cadena ha salido con avisos o no ha podido leer.\n\n1. `./deploy/gcp/16-vigia.sh pasada` para ver el JSON con los avisos\n2. Primera acción por aviso: docs/runbooks/PAUSA-Y-REVERSION.md"}}')" >/dev/null
    fi
    echo "✅ Alerta activa: un fallo del vigía manda un email a ${ALERT_EMAIL}."
    ;;

  pasada)
    gcloud config set project "$PROJECT_ID" >/dev/null
    gcloud run jobs execute "$JOB" --region="$REGION" --wait || true
    gcloud logging read "resource.type=cloud_run_job AND resource.labels.job_name=$JOB" \
      --limit=60 --freshness=10m --format='value(textPayload)' | tac
    ;;

  *)
    sed -n '2,23p' "$0" | sed 's/^# \{0,1\}//'
    exit 1
    ;;
esac
