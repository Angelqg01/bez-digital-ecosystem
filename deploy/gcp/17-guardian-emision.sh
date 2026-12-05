#!/usr/bin/env bash
# ============================================================================
# 17 — Guardián de BEZEmissionController (clave en Cloud KMS)
# ============================================================================
# El guardián solo puede pausar el BEZ y vetar emisiones o migraciones anunciadas.
# Su clave nace y vive en Cloud KMS (HSM, secp256k1): nunca sale de ahí.
# La API (cuenta bezhas-backend-run) puede pedir firmas con ella, y su código
# solo firma pause() y cancel(id) del controlador (services/emission/guardianSigner.js).
#
# Subcomandos:
#   clave      crea keyRings/bezhas-emission/cryptoKeys/emission-guardian (si no existe),
#              da roles/cloudkms.signerVerifier SOLO sobre esa clave a la cuenta de la API
#              e imprime la dirección del guardián
#   direccion  imprime la dirección del guardián (deriva de la clave pública)
#   api        configura bezhas-api: EMISSION_GUARDIAN_KMS_KEY, EMISSION_GUARDIAN_ADDRESS y,
#              si se pasa, EMISSION_CONTROLLER_ADDRESS=0x…
#
# Después de `clave`:
#   1. Fondear la dirección con ~2 POL (cada pausa o veto cuesta < 0,05 POL).
#   2. Desplegar el controlador con EMISSION_GUARDIAN=<dirección> (tras la auditoría externa).
#   3. ./deploy/gcp/17-guardian-emision.sh api 0x<controlador>
#
# Uso:  ./deploy/gcp/17-guardian-emision.sh clave|direccion|api [0xcontrolador]
set -euo pipefail
cd "$(dirname "$0")"
source ./config.env

KMS_LOCATION="${KMS_LOCATION:-$REGION}"
KEYRING=bezhas-emission
KEY=emission-guardian
SA="${SA_BACKEND}@${PROJECT_ID}.iam.gserviceaccount.com"
VERSION="projects/${PROJECT_ID}/locations/${KMS_LOCATION}/keyRings/${KEYRING}/cryptoKeys/${KEY}/cryptoKeyVersions/1"

direccion() {
  local pem
  pem=$(gcloud kms keys versions get-public-key 1 --key="$KEY" --keyring="$KEYRING" \
          --location="$KMS_LOCATION" --project="$PROJECT_ID")
  # La dirección sale de la clave pública con el mismo código que usa la API.
  PEM="$pem" node -e '
    const { addressFromPem } = require(process.argv[1]);
    process.stdout.write(addressFromPem(process.env.PEM));' \
    "$(cd ../../api && pwd)/services/gasTank/kmsSigner.js"
}

case "${1:-}" in
  clave)
    gcloud services enable cloudkms.googleapis.com --project="$PROJECT_ID" --quiet
    gcloud kms keyrings describe "$KEYRING" --location="$KMS_LOCATION" --project="$PROJECT_ID" >/dev/null 2>&1 \
      || gcloud kms keyrings create "$KEYRING" --location="$KMS_LOCATION" --project="$PROJECT_ID"
    gcloud kms keys describe "$KEY" --keyring="$KEYRING" --location="$KMS_LOCATION" --project="$PROJECT_ID" >/dev/null 2>&1 \
      || gcloud kms keys create "$KEY" --keyring="$KEYRING" --location="$KMS_LOCATION" --project="$PROJECT_ID" \
           --purpose=asymmetric-signing --default-algorithm=ec-sign-secp256k1-sha256 --protection-level=hsm
    gcloud kms keys add-iam-policy-binding "$KEY" --keyring="$KEYRING" --location="$KMS_LOCATION" --project="$PROJECT_ID" \
      --member="serviceAccount:$SA" --role=roles/cloudkms.signerVerifier --quiet >/dev/null
    echo "✅ Clave del guardián: $VERSION"
    echo "   Dirección: $(direccion)"
    echo "   Siguiente: fondearla con ~2 POL y desplegar el controlador con EMISSION_GUARDIAN=<dirección>."
    ;;
  direccion)
    direccion; echo
    ;;
  api)
    G=$(direccion)
    VARS="EMISSION_GUARDIAN_KMS_KEY=${VERSION},EMISSION_GUARDIAN_ADDRESS=${G}"
    if [[ -n "${2:-}" ]]; then
      [[ "$2" =~ ^0x[0-9a-fA-F]{40}$ ]] || { echo "Dirección del controlador no válida" >&2; exit 2; }
      VARS+=",EMISSION_CONTROLLER_ADDRESS=$2"
    fi
    gcloud run services update "$BACKEND_SERVICE" --region="$REGION" --project="$PROJECT_ID" \
      --update-env-vars="$VARS" --quiet
    echo "✅ bezhas-api: guardián ${G}${2:+, controlador $2}. Panel: /admin/profile → Emisión BEZ"
    ;;
  *)
    sed -n '2,25p' "$0" | sed 's/^# \{0,1\}//'
    exit 1
    ;;
esac
