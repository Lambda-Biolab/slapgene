#!/usr/bin/env bash
# Run locally as a repository administrator. No CI token gets admin permissions.
set -euo pipefail
repo=Lambda-Biolab/slapgene
if [[ $# != 2 || ! $1 =~ ^[0-9]+$ || ! $2 =~ ^--(preview|apply)$ ]]; then
  echo "Usage: bash scripts/ci/protect-main.sh PR_NUMBER --preview|--apply" >&2
  exit 2
fi
pr=$(gh api "repos/$repo/pulls/$1")
head=$(jq -er 'select(.base.ref=="main" and .draft==false) | .head.sha' <<< "$pr")
# Bind the required check to the Actions app that actually ran it.
app=$(gh api "repos/$repo/commits/$head/check-runs?check_name=validate" |
  jq -er '[.check_runs[] | select(.name=="validate" and .app.slug=="github-actions"
    and .conclusion=="success") | .app.id] | unique | select(length==1) | .[0] | numbers')
policy=$(jq -n --argjson app "$app" '{
  name:"SlapGene main", target:"branch", enforcement:"active", bypass_actors:[],
  conditions:{ref_name:{include:["refs/heads/main"],exclude:[]}},
  rules:[
    {type:"deletion"}, {type:"non_fast_forward"},
    {type:"pull_request",parameters:{
      allowed_merge_methods:["squash","merge","rebase"],
      required_approving_review_count:0, dismiss_stale_reviews_on_push:false,
      require_code_owner_review:false, require_last_push_approval:false,
      required_review_thread_resolution:true
    }},
    {type:"required_status_checks",parameters:{
      strict_required_status_checks_policy:true,
      required_status_checks:[{context:"validate",integration_id:$app}]
    }}
  ]
}')
if [[ $2 == --preview ]]; then
  echo "$policy"
  exit 0
fi
existing=$(gh api --paginate "repos/$repo/rulesets" --jq '.[] | select(.name=="SlapGene main") | .id')
if [[ -n $existing ]]; then
  echo "SlapGene main ruleset already exists ($existing). Inspect it in Settings before changing it."
  exit 1
fi
gh api --method POST "repos/$repo/rulesets" --input - <<< "$policy"
