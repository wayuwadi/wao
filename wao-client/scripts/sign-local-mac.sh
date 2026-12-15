#!/bin/bash
# Keep development and installed apps on separate per-Mac identities, without adding system trust.
set -euo pipefail
umask 077
app=${1:?missing app bundle}
identifier=$(/usr/libexec/PlistBuddy -c 'Print :CFBundleIdentifier' "$app/Contents/Info.plist")
case "${2:-update}:$identifier" in
  update:cn.wayuwa.wao.mac)
    identity_dir="$HOME/Library/Application Support/WAO-Local-Updater"
    common_name="WAO Mac Local Update Code Signing" ;;
  dev:cn.wayuwa.wao.livedev)
    identity_dir="$HOME/Library/Application Support/WAO-Dev-Signing"
    common_name="WAO Mac Development Code Signing" ;;
  *) echo '应用标识与本机签名用途不匹配' >&2; exit 1 ;;
esac
mkdir -p -m 700 "$identity_dir"
# A self-signed app can get a new file-keychain partition on each rebuild
# despite the same designated requirement. Pin an Apple identity per Mac.
# Never pick a different identity silently when the selected one expires.
pin="$identity_dir/apple-development.sha1"
if [[ "${2:-update}" == update && ( -e "$pin" || -L "$pin" ) ]]; then
  [[ -f "$pin" && -O "$pin" && ! -L "$pin" ]] || { echo '本机签名配置异常' >&2; exit 1; }
  fingerprint=$(cat "$pin")
  if [[ ! "$fingerprint" =~ ^[A-F0-9]{40}$ ]] ||
     ! /usr/bin/security find-identity -v -p codesigning |
       awk -v id="$fingerprint" '$2 == id && /"Apple Development: / { found=1 } END { exit !found }'; then
    echo '本机指定的 Apple Development 证书不可用，请检查钥匙串或更新签名配置' >&2
    exit 1
  fi
  /usr/bin/codesign --force --sign "$fingerprint" --timestamp=none \
    --preserve-metadata=entitlements --identifier "$identifier" "$app"
  /usr/bin/codesign --verify --deep --strict \
    "-R=anchor apple generic and identifier \"$identifier\" and certificate leaf = H\"$fingerprint\"" "$app"
  exit 0
fi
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
    -subj "/CN=$common_name" \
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
# Some versions of codesign only discover identities on the search list,
# even with --keychain. Append just for signing. delete-keychain removes it.
python3 - "$keychain" <<'PY'
import shlex, subprocess, sys
cmd = ['security', 'list-keychains', '-d', 'user']
prior = shlex.split(subprocess.check_output(cmd, text=True))
if sys.argv[1] not in prior:
    subprocess.run([*cmd, '-s', *prior, sys.argv[1]], check=True)
PY
codesign --force --sign "$fingerprint" --keychain "$keychain" --timestamp=none \
  --preserve-metadata=entitlements --identifier "$identifier" \
  "-r=designated => identifier \"$identifier\" and certificate leaf = H\"$fingerprint\"" "$app"
codesign --verify --deep --strict "$app"
