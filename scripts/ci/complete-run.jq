# One successful validation and all required work in the SAME workflow attempt.
def passed: .status == "completed" and .conclusion == "success";
select([.jobs[] | select(.name == "validate")] | length == 1 and all(.[]; passed))
| select([.jobs[] | select(.name | startswith("candidate "))] | length == 1 and all(.[]; passed))
| [.jobs[] | select(.name == "comprehensive")] as $comprehensive
| [.jobs[] | select(.name | startswith("platform package ("))] as $platforms
| select(($comprehensive | length) == 1)
| select(($platforms | map(.name) | sort) == [
    "platform package (darwin/arm64)",
    "platform package (darwin/x64)",
    "platform package (linux/arm64)",
    "platform package (linux/x64)",
    "platform package (win32/x64)"
  ])
| select(all($platforms[]; .status == "completed" and .conclusion == "success"))
| $comprehensive[0] as $job
| select($job.status == "completed" and $job.conclusion == "success")
| select([
    "Run CI workflow and classifier tests",
    "Validate full product (comprehensive gate)",
    "Enforce workspace coverage thresholds",
    "Audit dependencies and production runtime",
    "Verify generated SBOMs, licence texts and notices",
    "Install Electron runtime libraries and Xvfb",
    "Install AppArmor profile for the checkout Electron",
    "Install Electron binary",
    "Build formats and desktop bundles",
    "Run full Electron regression",
    "Verify Linux package (comprehensive gate)",
    "Install AppArmor profile for the packaged Electron",
    "Run packaged Electron smoke (comprehensive gate)"
  ] as $required
  | all($required[]; . as $name | any($job.steps[]?; .name == $name and .conclusion == "success")))
| .jobs[] | select(.name | startswith("candidate ")) | .name
