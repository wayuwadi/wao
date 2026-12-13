#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")"
if [[ -f ../project.yml && ! -d WAO.xcodeproj ]]; then cd ..; fi
bash scripts/build-iphone.sh package
echo "本机包已生成，签名后可用于 iPhone 测试。"
echo "$PWD/build"
