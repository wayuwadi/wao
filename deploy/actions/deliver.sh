#!/usr/bin/env bash
set -euo pipefail
umask 077
action=${1:?stage, deploy or desktop}
sha=$(git rev-parse HEAD)
[[ "$sha" =~ ^[0-9a-f]{40}$ && "$sha" == "$RELEASE_SHA" ]]
work=$(mktemp -d "${RUNNER_TEMP:?}/wao-release.XXXXXXXX")
trap 'rm -rf -- "$work"' EXIT
printf '%s\n' "${DEPLOY_KEY:?Missing production SSH key}" > "$work/key"
printf '%s\n' "${DEPLOY_KNOWN_HOSTS:?Missing pinned SSH host key}" > "$work/known_hosts"
unset DEPLOY_KEY DEPLOY_KNOWN_HOSTS
[[ "$DEPLOY_HOST" =~ ^[A-Za-z0-9][A-Za-z0-9.-]*$ && "$DEPLOY_USER" =~ ^[A-Za-z0-9_-]+$ && "${DEPLOY_PORT:=22}" =~ ^[0-9]+$ ]]
remote() {
  ssh -T -o BatchMode=yes -o IdentitiesOnly=yes -o StrictHostKeyChecking=yes \
    -o UserKnownHostsFile="$work/known_hosts" -o ServerAliveInterval=20 -o ConnectTimeout=20 \
    -p "$DEPLOY_PORT" -i "$work/key" "$DEPLOY_USER@$DEPLOY_HOST" "$@"
}
current_main() {
  [[ "$(gh api repos/wayuwadi/wao/commits/main --jq .sha)" == "$sha" ]] ||
    { echo 'main has advanced; use the newer delivery' >&2; return 1; }
}
publish() {
  local id=$1
  [[ "$id" =~ ^${sha}-[0-9]{17}$ ]]
  current_main
  remote "publish $id"
  python3 deploy/actions/check_public.py "$sha"
  echo "Verified active release $id and public readiness" >> "$GITHUB_STEP_SUMMARY"
}
current_main
if [[ "$action" == desktop ]]; then
  remote "desktop $sha"
  exit 0
fi
[[ "$action" == stage || "$action" == deploy ]]
if [[ "$action" == deploy ]]; then
  previous_attempt=$(remote "resume $sha" | tr -d '\r')
  if [[ "$previous_attempt" != none ]]; then
    [[ "$previous_attempt" =~ ^${sha}-[0-9]{17}$ ]]
    python3 deploy/actions/check_public.py "$sha"
    echo "Confirmed previous handoff $previous_attempt" >> "$GITHUB_STEP_SUMMARY"
    exit 0
  fi
  staged=$(remote "staged $sha" | tr -d '\r')
  if [[ "$staged" != none ]]; then
    publish "$staged"
    exit 0
  fi
fi
base=$(remote base | tr -d '\r')
[[ "$base" =~ ^[a-f0-9]{40}$ ]]
git merge-base --is-ancestor "$base" "$sha"
mkdir "$work/legacy"
remote legacy > "$work/legacy/V33__task_completed_at_and_webhook_switch.sql"
# The receiver checks the protected input and independently checks the JAR entry.
# Keep build logs local; a failing plugin could otherwise echo private resources.
export WAO_CHANGE_BASE="$base" WAO_GIT_SHA="$sha"
if ! bash deploy/actions/build.sh "$work/legacy" > "$work/build.log" 2>&1; then
  echo 'Build failed. Use the credential-free delivery rehearsal to diagnose.' >&2
  exit 1
fi
changed=0
args=()
if ! git diff --quiet "$base" "$sha" -- wao-server wao-gateway pom.xml deploy/ai-runner/wao-ai-runner.py; then
  changed=1
  args+=(--backend)
fi
remote "inventory $base" > "$work/static-inventory.json"
python3 deploy/actions/package.py "$work/release.zip" --baseline "$work/static-inventory.json" "${args[@]}"
echo "Transfer size: $(wc -c < "$work/release.zip") bytes" >> "$GITHUB_STEP_SUMMARY"
hash=$(sha256sum "$work/release.zip" | cut -d' ' -f1)
current_main
id=$(remote "stage $sha $base $GITHUB_RUN_NUMBER $changed $hash" < "$work/release.zip" | tr -d '\r')
[[ "$id" =~ ^${sha}-[0-9]{17}$ ]]
echo "Staged $id" >> "$GITHUB_STEP_SUMMARY"
if [[ "$action" == deploy ]]; then
  publish "$id"
fi
