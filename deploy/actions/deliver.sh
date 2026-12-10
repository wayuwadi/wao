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
if [[ "$action" == ui-export ]]; then
  current_main
  digest=$(jq -er .sha256 wao-client/ui-release.json)
  commit=$(jq -er .commit wao-client/ui-release.json)
  [[ "$digest" =~ ^[a-f0-9]{64}$ && "$commit" =~ ^[a-f0-9]{40}$ ]]
  remote "ui-export $digest $commit" > ui.zip
  [[ "$(sha256sum ui.zip | cut -d' ' -f1)" == "$digest" ]]
  exit 0
fi
if [[ "$action" == desktop-auto ]]; then
  run=${DESKTOP_BUILD_RUN:-$(gh api "repos/wayuwadi/wao/actions/workflows/desktop-windows.yml/runs?branch=main&head_sha=$sha&status=success" --jq '[.workflow_runs[] | select((.event=="push" or .event=="workflow_dispatch") and .head_repository.full_name=="wayuwadi/wao")] | first.id')}
  [[ "$run" =~ ^[0-9]+$ ]]
  gh api "repos/wayuwadi/wao/actions/runs/$run/artifacts" > "$work/artifacts.json"
  ui=$(jq -r '[.artifacts[] | select(.name=="WAO-desktop-ui" and (.expired|not))] | first.id // empty' "$work/artifacts.json")
  if [[ -n "$ui" ]]; then
    [[ "$ui" =~ ^[0-9]+$ ]]
    start=$SECONDS
    checked=$(gh api "repos/wayuwadi/wao/actions/workflows/source-check.yml/runs?event=push&branch=main&head_sha=$sha" --jq '[.workflow_runs[]|select(.conclusion=="success")]|first.updated_at // empty')
    gh api "repos/wayuwadi/wao/actions/runs/$run/jobs" --jq '.jobs[]|select(.name=="ui")|"UI build: "+.started_at+" → "+.completed_at' >> "$GITHUB_STEP_SUMMARY"

    curl --fail --silent --show-error --dump-header "$work/headers" --output /dev/null \
      --header "Authorization: Bearer $GH_TOKEN" "https://api.github.com/repos/wayuwadi/wao/actions/artifacts/$ui/zip"
    sed -nE 's/^[Ll]ocation:[[:space:]]*(.*)\r$/\1/p' "$work/headers" > "$work/address"
    test -s "$work/address"
    remote "ui-fetch $sha $run" < "$work/address"
    echo "UI artifact transferred in $((SECONDS-start))s" >> "$GITHUB_STEP_SUMMARY"
    for ((i=0; i<540; i++)); do
      state=$(remote "ui-publish $sha" | tr -d '\r') || { sleep 15; continue; }
      if [[ "$state" == published || "$state" == superseded ]]; then
        if [[ -z "$checked" ]]; then
          checked=$(gh api "repos/wayuwadi/wao/actions/workflows/source-check.yml/runs?event=push&branch=main&head_sha=$sha" --jq '[.workflow_runs[]|select(.conclusion=="success")]|first.updated_at // empty')
        fi
        if [[ -n "$checked" ]]; then echo "Source checks to channel receipt: $(( $(date +%s) - $(date -d "$checked" +%s) ))s" >> "$GITHUB_STEP_SUMMARY"; fi
        echo "Private signer verification and signing: $(remote "ui-timing $sha" | tr -d '\r')s" >> "$GITHUB_STEP_SUMMARY"
        echo "UI $state after $((SECONDS-start))s including private signing and backend readiness" >> "$GITHUB_STEP_SUMMARY"
        exit 0
      fi
      sleep 15
    done
    exit 1
  fi
  if ! jq -e 'any(.artifacts[]; .name=="WAO-Mac-arm64-internal")' "$work/artifacts.json" >/dev/null; then
    echo "This change requires no desktop delivery" >> "$GITHUB_STEP_SUMMARY"
    exit 0
  fi
  for ((i=0; i<540; i++)); do
    current_main
    [[ "$(remote base | tr -d '\r')" == "$sha" ]] && break
    sleep 25
  done
  [[ "$(remote base | tr -d '\r')" == "$sha" ]]
  for platform in mac windows; do
    name=WAO-Mac-arm64-internal
    if [[ "$platform" == windows ]]; then name=WAO-Windows-x64-internal; fi
    id=$(jq -er --arg name "$name" '[.artifacts[]|select(.name==$name and (.expired|not))]|select(length==1)|.[0].id' "$work/artifacts.json")
    for attempt in 1 2 3; do
      current_main
      curl --fail --silent --show-error --dump-header "$work/headers" --output /dev/null \
        --header "Authorization: Bearer $GH_TOKEN" "https://api.github.com/repos/wayuwadi/wao/actions/artifacts/$id/zip"
      sed -nE 's/^[Ll]ocation:[[:space:]]*(.*)\r$/\1/p' "$work/headers" > "$work/address"
      test -s "$work/address"
      if remote "desktop-fetch $sha $run $platform" < "$work/address"; then break; fi
      [[ "$attempt" != 3 ]]
      sleep 5
    done
  done
  for ((i=0; i<90; i++)); do
    current_main
    state=$(remote "desktop-state $sha" | tr -d '\r')
    if [[ "$state" == ready ]]; then
      remote "desktop $sha"
      state=$(remote "desktop-state $sha" | tr -d '\r')
    fi
    if [[ "$state" == published ]]; then
      echo "Private signer verified and published Mac and Windows for $sha" >> "$GITHUB_STEP_SUMMARY"
      exit 0
    fi
    sleep 30
  done
  echo 'Desktop manifest did not reach the requested commit' >&2
  exit 1
fi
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
