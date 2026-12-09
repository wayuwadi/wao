#!/usr/bin/env bash
set -euo pipefail
: "${WAO_GIT_SHA:?}" "${WAO_CHANGE_BASE:?}"
legacy=${1:?absolute protected resource directory}
export WAO_VUE_DEVTOOLS=false TZ=Asia/Shanghai
sudo apt-get -qq update
sudo apt-get install -y --no-install-recommends fonts-noto-cjk
mvn -B -ntp -pl wao-server,wao-gateway -am "-Dwao.legacyMigrationsDirectory=$legacy" clean verify
npm ci --prefix wao-game --no-audit --no-fund
npm ci --prefix wao-web --no-audit --no-fund
for game in dino rift starfield beasts camp; do npm --prefix wao-game run "build:$game"; done
(cd wao-web && node node_modules/vite/bin/vite.js build)
