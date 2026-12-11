#!/bin/bash
# Reuse a per-Mac identity for the local update channel without adding system trust.
set -euo pipefail
umask 077
app=${1:?missing app bundle}
identity_dir="$HOME/Library/Application Support/WAO-Local-Updater"
mkdir -p -m 700 "$identity_dir"
identity="$identity_dir/local-code-signing.pem"
work=$(mktemp -d)
keychain="$work/signing.keychain-db"
cleanup() {
  if [[ -f "$keychain" ]]; then security delete-keychain "$keychain" >/dev/null; fi
  rm -rf "$work"
}
trap cleanup EXIT
if [[ ! -f "$identity" ]]; then
  /usr/bin/openssl req -x509 -newkey rsa:2048 -nodes -days 3650 \
    -subj '/CN=WAO Mac Local Update Code Signing' \
    -addext 'extendedKeyUsage=codeSigning' -addext 'keyUsage=digitalSignature' \
    -addext 'basicConstraints=critical,CA:FALSE' \
    -keyout "$work/key.pem" -out "$work/cert.pem" 2>"$work/openssl.log" || {
      cat "$work/openssl.log" >&2
      exit 1
    }
  temporary_identity=$(mktemp "$identity_dir/.code-signing.XXXXXXXX")
  cat "$work/key.pem" "$work/cert.pem" >"$temporary_identity"
  if ! ln "$temporary_identity" "$identity" && [[ ! -f "$identity" ]]; then
    unlink "$temporary_identity"
    exit 1
  fi
  unlink "$temporary_identity"
fi
[[ -O "$identity" && ! -L "$identity" ]] || exit 1
chmod 600 "$identity"
password=$(/usr/bin/openssl rand -hex 24)
/usr/bin/openssl pkcs12 -export -inkey "$identity" -in "$identity" \
  -out "$work/identity.p12" -passout "pass:$password"
security create-keychain -p "$password" "$keychain"
security unlock-keychain -p "$password" "$keychain"
security import "$work/identity.p12" -k "$keychain" -P "$password" -T /usr/bin/codesign >/dev/null
fingerprint=$(/usr/bin/openssl x509 -in "$identity" -noout -fingerprint -sha1)
fingerprint=${fingerprint#*=}
fingerprint=${fingerprint//:/}
identifier=$(/usr/libexec/PlistBuddy -c 'Print :CFBundleIdentifier' "$app/Contents/Info.plist")
[[ "$identifier" == cn.wayuwa.wao.mac ]] || exit 1
codesign --force --sign "$fingerprint" --keychain "$keychain" --timestamp=none \
  --preserve-metadata=entitlements --identifier "$identifier" \
  "-r=designated => identifier \"$identifier\" and certificate leaf = H\"$fingerprint\"" "$app"
codesign --verify --deep --strict "$app"
