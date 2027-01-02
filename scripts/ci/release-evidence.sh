#!/usr/bin/env bash
# Accept one complete run for this exact main tree. Never consume PR artifacts.
set -euo pipefail
repo="repos/${GITHUB_REPOSITORY:?}"
sha=${GITHUB_SHA:?}
[[ ${GITHUB_REF:?} == refs/heads/main && $(git rev-parse HEAD) == "$sha" ]] || exit 1
tree=$(git rev-parse 'HEAD^{tree}')

verify_runs() {
  local event=$1 head=$2 number=$3 runs id attempt candidate tested commit
  runs=$(gh api "$repo/actions/workflows/ci.yml/runs?event=$event&head_sha=$head&status=success&per_page=100") || return 1
  while read -r id attempt; do
    [[ $id =~ ^[0-9]+$ && $attempt =~ ^[0-9]+$ ]] || continue
    # Never mix jobs from different runs or partial reruns.
    candidate=$(gh api "$repo/actions/runs/$id/attempts/$attempt/jobs?per_page=100" |
      jq -er -f scripts/ci/complete-run.jq) || continue
    if [[ $event == workflow_dispatch || $event == merge_group ]]; then
      [[ $candidate == "candidate 0 $sha" ]] || continue
    else
      [[ $candidate =~ ^candidate\ $number\ ([a-f0-9]{40})$ ]] || continue
      tested=${BASH_REMATCH[1]}
      # GitHub checks out refs/pull/N/merge. Its commit ID normally changes
      # on squash. Verify the actual tree AND the tested branch tip.
      commit=$(gh api "$repo/git/commits/$tested") || continue
      jq -e --arg tested "$tested" --arg head "$head" --arg tree "$tree" '
        .sha == $tested and .tree.sha == $tree and
        (.parents | length == 2) and .parents[1].sha == $head
      ' <<< "$commit" >/dev/null || continue
    fi
    echo "Verified $event CI run $id attempt $attempt for $sha (tree $tree)"
    return 0
  done < <(jq -r --arg event "$event" --arg head "$head" '
    .workflow_runs[] | select(.event == $event and .status == "completed" and
      .conclusion == "success" and .head_sha == $head and
      ($event != "workflow_dispatch" or .head_branch == "main")) |
      "\(.id) \(.run_attempt)"' <<< "$runs")
  return 1
}

# Explicit recovery for expired evidence, docs-only merges, merge queue groups and changed trees.
if verify_runs workflow_dispatch "$sha" 0; then exit 0; fi
# A merge group that passed CI and landed on main validates this exact commit.
if verify_runs merge_group "$sha" 0; then exit 0; fi

pulls=$(gh api "$repo/commits/$sha/pulls?per_page=100")
while read -r number head; do
  [[ $number =~ ^[0-9]+$ && $head =~ ^[a-f0-9]{40}$ ]] || continue
  if verify_runs pull_request "$head" "$number"; then exit 0; fi
done < <(jq -r --arg sha "$sha" --arg repo "$GITHUB_REPOSITORY" '
  .[] | select(.merged_at != null and .merge_commit_sha == $sha and
    .base.ref == "main" and .base.repo.full_name == $repo) |
    "\(.number) \(.head.sha)"' <<< "$pulls")

echo "::error::Missing complete CI evidence for $sha. Run CI manually on main for that commit, then retry Release."
exit 1
