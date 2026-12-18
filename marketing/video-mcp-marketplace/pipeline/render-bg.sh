#!/usr/bin/env bash
# VERSIÓN CON FONDOS DE VÍDEO. Genera un vídeo completo en la RTX: voz (edge-tts) → fotogramas (Chromium sobre la NVIDIA por EGL)
# → codificación NVENC → mezcla de voz y música → MP4 final (+ copia ligera < 30 MB si hace falta).
#
#   render-bg.sh <dir_trabajo> <escenas.json> <player.html> <ANCHOxALTO> <es|en> <voz> <salida.mp4> <long|reel> [velocidad_voz]
#
# Ejemplos (desde marketing/video-mcp-marketplace):
#   pipeline/render.sh /tmp/v-es scenes.json    player.html 1920x1080 es es-ES-AlvaroNeural BeZhas-como-funciona.mp4
#   pipeline/render.sh /tmp/v-en scenes.en.json player.html 1920x1080 en en-GB-RyanNeural   BeZhas-how-it-works.mp4
#   pipeline/render.sh /tmp/s-es short.json     short.html  1080x1920 es es-ES-AlvaroNeural BeZhas-short-es.mp4 +10%
# PY apunta a un python con playwright y edge-tts (por defecto python3).
set -euo pipefail
W=$1; SCENES=$2; PLAYER=$3; SIZE=$4; LANG_=$5; VOICE=$6; OUT=$7; KEY=$8; RATE=${9:-+4%}
P=$(cd "$(dirname "$0")" && pwd); D=$(dirname "$P"); PY=${PY:-python3}; J=${JOBS:-6}; FPS=25
export __NV_PRIME_RENDER_OFFLOAD=1 __GLX_VENDOR_LIBRARY_NAME=nvidia __EGL_VENDOR_LIBRARY_FILENAMES=/usr/share/glvnd/egl_vendor.d/10_nvidia.json
export VIDEO_OVERLAY=1 VIDEO_SCENES=$SCENES VIDEO_PLAYER=$PLAYER VIDEO_SIZE=$SIZE VIDEO_LANG=$LANG_
mkdir -p "$W"; cd "$W"

$PY "$P/tts.py" "$D/$SCENES" "$W" "$VOICE" "$RATE"
$PY "$P/render.py" "$W" info > tl.json
N=$($PY -c "import json,math;print(math.ceil(json.load(open('tl.json'))['total']*$FPS))")
C=$(( (N+J-1)/J ))
for i in $(seq 0 $((J-1))); do
  a=$((i*C)); b=$(( (i+1)*C<N ? (i+1)*C : N ))
  $PY "$P/render.py" "$W" frames $a $b part$i.mp4 &
done
wait
rm -f parts.txt partsa.txt; for i in $(seq 0 $((J-1))); do echo "file 'part$i.mp4'" >> parts.txt; echo "file 'part$i.a.mp4'" >> partsa.txt; done
ffmpeg -loglevel error -y -f concat -safe 0 -i parts.txt -c copy ui.mp4
ffmpeg -loglevel error -y -f concat -safe 0 -i partsa.txt -c copy ui.a.mp4
# Fondo: un clip por escena (fondos.json) y composición con la interfaz
$PY "$P/compose_bg.py" "$W" "$SIZE" "$KEY" bg.mp4
ffmpeg -loglevel error -y -i bg.mp4 -i ui.mp4 -i ui.a.mp4 -filter_complex "[1:v][2:v]alphamerge[ui];[0:v][ui]overlay=shortest=1:format=auto[v]" -map "[v]" -c:v h264_nvenc -preset p7 -tune hq -rc vbr -cq 19 -b:v 0 -pix_fmt yuv420p video.mp4

# Voz: cada escena en su sitio. Música: electrónica original de music.py (124 bpm, numpy, sin licencias).
$PY - <<'PY'
import json, subprocess
tl = json.load(open('tl.json')); T = tl['total']; inp = []; flt = []
for k, r in enumerate(tl['tl']):
    inp += ['-i', f"{r['id']}.mp3"]
    ms = int((r['start'] + tl['lead']) * 1000)
    flt.append(f"[{k}]adelay={ms}|{ms}[a{k}]")
n = len(tl['tl'])
flt.append(''.join(f'[a{k}]' for k in range(n)) + f"amix=inputs={n}:normalize=0,apad,atrim=0:{T}[v]")
subprocess.check_call(['ffmpeg', '-loglevel', 'error', '-y', *inp, '-filter_complex', ';'.join(flt), '-map', '[v]', '-ac', '2', '-ar', '48000', 'voice.wav'])
PY
$PY "$P/music_soft.py" tl.json pad.wav
ffmpeg -loglevel error -y -i voice.wav -i pad.wav -filter_complex "[0]asplit[v1][v2];[1]volume=1.0[m];[m][v1]sidechaincompress=threshold=0.03:ratio=6:attack=40:release=500[md];[v2][md]amix=inputs=2:normalize=0,loudnorm=I=-16:TP=-1.5[a]" -map "[a]" -c:a aac -b:a 192k mix.m4a
ffmpeg -loglevel error -y -i video.mp4 -i mix.m4a -c:v copy -c:a copy -shortest -movflags +faststart "$D/$OUT"

# Copia ligera para enviar al móvil cuando el original pasa de 30 MB (también por NVENC)
if [ "$(stat -c %s "$D/$OUT")" -gt 30000000 ]; then
  SCALE=$([ "${SIZE%x*}" -gt "${SIZE#*x}" ] && echo 1280:720 || echo 720:1280)
  ffmpeg -loglevel error -y -hwaccel cuda -i video.mp4 -i mix.m4a -vf scale=$SCALE -c:v h264_nvenc -preset p7 -rc vbr -b:v 320k -maxrate 500k \
    -c:a aac -b:a 80k -movflags +faststart "$D/${OUT%.mp4}-ligero.mp4"
fi
echo "DONE $D/$OUT"
