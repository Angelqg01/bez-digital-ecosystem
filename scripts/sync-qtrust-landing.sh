#!/usr/bin/env bash
# Copia la landing Q-Trust (fuente: marketing/landing-clientes) a la web de la plataforma, que la muestra en /q-trust.
# Ejecutar tras cambiar la landing. Los enlaces externos se abren en pestaña nueva (dentro del marco no cargarían).
set -euo pipefail
R="$(cd "$(dirname "$0")/.." && pwd)"; O="$R/marketing/landing-clientes"; D="$R/control-center/frontend/public/q-trust-web"
mkdir -p "$D"
for f in index index-en legal legal-en gracias gracias-en; do
  perl -pe 's/<a (?![^>]*target=)([^>]*href="https?:)/<a target="_blank" rel="noopener" $1/g' "$O/$f.html" > "$D/$f.html"
done
cp "$O/logo-bezhas.png" "$D/"
echo "Copiada en $D"
