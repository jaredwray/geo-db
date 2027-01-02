#!/usr/bin/env bash
# Run one step of the weekly geo-db build on a trusted Linux runner.
# R2 keeps the full log. The workflow log shows only a summary, and the last lines of a failure.
set -euo pipefail
umask 077
action=${1:?execution action required}
case "$action" in
  admit | build | compare | publish | recover | cancel | fail) ;;
  *) echo "The action must be admit, build, compare, publish, recover, cancel, or fail." >&2; exit 2 ;;
esac
for key in CLOUDFLARE_ACCOUNT_ID R2_ACCESS_KEY_ID R2_SECRET_ACCESS_KEY GEO_DB_EXECUTION_ID; do
  [[ -n ${!key:-} ]] || { echo "Set $key." >&2; exit 2; }
done
root=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
GEO_DB_SETTINGS_JSON=$(jq -ce --arg account "$CLOUDFLARE_ACCOUNT_ID" \
  '.storage.endpoint = "https://\($account).r2.cloudflarestorage.com"' \
  "$root/packages/geoip-db/config/weekly-build.json")
export GEO_DB_SETTINGS_JSON
setting() { jq -r "$1" <<< "$GEO_DB_SETTINGS_JSON"; }
summary() { printf '%s\n' "$@" | tee -a "${GITHUB_STEP_SUMMARY:-/dev/null}"; }

work=$(mktemp -d "${RUNNER_TEMP:-/tmp}/geo-db.XXXXXXXX")
trap 'rm -rf "$work"' EXIT
log="$work/console.log"
result="$work/result.json"
export GEO_DB_WORKSPACE="$work"

deadline=600
case "$action" in
  compare) deadline=1200 ;;
  build | publish | recover)
    deadline=$(setting .resources.timeoutSeconds)
    scratch=$(setting .resources.scratchGiB)
    memory=$(setting .resources.memoryMiB)
    disk=$(($(df -Pk "$work" | awk 'END { print $4 }') / 1048576))
    ram=$(($(awk '/^MemTotal:/ { print $2 }' /proc/meminfo) / 1024))
    summary "Runner: $disk GiB of free disk, $ram MiB of memory."
    ((disk >= scratch)) || { echo "The build needs $scratch GiB of free disk." >&2; exit 1; }
    ((ram >= memory)) || { echo "The build needs $memory MiB of memory." >&2; exit 1; }
    ;;
esac
if [[ $action == admit ]]; then
  : "${GEO_DB_CREATED_AT:?run creation time required}"
  mode=${GEO_DB_MODE:-}
  if [[ -z $mode ]]; then
    mode=$(setting 'if .publicationEnabled then "publish" else "build" end')
  fi
  GEO_DB_INVOCATION_JSON=$(jq -cn --arg at "$GEO_DB_CREATED_AT" --arg run "$GITHUB_RUN_ID" \
    --arg attempt "$GITHUB_RUN_ATTEMPT" --arg mode "$mode" --arg replay "${GEO_DB_REPLAY_ID:-}" \
    --arg event "$GITHUB_EVENT_NAME" '{
      trigger: (if $event == "schedule" then "schedule" else "manual" end),
      order: {createdAt: $at, runId: $run, runAttempt: $attempt},
      mode: $mode,
      replayReleaseId: (if $replay == "" then null else $replay end)
    }')
  export GEO_DB_INVOCATION_JSON
fi

cd "$root"
execution=(node --import tsx packages/geoip-db/scripts/run-execution.ts)
status=0
GEO_DB_RESULT_PATH="$result" timeout --signal=TERM --kill-after=30 "$deadline" \
  "${execution[@]}" "$action" > "$log" 2>&1 || status=$?

if [[ -f $result ]]; then
  case "$action" in
    admit)
      ticket=$(jq -ce '.result | {releaseId, requestSha256, executionSha256}' "$result")
      printf 'ticket=%s\nmode=%s\n' "$ticket" "$mode" >> "${GITHUB_OUTPUT:-/dev/null}"
      summary "Release $(jq -r .releaseId <<< "$ticket"), mode $mode."
      # These two lines have only counts and dates. Do not show the full log, because it is private.
      sed -n 's/^\(Benchmark import: .*\)$/\1/p; s/^Benchmark warning: /::warning::/p' "$log"
      ;;
    build)
      summary "$(jq -r '.result.result
        | "Build status: \(.status // "failed"). Last stage: \(.stage // "none"). Assessment: \(.verdict // "none").",
          "", "| Stage | Seconds |", "| --- | --- |",
          ((.timingsMs // {}) | to_entries[] | "| \(.key) | \(.value / 1000 | ceil) |"),
          "", "| File | Bytes |", "| --- | --- |",
          ((.files // {}) | to_entries[] | "| \(.key) | \(.value.bytes) |")' "$result")"
      metrics=$(find "$work" -name build-metrics.json -print -quit)
      if [[ -n $metrics ]]; then
        summary "" "$(jq -r '"Peak memory: \(.peakRssBytes / 1048576 | ceil) MiB. Peak scratch: \(.peakScratchBytes / 1048576 | ceil) MiB."' "$metrics")"
      fi
      if [[ $(jq -r '.result.result.status' "$result") == incomplete ]]; then
        echo "::warning::The build is complete, but it cannot be published. The release policy or the benchmark has no approval."
      fi
      ;;
  esac
elif ((status == 0)); then
  status=1
fi
if ((status != 0)); then
  echo "The geo-db $action step failed with exit code $status. These are the last lines of its log:" >&2
  tail -n 20 "$log" >&2
  if [[ $action == compare ]]; then
    echo "::warning::This release has no comparison with other databases. The site shows the results of an earlier release."
  fi
fi
if ! GEO_DB_LOG_ACTION=$action timeout --signal=TERM --kill-after=10 120 \
  "${execution[@]}" log > "$work/log-result" 2>&1; then
  echo "The step could not save its log to R2:" >&2
  tail -n 5 "$work/log-result" >&2
  if ((status == 0)); then status=1; fi
fi
exit "$status"
