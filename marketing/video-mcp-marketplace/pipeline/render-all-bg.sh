#!/usr/bin/env bash
# Versión con fondos de vídeo y música suave (los 4 formatos). Uso: pipeline/render-all-bg.sh [dir_trabajo]
# Necesita VRAM libre (Ollama descargado) y red para la voz (edge-tts); reintenta si la voz da timeout.
set -uo pipefail
cd "$(dirname "$0")/.."
W=${1:-/tmp/bezhas-mcp-video-bg}
r() { for n in 1 2 3; do pipeline/render-bg.sh "$@" && return 0; done; return 1; }
r $W/reel-es reel.mcp.json    player.html 1080x1920 es es-ES-AlvaroNeural      BeZhas-MCP-reel-es-fondos.mp4    reel +10%
r $W/reel-en reel.mcp.en.json player.html 1080x1920 en en-US-ChristopherNeural BeZhas-MCP-reel-en-fondos.mp4    reel +10%
r $W/yt-es   scenes.mcp.json    player.html 1920x1080 es es-ES-AlvaroNeural      BeZhas-MCP-youtube-es-fondos.mp4 long +4%
r $W/yt-en   scenes.mcp.en.json player.html 1920x1080 en en-US-ChristopherNeural BeZhas-MCP-youtube-en-fondos.mp4 long +4%
echo ALLDONE
