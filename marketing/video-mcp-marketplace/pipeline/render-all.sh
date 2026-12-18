#!/usr/bin/env bash
# Renderiza los 4 vídeos (YouTube y Reel, ES y EN). Uso: pipeline/render-all.sh [dir_trabajo]
set -euo pipefail
cd "$(dirname "$0")/.."
W=${1:-/tmp/bezhas-mcp-video}
pipeline/render.sh $W/reel-es reel.mcp.json    player.html 1080x1920 es es-ES-AlvaroNeural      BeZhas-MCP-reel-es.mp4        +10%
pipeline/render.sh $W/reel-en reel.mcp.en.json player.html 1080x1920 en en-US-ChristopherNeural BeZhas-MCP-reel-en.mp4        +10%
pipeline/render.sh $W/yt-es   scenes.mcp.json    player.html 1920x1080 es es-ES-AlvaroNeural      BeZhas-MCP-youtube-es.mp4     +4%
pipeline/render.sh $W/yt-en   scenes.mcp.en.json player.html 1920x1080 en en-US-ChristopherNeural BeZhas-MCP-youtube-en.mp4     +4%
