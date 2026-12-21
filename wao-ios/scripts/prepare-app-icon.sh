#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
assets=Sources/Assets.xcassets
cp ../wao-web/public/brand/wao-soft-loop-512-v4.png "$assets/Mark.imageset/Mark.png"
mkdir -p build
sed 's/<svg /<svg width="1024" height="1024" /' ../wao-web/public/brand/wao-soft-loop-v4.svg > build/mark.svg
sips -s format png build/mark.svg --out build/mark.png >/dev/null
swift scripts/icon.swift build/mark.png "$assets/AppIcon.appiconset/AppIcon.png"
if [ -d ../wao-web/src/assets/chat-emoji ]; then
  cp ../wao-web/src/assets/chat-emoji/default-emoji.png "$assets/ChatAtlas.imageset/default-emoji.png"
  cp ../wao-web/src/assets/chat-emoji/index.json "$assets/ChatIndex.dataset/index.json"
  mkdir -p Sources/Resources
  cp ../wao-web/src/assets/chat-emoji/index.json "Sources/Resources/chat-emoji-index.json"
  sips -s format png ../wao-web/src/assets/chat-emoji/daily.svg --out "$assets/ChatDaily.imageset/daily.png" >/dev/null
fi
