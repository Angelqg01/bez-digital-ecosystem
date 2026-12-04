#!/usr/bin/env bash
# Rehace SOLO fondo + composición + mezcla (sin volver a dibujar la interfaz ni la voz), p. ej. tras cambiar fondos.json
# o el oscurecimiento de compose_bg.py. Uso: recompose.sh <dir_trabajo> <ANCHOxALTO> <long|reel> <salida.mp4>
set -euo pipefail
W=$1; SIZE=$2; KEY=$3; OUT=$4; P=$(cd "$(dirname "$0")" && pwd); D=$(dirname "$P"); PY=${PY:-python3}
cd "$W"; rm -rf bg-cache/seg_*.mp4 bg.mp4
$PY "$P/compose_bg.py" "$W" "$SIZE" "$KEY" bg.mp4
ffmpeg -loglevel error -y -i bg.mp4 -i ui.mp4 -i ui.a.mp4 -filter_complex "[1:v][2:v]alphamerge[ui];[0:v][ui]overlay=shortest=1:format=auto[v]" -map "[v]" -c:v h264_nvenc -preset p7 -tune hq -rc vbr -cq 19 -b:v 0 -pix_fmt yuv420p video.mp4
ffmpeg -loglevel error -y -i video.mp4 -i mix.m4a -c:v copy -c:a copy -shortest -movflags +faststart "$D/$OUT"
if [ "$(stat -c %s "$D/$OUT")" -gt 30000000 ]; then
  SCALE=$([ "${SIZE%x*}" -gt "${SIZE#*x}" ] && echo 1280:720 || echo 720:1280)
  ffmpeg -loglevel error -y -hwaccel cuda -i video.mp4 -i mix.m4a -vf scale=$SCALE -c:v h264_nvenc -preset p7 -rc vbr -b:v 320k -maxrate 500k -c:a aac -b:a 80k -movflags +faststart "$D/${OUT%.mp4}-ligero.mp4"
fi
echo "DONE $D/$OUT"
