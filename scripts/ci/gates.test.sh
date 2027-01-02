#!/usr/bin/env bash
# Exercise the workflow's actual shell steps and preflight with offline GitHub responses.
set -euo pipefail
temp=$(mktemp -d)
trap 'rm -rf "$temp"' EXIT
export GITHUB_OUTPUT="$temp/output"
step() {
  awk -v title="$1" '
    $0 == "      - name: " title { found=1 }
    found && /^        run: \|$/ { emit=1; next }
    emit && /^          / { print substr($0,11); next }
    emit { exit }
  ' .github/workflows/ci.yml
}
step "Select checks" >"$temp/plan"
step "Require all selected jobs" >"$temp/gate"
test -s "$temp/plan" && test -s "$temp/gate"

export EVENT=pull_request DRAFT=false DOCS=false SCOPE=success
export FOCUSED=skipped LINUX=success PLATFORMS=success
check() {
  local expected=$1
  shift
  if "$@" >"$temp/log" 2>&1; then
    actual=pass
  else
    actual=fail
  fi
  if [[ $expected != "$actual" ]]; then
    cat "$temp/log"
    echo "Expected $expected for $* (case ${CASE:-gate})" >&2
    exit 1
  fi
}
plan() {
  : >"$GITHUB_OUTPUT"
  bash -e "$temp/plan"
  grep -qx "full=$1" "$GITHUB_OUTPUT"
}
plan true
check pass bash -e "$temp/gate"
for bad in skipped failure cancelled; do
  for key in SCOPE LINUX PLATFORMS; do
    check fail env "$key=$bad" bash -e "$temp/gate"
  done
done
DRAFT=true
plan false
check pass env FOCUSED=success LINUX=skipped PLATFORMS=skipped bash -e "$temp/gate"
check fail env FOCUSED=failure LINUX=skipped PLATFORMS=skipped bash -e "$temp/gate"
DRAFT=false DOCS=true
plan false
check pass env LINUX=skipped PLATFORMS=skipped bash -e "$temp/gate"
check fail env DOCS= bash -e "$temp/gate"
EVENT=workflow_dispatch DOCS='' DRAFT=''
plan true
check pass bash -e "$temp/gate"
EVENT=merge_group DOCS=true DRAFT=
plan true
check pass env FOCUSED=skipped LINUX=success PLATFORMS=success bash -e "$temp/gate"
check fail env FOCUSED=success LINUX=success PLATFORMS=success bash -e "$temp/gate"
for bad in skipped failure cancelled; do
  for key in SCOPE LINUX PLATFORMS; do
    check fail env "$key=$bad" bash -e "$temp/gate"
  done
done
DOCS=false
plan true
check pass env FOCUSED=skipped LINUX=success PLATFORMS=success bash -e "$temp/gate"

export GITHUB_REPOSITORY=example/project GITHUB_REF=refs/heads/main
GITHUB_SHA=$(git rev-parse HEAD)
tree=$(git rev-parse 'HEAD^{tree}')
head=$(printf '%040d' 1)
tested=$(printf '%040d' 2)
export GITHUB_SHA tree head tested CASE
# The independent list in workflows.test.mjs is checked against both the
# required-step filter and the actual CI job.
steps=$(sed -n '/^const REQUIRED_COMPREHENSIVE_STEPS = /,/^];/p' scripts/ci/workflows.test.mjs |
  sed -n 's/^  "\(.*\)",$/\1/p' | jq -Rn '[inputs | {name:., conclusion:"success"}]')
export steps
gh() {
  case "$2" in
    */commits/*/pulls\?*)
      jq -n '[{number:12,merged_at:"today",merge_commit_sha:env.GITHUB_SHA,
        base:{ref:"main",repo:{full_name:env.GITHUB_REPOSITORY}},head:{sha:env.head}}]
        | if env.CASE=="unmerged" then .[0].merged_at=null else . end
        | if (env.CASE|startswith("queue")) then [] else . end' ;;
    */git/commits/*)
      jq -n '{sha:env.tested,tree:{sha:env.tree},parents:[{}, {sha:env.head}]}
        | if env.CASE=="tree" then .tree.sha="wrong"
          elif env.CASE=="parent" then .parents[1].sha="wrong" else . end' ;;
    */actions/workflows/ci.yml/runs\?*)
      if [[ $2 == *event=workflow_dispatch* && $CASE != manual* ]]; then
        echo '{"workflow_runs":[]}'
        return
      fi
      if [[ $2 == *event=merge_group* && $CASE != queue* ]]; then
        echo '{"workflow_runs":[]}'
        return
      fi
      jq -n '{workflow_runs:[{id:123,run_attempt:2,status:"completed",conclusion:"success",
        event:"pull_request",head_sha:env.head}]}
        | if (env.CASE|startswith("queue")) then .workflow_runs[0] +=
            {event:"merge_group",head_sha:env.GITHUB_SHA,
             head_branch:"gh-readonly-queue/main/pr-12-abcdef"}
          elif (env.CASE|startswith("manual")) then .workflow_runs[0] +=
            {event:"workflow_dispatch",head_sha:env.GITHUB_SHA,head_branch:"main"} else . end
        | if env.CASE=="queue-sha" then .workflow_runs[0].head_sha="wrong"
          elif env.CASE=="manual-branch" then .workflow_runs[0].head_branch="feature"
          elif env.CASE=="manual-stale" then .workflow_runs[0].head_sha="wrong"
          elif env.CASE=="tip" then .workflow_runs[0].head_sha="wrong" else . end' ;;
    */actions/runs/123/attempts/2/jobs\?*)
      jq -n 'def job($n): {name:$n,status:"completed",conclusion:"success"};
        {jobs:[job("validate"),job(if (env.CASE=="manual" or (env.CASE|startswith("queue")))
          then "candidate 0 "+env.GITHUB_SHA else "candidate 12 "+env.tested end),
          (job("comprehensive") + {steps:(env.steps|fromjson)}),
          job("platform package (darwin/x64)"),job("platform package (darwin/arm64)"),
          job("platform package (linux/arm64)"),job("platform package (linux/x64)"),
          job("platform package (win32/x64)")]}
        | if env.CASE=="missing" or env.CASE=="queue-missing" then del(.jobs[-1])
          elif env.CASE=="duplicate" then .jobs += [.jobs[-1]]
          elif env.CASE=="skip" or env.CASE=="queue-skip" then .jobs[2].steps[0].conclusion="skipped"
          elif env.CASE=="failed" then .jobs[-1].conclusion="failure"
          elif env.CASE=="gate" then .jobs[0].conclusion="cancelled"
          elif env.CASE=="queue-gate" then .jobs[0].conclusion="failure"
          elif env.CASE=="candidate" then .jobs[1].name="candidate 7 "+env.tested
          elif env.CASE=="queue-candidate" then .jobs[1].name="candidate 12 "+env.GITHUB_SHA
          elif env.CASE=="queue-candidate-sha" then .jobs[1].name="candidate 0 "+env.tested
          else . end' ;;
    *) return 1 ;;
  esac
}
export -f gh
for CASE in manual squash queue; do check pass bash scripts/ci/release-evidence.sh; done
for CASE in manual-branch manual-stale unmerged tip tree parent missing duplicate skip failed gate candidate \
  queue-missing queue-skip queue-gate queue-candidate queue-candidate-sha queue-sha; do
  check fail bash scripts/ci/release-evidence.sh
done
echo 'Merge gate and release checks passed'
