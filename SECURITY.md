# Security policy

## Supported versions

SlapGene is a private development preview. No release is published and no
platform is qualified for users, so there is no list of supported released
versions.

| Version | Supported |
| --- | --- |
| Current development checkout | Reports accepted against the tested commit SHA |
| Published releases | None published |

## Reporting a vulnerability privately

Do not disclose vulnerability details in a public issue, discussion, pull
request, commit or code sample. Report privately through GitHub private
vulnerability reporting for this repository when it is enabled:

1. Open the repository on GitHub and select the **Security** tab.
2. Under **Advisories**, select **Report a vulnerability**.
3. Submit the report in the private advisory form so only the reporter and the
   repository maintainers can see it.

Include the affected component or file, the commit SHA, the environment, the
impact, steps to reproduce and any suggested fix or mitigation. Redact real
research data, personal information, credentials and project files that are not
needed to demonstrate the issue.

## Unavailable private channel

If the **Report a vulnerability** button is not available, GitHub private
vulnerability reporting is not enabled for the repository. That is an owner
setup prerequisite, not permission to disclose the details elsewhere. Before
the repository is published or accepts reports, its owner must confirm that
private vulnerability reporting is enabled on the destination GitHub
repository; repository settings cannot be verified from this checkout.

When the channel is unavailable, do not post vulnerability details publicly.
At most, open a public issue asking the owner to enable private vulnerability
reporting, with no vulnerability details in the issue. This policy does not
publish an alternate email address or other private contact.

## Scope

This policy covers SlapGene first-party code, its packaging scripts, its
workflows and the desktop application. The vendored OVE source under `web/ove/`
retains its own MIT license and may also be affected upstream; report privately
here so the maintainers can coordinate with upstream where needed.

Maintainers will use the private advisory to triage and coordinate disclosure.
No response-time or disclosure deadline is promised here. Dependency audits,
SBOM verification and pinned-action checks in CI are preventive controls; they
do not replace private reporting for a suspected vulnerability.
