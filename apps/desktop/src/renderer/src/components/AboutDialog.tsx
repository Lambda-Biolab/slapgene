/**
 * About SlapGene and the third-party licences surface (R8j).
 *
 * Three tabs share one dialog because they answer one question: what is this
 * build, what does it owe, and what data does it ship. The build facts come
 * from the shell-info IPC reply and the licence inventory from the read-only
 * channel main serves out of the bundled resources. The renderer never sees a
 * filesystem path, reads no file itself and makes no network request; the
 * Electron/Chromium notice files are named by their artifact-relative location
 * instead of being opened.
 */
import { useState, type JSX, type MouseEvent, type ReactNode } from "react";
import type { ShellInfoState } from "../use-shell-info";
import type { LicenceInventoryState } from "../use-licence-inventory";
import { useDialogFocus } from "../dialog-focus";
import { EXTERNAL_LINKS } from "../../../shared/external-links";
import {
  LICENCE_GROUP_LABELS,
  groupedComponents,
  verdictLabel,
  type LicenceComponent,
  type LicenceData,
  type LicenceGroup,
} from "../licences";

export const ABOUT_TABS = ["about", "licences", "attribution"] as const;

export type AboutTab = (typeof ABOUT_TABS)[number];

const TAB_LABELS: Readonly<Record<AboutTab, string>> = Object.freeze({
  about: "About",
  licences: "Third-party licences",
  attribution: "Data and attribution",
});

interface AboutDialogProps {
  readonly initialTab: AboutTab;
  readonly info: ShellInfoState;
  readonly inventory: LicenceInventoryState;
  readonly onClose: () => void;
}

function Fact({
  label,
  value,
  testId,
}: {
  readonly label: string;
  readonly value: string;
  readonly testId?: string;
}): JSX.Element {
  return (
    <>
      <dt>{label}</dt>
      <dd {...(testId === undefined ? {} : { "data-testid": testId })}>{value}</dd>
    </>
  );
}

function UnknownFacts({ reason }: { readonly reason: string }): JSX.Element {
  return <p className="modal__error">{reason}</p>;
}

function ExternalLink({
  url,
  testId,
  label,
  children,
}: {
  readonly url: string;
  readonly testId: string;
  readonly label?: string;
  readonly children: ReactNode;
}): JSX.Element {
  const openInBrowser = (event: MouseEvent<HTMLAnchorElement>): void => {
    event.preventDefault();
    const bridge = window.slapgene;
    if (bridge !== undefined) {
      void bridge.openExternal(url);
    }
  };
  return (
    <a
      className="about-dialog__link"
      href={url}
      data-testid={testId}
      {...(label === undefined ? {} : { "aria-label": label })}
      onClick={openInBrowser}
      rel="noreferrer"
      title="Opens in your default web browser"
    >
      {children}
    </a>
  );
}

function VersionFacts({ info }: { readonly info: ShellInfoState }): JSX.Element {
  if (info.status !== "ready") {
    return (
      <UnknownFacts
        reason={
          info.status === "loading"
            ? "Reading the shell facts from the main process…"
            : info.message
        }
      />
    );
  }
  return (
    <dl className="about-dialog__facts" data-testid="about-versions">
      <Fact label="Product" value={info.info.name} testId="about-product" />
      <Fact label="Version" value={info.info.version} testId="about-version" />
      <Fact label="Build" value={info.info.buildId} testId="about-build-id" />
      <Fact label="Platform" value={info.info.platform} testId="about-platform" />
      <Fact label="Electron" value={info.info.runtime.electron} testId="about-electron" />
      <Fact label="Chromium" value={info.info.runtime.chrome} testId="about-chrome" />
      <Fact label="Node.js" value={info.info.runtime.node} testId="about-node" />
    </dl>
  );
}

function SecurityFacts({ info }: { readonly info: ShellInfoState }): JSX.Element {
  if (info.status !== "ready") {
    return <UnknownFacts reason="The security posture is reported by the main process." />;
  }
  const security = info.info.security;
  return (
    <dl className="about-dialog__facts" data-testid="about-security">
      <Fact
        label="Context isolation"
        value={security.contextIsolation ? "On" : "Off"}
        testId="about-context-isolation"
      />
      <Fact label="OS sandbox" value={security.sandbox ? "On" : "Off"} testId="about-sandbox" />
      <Fact
        label="Node integration"
        value={security.nodeIntegration ? "On" : "Off"}
        testId="about-node-integration"
      />
      <Fact
        label="Network"
        value={security.networkDenied ? "Denied (offline)" : "Allowed"}
        testId="about-network"
      />
      <Fact
        label="Telemetry"
        value={security.telemetry ? "Enabled" : "None"}
        testId="about-telemetry"
      />
    </dl>
  );
}

