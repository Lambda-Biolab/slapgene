# Run SlapGene from source

Install Git, Node.js `24.13.1` and npm `11.8.0`. Run these commands in a
desktop session with a display.

```sh
git clone https://github.com/Lambda-Biolab/slapgene.git
cd slapgene
npm ci --legacy-peer-deps
npm run dev
```

The last command builds the desktop app and opens a window. If you already
have a checkout, start with `npm ci` and include the flag shown above.

The editor source is included in the repository. One of its dependencies
declares an older React peer range. The install flag keeps the locked versions
while allowing that combination. Avoid changing the lockfile during setup.

## Everyday commands

Run these from the repository root.

| Task | Command |
| --- | --- |
| Start the app | `npm run dev` |
| Run workspace unit tests | `npm test` |
| Check a workspace, for example Formats | `npm run formats:check` |
| Check lint, formatting, types and unit tests | `npm run check` |
| Build the desktop bundles | `npm run build` |
| Build and run the Electron suite | `npm run desktop:e2e` |
| Verify vendored editor files | `make vendor-check` |
| Verify artwork | `make assets-check` |

With Make installed, `make e2e` builds and runs the Electron suite. On Linux
without a display it uses `xvfb-run` if available. The optional
[pre-commit hooks](.pre-commit-config.yaml) use Python's `pre-commit`.

Read [Contributing](CONTRIBUTING.md) before opening a PR. See the
[architecture](ARCHITECTURE.md) for where to change code and
[checks and releases](docs/development/checks-and-releases.md) for CI and
packaging commands.
