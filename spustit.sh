#!/bin/sh
# Spuštění MCP brány (macOS / Linux). Potřeba: Docker Desktop (nebo Docker Engine).
set -e
cd "$(dirname "$0")"
command -v docker >/dev/null 2>&1 || { echo "Chybí Docker – nainstaluj Docker Desktop: https://www.docker.com/products/docker-desktop/"; exit 1; }
mkdir -p config data
# Na Linuxu musí složku config zapisovat uživatel v kontejneru (uid 1000).
[ "$(uname)" = "Linux" ] && { chown 1000:1000 config 2>/dev/null || sudo chown 1000:1000 config; }
docker compose up -d --build
echo "Čekám na spuštění…"
for i in $(seq 1 30); do curl -fs http://localhost:3000/health >/dev/null 2>&1 && break; sleep 1; done
echo ""
echo "Hotovo. Otevři průvodce:  http://localhost:8081"
(command -v open >/dev/null && open http://localhost:8081) || (command -v xdg-open >/dev/null && xdg-open http://localhost:8081) || true