function InventoryNotice({
  inventory,
}: {
  readonly inventory: LicenceInventoryState;
}): JSX.Element {
  if (inventory.status === "error") {
    return (
      <p className="modal__error" role="alert" data-testid="licence-inventory-error">
        {inventory.message}
      </p>
    );
  }
  return <p className="modal__hint">Reading the bundled licence inventory…</p>;
}

function RuntimeNoticeTable({ data }: { readonly data: LicenceData }): JSX.Element {
  return (
    <table className="about-dialog__table" data-testid="licences-runtime">
      <caption>Electron and Chromium runtime obligations</caption>
      <thead>
        <tr>
          <th scope="col">Component</th>
          <th scope="col">Version</th>
          <th scope="col">Licence</th>
          <th scope="col">Notice instrument</th>
        </tr>
      </thead>
      <tbody>
        {data.runtime.map((entry) => (
          <tr key={entry.component}>
            <td>{entry.component}</td>
            <td>{entry.version}</td>
            <td>{entry.licence}</td>
            <td>{entry.instrument}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function LicenceRow({ component }: { readonly component: LicenceComponent }): JSX.Element {
  return (
    <tr data-testid="licence-row" data-verdict={component.verdict} data-group={component.group}>
      <td>
        <code>{component.name}</code>
      </td>
      <td>{component.version}</td>
      <td>{component.licence}</td>
      <td>{component.shipsIn}</td>
      <td>{component.source}</td>
      <td>
        <span className={`about-dialog__verdict about-dialog__verdict--${component.verdict}`}>
          {verdictLabel(component.verdict)}
        </span>
        {component.duty !== null && <span className="about-dialog__duty">{component.duty}</span>}
      </td>
    </tr>
  );
}

function LicenceGroupSection({
  group,
  components,
}: {
  readonly group: LicenceGroup;
  readonly components: readonly LicenceComponent[];
}): JSX.Element {
  return (
    <section className="about-dialog__group" data-testid={`licence-group-${group}`}>
      <h3>
        {LICENCE_GROUP_LABELS[group]} <span>({components.length})</span>
      </h3>
      {components.length === 0 ? (
        <p className="modal__hint">No package is classified in this group.</p>
      ) : (
        <table className="about-dialog__table">
          <thead>
            <tr>
              <th scope="col">Package</th>
              <th scope="col">Version</th>
              <th scope="col">Licence</th>
              <th scope="col">Ships in</th>
              <th scope="col">Source</th>
              <th scope="col">Status</th>
            </tr>
          </thead>
          <tbody>
            {components.map((component) => (
              <LicenceRow
                key={`${component.source}:${component.name}@${component.version}`}
                component={component}
              />
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}

function AboutTabContent({
  info,
  inventory,
}: {
  readonly info: ShellInfoState;
  readonly inventory: LicenceInventoryState;
}): JSX.Element {
  return (
    <>
      <div className="about-dialog__identity">
        <div className="about-dialog__logo-frame">
          <img
            className="about-dialog__logo about-dialog__logo--light"
            src="./slapgene.svg"
            alt="SlapGene logo: a fist holding a teal pipette beside the SlapGene wordmark"
            data-testid="about-logo-light"
          />
          <img
            className="about-dialog__logo about-dialog__logo--dark"
            src="./slapgene-dark.svg"
            alt=""
            aria-hidden="true"
            data-testid="about-logo-dark"
          />
        </div>
        <div className="about-dialog__identity-text">
          <h3 className="about-dialog__product" data-testid="about-heading">
            {info.status === "ready" ? info.info.name : "SlapGene"}
          </h3>
          <p className="about-dialog__tagline">Open-source sequence editing that slaps.</p>
          <div className="about-dialog__brands" data-testid="about-publishers">
            <ExternalLink
              url={EXTERNAL_LINKS.lambdaBiolab}
              testId="about-lambda-biolab-link"
              label="Lambda Biolab on GitHub"
            >
              <img
                className="about-dialog__brand-logo"
                src="./lambda-biolab.png"
                alt=""
                aria-hidden="true"
                data-testid="about-lambda-biolab-logo"
              />
              <span>Lambda Biolab</span>
            </ExternalLink>
            <ExternalLink
              url={EXTERNAL_LINKS.lambConsulting}
              testId="about-lamb-consulting-link"
              label="Lamb Consulting website"
            >
              <span className="about-dialog__wordmark">Lamb Consulting</span>
            </ExternalLink>
          </div>
          <p className="about-dialog__note" data-testid="about-not-feature-complete">
            Not feature complete. Commands without an implementation are marked Unavailable.
          </p>
        </div>
      </div>
      <div className="about-dialog__columns">
        <section className="about-dialog__panel">
          <h4>Build</h4>
          <VersionFacts info={info} />
        </section>
        <section className="about-dialog__panel">
          <h4>Security posture</h4>
          <SecurityFacts info={info} />
        </section>
      </div>
      <div className="about-dialog__columns">
        <section className="about-dialog__panel">
          <h4>Credits</h4>
          <p className="about-dialog__note" data-testid="about-credits">
            Created by Antonio Lamb.{" "}
            <ExternalLink url={EXTERNAL_LINKS.contributors} testId="about-contributors-link">
              Contributors on GitHub
            </ExternalLink>
          </p>
          <p className="about-dialog__note" data-testid="about-copyright">
            Copyright 2026 Lambda Biolab.
          </p>
          <p className="about-dialog__note">
            <ExternalLink url={EXTERNAL_LINKS.slapgeneRepository} testId="about-source-link">
              SlapGene source on GitHub
            </ExternalLink>
          </p>
        </section>
        <section className="about-dialog__panel">
          <h4>Licence and acknowledgements</h4>
          <p className="about-dialog__note" data-testid="about-project-licence">
            First-party code is Apache-2.0. The vendored Open Vector Editor retains its MIT licence;
            third-party notices and full licence texts ship with the app.
          </p>
          {inventory.status === "ready" ? (
            <details className="about-dialog__licence-details">
              <summary>Apache-2.0 licence text</summary>
              <pre className="about-dialog__licence-text" data-testid="about-licence-text">
                {inventory.projectLicence}
              </pre>
            </details>
          ) : (
            <InventoryNotice inventory={inventory} />
          )}
          <p className="about-dialog__note" data-testid="about-acknowledgement">
            Thanks to TeselaGen for the Open Vector Editor. SlapGene is not affiliated with,
            endorsed or sponsored by SnapGene, Dotmatics or TeselaGen.
          </p>
        </section>
      </div>
    </>
  );
}

function LicencesTabContent({ data }: { readonly data: LicenceData }): JSX.Element {
  const { totals, groupCounts, inputs, ove } = data;
  return (
    <>
      <p className="about-dialog__note" data-testid="licences-summary">
        {totals.packages} third-party packages across the committed CycloneDX inventories:{" "}
        {totals.allowed} allowed, {totals.allowedWithAttribution} allowed with attribution,{" "}
        {totals.buildTimeOnly} build-time-only/not redistributed, {totals.needsOwnerDecision} need
        an owner decision, {totals.blocked} blocked. Every row below is the generated notices
        document joined to its committed SBOM verdict; none is filtered out.
      </p>
      <p className="modal__hint" data-testid="licences-build-time-note">
        Build-time-only/not redistributed packages remain in the public manifest and lockfile as
        development dependencies; their package code is not shipped by SlapGene, and their exact
        licenses remain recorded.
      </p>
      <RuntimeNoticeTable data={data} />
      <p className="modal__hint" data-testid="licences-runtime-pointer">
        The packaged application copies Electron&apos;s <code>LICENSE</code> and Chromium&apos;s{" "}
        <code>LICENSES.chromium.html</code> into the artifact root, beside the executable. Open
        those two files from the installation directory; this dialog does not read the filesystem.
      </p>
      {ove !== null && (
        <p className="modal__hint" data-testid="licences-ove">
          Vendored editor: <code>{ove.name}</code> {ove.version}, {ove.licence}, based on upstream
          <code data-testid="licences-ove-upstream-revision">{ove.upstreamRevision}</code>. Its
          approved source and patch inventory are recorded under <code>web/ove</code>.
        </p>
      )}
      <section className="about-dialog__group" data-testid="licences-sources">
        <h3>Inventories</h3>
        <table className="about-dialog__table">
          <thead>
            <tr>
              <th scope="col">Inventory</th>
              <th scope="col">SBOM</th>
              <th scope="col">Components</th>
              <th scope="col">Third-party</th>
              <th scope="col">SHA-256</th>
            </tr>
          </thead>
          <tbody>
            {inputs.map((input) => (
              <tr key={input.sbom}>
                <td>{input.label}</td>
                <td>
                  <code>{input.sbom}</code>
                </td>
                <td>{input.components}</td>
                <td>{input.thirdParty}</td>
                <td>
                  <code className="about-dialog__sha">{input.sha256}</code>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>
      <p className="modal__hint" data-testid="licences-group-counts">
        Attribution required {groupCounts.attribution}, notice required {groupCounts.notice},
        build-time only {groupCounts["build-time"]}, reference only {groupCounts.reference}.
      </p>
      {groupedComponents(data).map(({ group, components }) => (
        <LicenceGroupSection key={group} group={group} components={components} />
      ))}
    </>
  );
}

function AttributionTabContent(): JSX.Element {
  return (
    <>
      <h3>Licensing basis actually used</h3>
      <ul className="about-dialog__list" data-testid="attribution-basis">
        <li>
          SlapGene first-party code is Apache-2.0. Third-party components retain their own license
          terms, including the vendored OVE MIT grant and copyright notice.
        </li>
        <li>
          Restriction enzymes: the default map and digest set uses a curated 16-entry catalog of
          public textbook facts. The science package also exports a separate 612-record catalog
          derived from LibreGene with per-record source provenance and attribution in the generated
          data.
        </li>
        <li>
          Codon usage ships only a uniform table. Codon fractions and optimisation tables are
          caller-supplied; no Kazusa TSV is bundled.
        </li>
        <li>
          RNA secondary structure is a clean-room TypeScript port of the MIT-licensed{" "}
          <code>seqfold</code> 0.10.2 (Lattice Automation), and that MIT notice travels with the
          port. Seqfold is the derivation oracle; the port matches it exactly on every finite
          fixture and records the measured ViennaRNA divergence as an approximation.
        </li>
      </ul>
      <h3>Development oracles that are not shipped</h3>
      <ul className="about-dialog__list" data-testid="attribution-oracles">
        <li>
          <code>primer3-py</code> 2.3.0 is GPL-2.0 and stays in the legacy Python environment as an
          offline thermodynamics oracle. It is not a dependency of the Electron artifact and no
          primer3 source, table or binary is bundled.
        </li>
        <li>
          <code>ViennaRNA</code> 2.7.2 carries non-OSI custom terms and stays in the legacy
          reference environment as an oracle. It is not bundled and no ViennaRNA source or parameter
          file is copied into the rewrite.
        </li>
        <li>
          The clean-room oligo thermodynamics lane (R5g) does not change that: it implements
          published stacking parameters itself, and adds neither package.
        </li>
      </ul>
    </>
  );
}

export function AboutDialog({
  initialTab,
  info,
  inventory,
  onClose,
}: AboutDialogProps): JSX.Element {
  const [tab, setTab] = useState<AboutTab>(initialTab);
  const dialogRef = useDialogFocus(onClose);

  return (
    <div className="modal-backdrop" role="presentation">
      <section
        ref={dialogRef}
        tabIndex={-1}
        className="modal modal--wide about-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="about-dialog-title"
        data-testid="about-dialog"
      >
        <header className="modal__header">
          <h2 id="about-dialog-title">About SlapGene</h2>
          <button type="button" className="link-button" onClick={onClose}>
            Close
          </button>
        </header>
        <nav className="about-dialog__tabs" role="tablist" aria-label="About sections">
          {ABOUT_TABS.map((candidate) => (
            <button
              key={candidate}
              type="button"
              role="tab"
              id={`about-tab-${candidate}`}
              aria-controls="about-content"
              aria-selected={tab === candidate}
              className={
                tab === candidate
                  ? "about-dialog__tab about-dialog__tab--active"
                  : "about-dialog__tab"
              }
              data-testid={`about-tab-${candidate}`}
              onClick={() => {
                setTab(candidate);
              }}
            >
              {TAB_LABELS[candidate]}
            </button>
          ))}
        </nav>
        <div
          className="about-dialog__content"
          id="about-content"
          role="tabpanel"
          aria-labelledby={`about-tab-${tab}`}
          data-tab={tab}
          tabIndex={0}
        >
          {tab === "about" && <AboutTabContent info={info} inventory={inventory} />}
          {tab === "licences" &&
            (inventory.status === "ready" ? (
              <LicencesTabContent data={inventory.data} />
            ) : (
              <InventoryNotice inventory={inventory} />
            ))}
          {tab === "attribution" && <AttributionTabContent />}
        </div>
        <div className="modal__footer">
          <button type="button" className="primary-button" onClick={onClose}>
            Close
          </button>
        </div>
      </section>
    </div>
  );
}
