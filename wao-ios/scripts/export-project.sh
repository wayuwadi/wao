#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
bash scripts/prepare-app-icon.sh
xcodegen generate
stage=$(mktemp -d "$PWD/build/project.XXXXXXXX")
trap 'rm -rf "$stage"' EXIT
mkdir -p "$stage/WAO/WAO.xcodeproj"
cp -R Sources Tests UITests Info.plist README.md "$stage/WAO/"
mkdir "$stage/WAO/scripts"
cp scripts/build-iphone.sh "$stage/WAO/scripts/"
cp scripts/package.command "$stage/WAO/生成未签名IPA.command"
chmod +x "$stage/WAO/生成未签名IPA.command"
cp -R WAO.xcodeproj/{project.pbxproj,xcshareddata} "$stage/WAO/WAO.xcodeproj/"
(cd "$stage" && zip -qrX WAO-iPhone-Xcode.zip WAO -x '*.DS_Store' '*/xcuserdata/*')
unzip -tq "$stage/WAO-iPhone-Xcode.zip"
mv "$stage/WAO-iPhone-Xcode.zip" build/
