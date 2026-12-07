#!/bin/sh
# macOS: dvojklik v Finderu spustí Spojovač (potřeba Docker Desktop).
cd "$(dirname "$0")" && ./spustit.sh
echo ""; echo "Okno můžete zavřít – Spojovač běží dál na pozadí v Dockeru."
