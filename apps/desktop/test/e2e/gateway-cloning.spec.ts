/**
 * Gateway cloning real-Electron journeys.
 *
 * Synthetic GenBank fixtures carry documented att-site feature labels and
 * synthetic att sequences duplicated as independent literals from the public
 * chemistry manifest; no renderer module is imported for expectations. The
 * specs drive the real Actions submenu, the one Gateway dialog for BP, LR 1-4
 * and BP+LR 1-2, exact products/annotations/History, intermediate creation
 * order, `.sdna` save/reopen, refusals/cancel/stale/range/circular states,
 * explicit site declaration and the compact dark layout.
 */
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  _electron as electron,
  expect,
  test,
  type ElectronApplication,
  type Locator,
  type Page,
} from "@playwright/test";
import { forceExit } from "./force-exit";

const APP_ROOT = path.resolve(__dirname, "../..");
const BUILD_ID = "gateway-cloning-e2e";
const WINDOW_SIZE = { width: 1280, height: 800 } as const;
const COMPACT_SIZE = { width: 960, height: 640 } as const;

const BP_HISTORY_LABEL = "GATEWAY BP CLONING";
const LR_HISTORY_LABEL = "GATEWAY LR CLONING";

type AttKind = "attB" | "attP" | "attL" | "attR";
type AttVariant = 1 | 2 | 3 | 4 | 5;
type Strand = 1 | -1;
type Topology = "linear" | "circular";

interface SiteDeclaration {
  readonly kind: AttKind;
  readonly variant: AttVariant;
  readonly strand: Strand;
  readonly start: number;
  readonly end: number;
  readonly coreStart: number;
  readonly coreEnd: number;
}

interface Fragment {
  readonly residues: string;
  readonly topology: Topology;
  readonly sites: readonly SiteDeclaration[];
}

interface ResultSiteSpec {
  readonly kind: AttKind;
  readonly variant: AttVariant;
  readonly strand: Strand;
}

interface ProductOracle {
  readonly residues: string;
  readonly sites: readonly SiteDeclaration[];
}

const P_LEFT = "AAATAATGATTTTATTTTGACTGATAGTGACCTGTTCGTTGCAACAAATTGATAAGCAATGCTTTTTTATAATGCCAAC";
const P_RIGHT =
  "TGAACGAGAAACGTAAAATGATATAAATATCAATATATTAAATTAGATTTTGCATAAAAAACAGACTACATAATACTGTAAAACACAACATATCCAGTCACTATGAATCAACTACTTAGATGGTATTAGTGACCTGTA";
const VARIANT_ARMS: Readonly<Record<AttVariant, { core: string; bLeft: string; bRight: string }>> =
  {
    1: { core: "TTTGTACAAAAAAGC", bLeft: "ACAAG", bRight: "AGGCT" },
    2: { core: "TTTGTACAAGAAAGC", bLeft: "ACCAC", bRight: "TGGGT" },
    3: { core: "TTTGTATAATAAAGT", bLeft: "ACAAC", bRight: "TG" },
    4: { core: "TTTGTATAGAAAAGT", bLeft: "ACAAC", bRight: "TG" },
    5: { core: "TTTGTATACAAAAGT", bLeft: "ACAAC", bRight: "TG" },
  };
const COMPLEMENTS: Readonly<Record<string, string>> = { A: "T", C: "G", G: "C", T: "A" };

function reverseComplement(sequence: string): string {
  let result = "";
  for (let index = sequence.length - 1; index >= 0; index -= 1) {
    const base = sequence[index];
    if (base === undefined) throw new Error("missing base");
    const complement = COMPLEMENTS[base];
    if (complement === undefined) throw new Error(`cannot complement ${JSON.stringify(base)}`);
    result += complement;
  }
  return result;
}

function siteGeometry(
  kind: AttKind,
  variant: AttVariant,
): { readonly sequence: string; readonly leftLength: number; readonly rightLength: number } {
  const arms = VARIANT_ARMS[variant];
  const parts = ((): { readonly left: string; readonly right: string } => {
    if (kind === "attB") return { left: arms.bLeft, right: arms.bRight };
    if (kind === "attP") return { left: P_LEFT, right: P_RIGHT };
    if (kind === "attL") return { left: P_LEFT, right: arms.bRight };
    return { left: arms.bLeft, right: P_RIGHT };
  })();
  return {
    sequence: `${parts.left}${arms.core}${parts.right}`,
    leftLength: parts.left.length,
    rightLength: parts.right.length,
  };
}

function siteTop(kind: AttKind, variant: AttVariant, strand: Strand): string {
  const geometry = siteGeometry(kind, variant);
  return strand === 1 ? geometry.sequence : reverseComplement(geometry.sequence);
}

type FragmentPart =
  | string
  | { readonly kind: AttKind; readonly variant: AttVariant; readonly strand: Strand };

function assembleFragment(topology: Topology, parts: readonly FragmentPart[]): Fragment {
  let residues = "";
  const sites: SiteDeclaration[] = [];
  for (const part of parts) {
    if (typeof part === "string") {
      residues += part.toUpperCase();
      continue;
    }
    const sequence = siteTop(part.kind, part.variant, part.strand);
    const geometry = siteGeometry(part.kind, part.variant);
    const start = residues.length;
    const end = start + sequence.length;
    const prefixLength = part.strand === 1 ? geometry.leftLength : geometry.rightLength;
    const coreStart = start + prefixLength;
    const coreEnd = coreStart + 15;
    sites.push({
      kind: part.kind,
      variant: part.variant,
      strand: part.strand,
      start,
      end,
      coreStart,
      coreEnd,
    });
    residues += sequence;
  }
  return { residues, topology, sites };
}

function linearFragment(parts: readonly FragmentPart[]): Fragment {
  return assembleFragment("linear", parts);
}

function circularFragment(parts: readonly FragmentPart[]): Fragment {
  return assembleFragment("circular", parts);
}

function fixtureSiteLabel(site: Pick<SiteDeclaration, "kind" | "variant" | "strand">): string {
  return `${site.kind}${String(site.variant)}${site.strand === -1 ? "r" : ""}`;
}

function oracleProduct(
  host: Fragment,
  sources: readonly Fragment[],
  resultSiteSpecs: readonly ResultSiteSpec[],
): ProductOracle {
  if (resultSiteSpecs.length !== sources.length + 1) {
    throw new Error("oracle expects one more result site than sources");
  }
  let residues = "";
  const sites: SiteDeclaration[] = [];
  const appendSite = (spec: ResultSiteSpec): void => {
    const sequence = siteTop(spec.kind, spec.variant, spec.strand);
    const geometry = siteGeometry(spec.kind, spec.variant);
    const start = residues.length;
    const prefixLength = spec.strand === 1 ? geometry.leftLength : geometry.rightLength;
    const coreStart = start + prefixLength;
    const coreEnd = coreStart + 15;
    residues += sequence;
    sites.push({
      kind: spec.kind,
      variant: spec.variant,
      strand: spec.strand,
      start,
      end: residues.length,
      coreStart,
      coreEnd,
    });
  };
  const firstSpec = resultSiteSpecs[0];
  if (firstSpec === undefined) throw new Error("oracle needs a first result site");
  appendSite(firstSpec);
  sources.forEach((source, index) => {
    const left = source.sites[0];
    const right = source.sites[1];
    if (left === undefined || right === undefined) throw new Error("oracle source needs two sites");
    residues += source.residues.slice(left.end, right.start);
    const nextSpec = resultSiteSpecs[index + 1];
    if (nextSpec === undefined) throw new Error("oracle missing result site");
    appendSite(nextSpec);
  });
  const hostLeft = host.sites[0];
  const hostRight = host.sites[1];
  if (hostLeft === undefined || hostRight === undefined)
    throw new Error("oracle host needs two sites");
  residues += host.residues.slice(hostRight.end) + host.residues.slice(0, hostLeft.start);
  return { residues, sites };
}

const DONOR_PREFIX = "GATTACAGT";
const DONOR_STUFFER = "CGTAGCTAAGCTTCCGGAATT";
const DONOR_SUFFIX = "TTGCAAGGTC";
const INSERT_PREFIX = "ACGTTA";
const INSERT_SUFFIX = "GGATCC";
const DEST_PREFIX = "TTGACAGG";
const DEST_SUFFIX = "CCTGAAGT";
const DEST_STUFFER = "GCTTACGGAATCCTAGGCTA";
const INSERT_BODIES = [
  "ACGTTGCAAGTCCTAGGA",
  "TTGACCGGATAAGCTTCG",
  "CAGTCGATACGGTTAACC",
  "GGCATTACGATCTAGGA",
] as const;
const ENTRY_BACKBONES = [
  "AACCGGTTAGCTAGGATCC",
  "TTGGCCAATCGGTACCTAG",
  "CCGGTTAACGGAATTCCTA",
  "GGAACCCTTAAGGTTCGAT",
] as const;

interface Descriptor {
  readonly leftVariant: AttVariant;
  readonly leftStrand: Strand;
  readonly rightVariant: AttVariant;
  readonly rightStrand: Strand;
  readonly body: string;
}

interface Scheme {
  readonly fragments: readonly Descriptor[];
  readonly expectedSites: readonly ResultSiteSpec[];
}

const SCHEMES: Readonly<Record<1 | 2 | 3 | 4, Scheme>> = {
  1: {
    fragments: [
      { leftVariant: 1, leftStrand: 1, rightVariant: 2, rightStrand: -1, body: INSERT_BODIES[0] },
    ],
    expectedSites: [
      { kind: "attB", variant: 1, strand: 1 },
      { kind: "attB", variant: 2, strand: -1 },
    ],
  },
  2: {
    fragments: [
      { leftVariant: 1, leftStrand: 1, rightVariant: 5, rightStrand: 1, body: INSERT_BODIES[0] },
      { leftVariant: 5, leftStrand: 1, rightVariant: 2, rightStrand: -1, body: INSERT_BODIES[1] },
    ],
    expectedSites: [
      { kind: "attB", variant: 1, strand: 1 },
      { kind: "attB", variant: 5, strand: 1 },
      { kind: "attB", variant: 2, strand: -1 },
    ],
  },
  3: {
    fragments: [
      { leftVariant: 1, leftStrand: 1, rightVariant: 4, rightStrand: -1, body: INSERT_BODIES[0] },
      { leftVariant: 4, leftStrand: -1, rightVariant: 3, rightStrand: 1, body: INSERT_BODIES[1] },
      { leftVariant: 3, leftStrand: 1, rightVariant: 2, rightStrand: -1, body: INSERT_BODIES[2] },
    ],
    expectedSites: [
      { kind: "attB", variant: 1, strand: 1 },
      { kind: "attB", variant: 4, strand: -1 },
      { kind: "attB", variant: 3, strand: 1 },
      { kind: "attB", variant: 2, strand: -1 },
    ],
  },
  4: {
    fragments: [
      { leftVariant: 1, leftStrand: 1, rightVariant: 5, rightStrand: 1, body: INSERT_BODIES[0] },
      { leftVariant: 5, leftStrand: 1, rightVariant: 4, rightStrand: -1, body: INSERT_BODIES[1] },
      { leftVariant: 4, leftStrand: -1, rightVariant: 3, rightStrand: 1, body: INSERT_BODIES[2] },
      { leftVariant: 3, leftStrand: 1, rightVariant: 2, rightStrand: -1, body: INSERT_BODIES[3] },
    ],
    expectedSites: [
      { kind: "attB", variant: 1, strand: 1 },
      { kind: "attB", variant: 5, strand: 1 },
      { kind: "attB", variant: 4, strand: -1 },
      { kind: "attB", variant: 3, strand: 1 },
      { kind: "attB", variant: 2, strand: -1 },
    ],
  },
};

function donorFragment(
  leftVariant: AttVariant,
  leftStrand: Strand,
  rightVariant: AttVariant,
  rightStrand: Strand,
): Fragment {
  return circularFragment([
    DONOR_PREFIX,
    { kind: "attP", variant: leftVariant, strand: leftStrand },
    DONOR_STUFFER,
    { kind: "attP", variant: rightVariant, strand: rightStrand },
    DONOR_SUFFIX,
  ]);
}

function insertFragment(
  leftVariant: AttVariant,
  leftStrand: Strand,
  body: string,
  rightVariant: AttVariant,
  rightStrand: Strand,
): Fragment {
  return linearFragment([
    INSERT_PREFIX,
    { kind: "attB", variant: leftVariant, strand: leftStrand },
    body,
    { kind: "attB", variant: rightVariant, strand: rightStrand },
    INSERT_SUFFIX,
  ]);
}

function destinationFragment(): Fragment {
  return circularFragment([
    DEST_PREFIX,
    { kind: "attR", variant: 1, strand: 1 },
    DEST_STUFFER,
    { kind: "attR", variant: 2, strand: -1 },
    DEST_SUFFIX,
  ]);
}

function entryFragment(
  left: ResultSiteSpec,
  body: string,
  right: ResultSiteSpec,
  backbone: string,
): Fragment {
  return circularFragment([left, body, right, backbone]);
}

function bpExpectedSites(descriptor: Descriptor): readonly [ResultSiteSpec, ResultSiteSpec] {
  return [
    {
      kind: descriptor.leftStrand === 1 ? "attL" : "attR",
      variant: descriptor.leftVariant,
      strand: descriptor.leftStrand,
    },
    {
      kind: descriptor.rightStrand === 1 ? "attR" : "attL",
      variant: descriptor.rightVariant,
      strand: descriptor.rightStrand,
    },
  ];
}

function circularFragmentFromProduct(product: ProductOracle): Fragment {
  return { residues: product.residues, topology: "circular", sites: product.sites };
}

interface GenbankFeature {
  readonly type: string;
  readonly start: number;
  readonly end: number;
  readonly label: string;
  readonly reverse: boolean;
}

function siteFeatures(fragment: Fragment): GenbankFeature[] {
  return fragment.sites.map((site) => ({
    type: "misc_feature",
    start: site.start + 1,
    end: site.end,
    label: fixtureSiteLabel(site),
    reverse: site.strand === -1,
  }));
}

function rangeFeature(type: string, label: string, start0: number, end0: number): GenbankFeature {
  return { type, start: start0 + 1, end: end0, label, reverse: false };
}

function genbank(
  name: string,
  topology: Topology,
  residues: string,
  features: readonly GenbankFeature[],
): string {
  const origin: string[] = [];
  for (let index = 0; index < residues.length; index += 60) {
    const chunk =
      residues
        .slice(index, index + 60)
        .toLowerCase()
        .match(/.{1,10}/gu) ?? [];
    origin.push(`${String(index + 1).padStart(9)} ${chunk.join(" ")}`);
  }
  const sorted = [...features].sort((left, right) => left.start - right.start);
  const featureLines = sorted.flatMap((feature) => {
    const location = feature.reverse
      ? `complement(${String(feature.start)}..${String(feature.end)})`
      : `${String(feature.start)}..${String(feature.end)}`;
    return [
      `     ${feature.type.padEnd(16)}${location}`,
      `                     /label="${feature.label}"`,
    ];
  });
  return [
    `LOCUS       ${name.padEnd(20)}${String(residues.length).padStart(11)} bp    DNA     ${topology} SYN 20-DEC-2026`,
    "DEFINITION  Gateway cloning synthetic fixture.",
    "FEATURES             Location/Qualifiers",
    ...featureLines,
    "ORIGIN",
    ...origin,
    "//",
    "",
  ].join("\n");
}

interface BpWorkspaceFixture {
  readonly donorName: string;
  readonly insertName: string;
  readonly donorPath: string;
  readonly insertPath: string;
  readonly circularInsertName: string;
  readonly circularInsertPath: string;
  readonly rawInsertName: string;
  readonly rawInsertPath: string;
  readonly insertFragment: Fragment;
  readonly oracle: ProductOracle;
  readonly markerName: string;
  readonly markerFeature: GenbankFeature;
}

interface LrWorkspaceFixture {
  readonly entryNames: readonly string[];
  readonly entryPaths: readonly string[];
  readonly destinationName: string;
  readonly destinationPath: string;
  readonly oracle: ProductOracle;
}

interface BpLrWorkspaceFixture {
  readonly insertNames: readonly string[];
  readonly donorNames: readonly string[];
  readonly insertPaths: readonly string[];
  readonly donorPaths: readonly string[];
  readonly destinationName: string;
  readonly destinationPath: string;
  readonly intermediateOracles: readonly ProductOracle[];
  readonly finalOracle: ProductOracle;
}

interface Workspace {
  readonly root: string;
  readonly bp: BpWorkspaceFixture;
  readonly lr: Readonly<Record<1 | 2 | 3 | 4, LrWorkspaceFixture>>;
  readonly bplr: Readonly<Record<1 | 2, BpLrWorkspaceFixture>>;
}

function writeFile(root: string, fileName: string, contents: string): string {
  const target = path.join(root, fileName);
  writeFileSync(target, contents, "utf8");
  return target;
}

function createWorkspace(): Workspace {
  const root = mkdtempSync(path.join(tmpdir(), "opengene-gateway-"));
  const destination = destinationFragment();
  const destinationPath = writeFile(
    root,
    "gw-destination.gb",
    genbank("GW_DESTINATION", "circular", destination.residues, siteFeatures(destination)),
  );

  const bpDescriptor = SCHEMES[1].fragments[0];
  if (bpDescriptor === undefined) throw new Error("BP descriptor missing");
  const bpDonor = donorFragment(
    bpDescriptor.leftVariant,
    bpDescriptor.leftStrand,
    bpDescriptor.rightVariant,
    bpDescriptor.rightStrand,
  );
  const bpInsert = insertFragment(
    bpDescriptor.leftVariant,
    bpDescriptor.leftStrand,
    bpDescriptor.body,
    bpDescriptor.rightVariant,
    bpDescriptor.rightStrand,
  );
  const markerStart = (bpInsert.sites[0]?.end ?? 0) + 2;
  const markerEnd = markerStart + 10;
  const markerName = "GW_BODY_MARKER";
  const markerFeature = rangeFeature("misc_feature", markerName, markerStart, markerEnd);
  const bpDonorPath = writeFile(
    root,
    "gw-bp-donor.gb",
    genbank("GW_BP_DONOR", "circular", bpDonor.residues, siteFeatures(bpDonor)),
  );
  const bpInsertPath = writeFile(
    root,
    "gw-bp-insert.gb",
    genbank("GW_BP_INSERT", "linear", bpInsert.residues, [
      ...siteFeatures(bpInsert),
      markerFeature,
    ]),
  );
  const bpCircularInsertPath = writeFile(
    root,
    "gw-bp-circular-insert.gb",
    genbank("GW_BP_CIRCULAR_INSERT", "circular", bpInsert.residues, siteFeatures(bpInsert)),
  );
  const bpRawInsertPath = writeFile(
    root,
    "gw-bp-raw-insert.gb",
    genbank("GW_BP_RAW_INSERT", "linear", bpInsert.residues, []),
  );
  const bpOracle = oracleProduct(bpDonor, [bpInsert], bpExpectedSites(bpDescriptor));
  const bp: BpWorkspaceFixture = {
    donorName: "GW_BP_DONOR",
    insertName: "GW_BP_INSERT",
    donorPath: bpDonorPath,
    insertPath: bpInsertPath,
    circularInsertName: "GW_BP_CIRCULAR_INSERT",
    circularInsertPath: bpCircularInsertPath,
    rawInsertName: "GW_BP_RAW_INSERT",
    rawInsertPath: bpRawInsertPath,
    insertFragment: bpInsert,
    oracle: bpOracle,
    markerName,
    markerFeature,
  };

  const lr = {} as Record<1 | 2 | 3 | 4, LrWorkspaceFixture>;
  for (const count of [1, 2, 3, 4] as const) {
    const scheme = SCHEMES[count];
    const entryFragments = scheme.fragments.map((descriptor, index) => {
      const [left, right] = bpExpectedSites(descriptor);
      const backbone = ENTRY_BACKBONES[index];
      if (backbone === undefined) throw new Error(`entry backbone ${String(index)} missing`);
      return entryFragment(left, descriptor.body, right, backbone);
    });
    const entryNames = entryFragments.map(
      (_fragment, index) => `GW_LR${String(count)}_ENTRY_${String(index + 1)}`,
    );
    const entryPaths = entryFragments.map((fragment, index) =>
      writeFile(
        root,
        `gw-lr${String(count)}-entry-${String(index + 1)}.gb`,
        genbank(
          entryNames[index] ?? "GW_ENTRY",
          "circular",
          fragment.residues,
          siteFeatures(fragment),
        ),
      ),
    );
    lr[count] = {
      entryNames,
      entryPaths,
      destinationName: "GW_DESTINATION",
      destinationPath,
      oracle: oracleProduct(destination, entryFragments, scheme.expectedSites),
    };
  }

  const bplr = {} as Record<1 | 2, BpLrWorkspaceFixture>;
  for (const count of [1, 2] as const) {
    const scheme = SCHEMES[count];
    const insertNames: string[] = [];
    const donorNames: string[] = [];
    const insertPaths: string[] = [];
    const donorPaths: string[] = [];
    const pairs = scheme.fragments.map((descriptor, index) => {
      const insert = insertFragment(
        descriptor.leftVariant,
        descriptor.leftStrand,
        descriptor.body,
        descriptor.rightVariant,
        descriptor.rightStrand,
      );
      const donor = donorFragment(
        descriptor.leftVariant,
        descriptor.leftStrand,
        descriptor.rightVariant,
        descriptor.rightStrand,
      );
      const insertName = `GW_BPLR${String(count)}_INSERT_${String(index + 1)}`;
      const donorName = `GW_BPLR${String(count)}_DONOR_${String(index + 1)}`;
      insertNames.push(insertName);
      donorNames.push(donorName);
      insertPaths.push(
        writeFile(
          root,
          `gw-bplr${String(count)}-insert-${String(index + 1)}.gb`,
          genbank(insertName, "linear", insert.residues, siteFeatures(insert)),
        ),
      );
      donorPaths.push(
        writeFile(
          root,
          `gw-bplr${String(count)}-donor-${String(index + 1)}.gb`,
          genbank(donorName, "circular", donor.residues, siteFeatures(donor)),
        ),
      );
      return { descriptor, insert, donor };
    });
    const intermediateOracles = pairs.map((pair) =>
      oracleProduct(pair.donor, [pair.insert], bpExpectedSites(pair.descriptor)),
    );
    const finalOracle = oracleProduct(
      destination,
      intermediateOracles.map(circularFragmentFromProduct),
      scheme.expectedSites,
    );
    bplr[count] = {
      insertNames,
      donorNames,
      insertPaths,
      donorPaths,
      destinationName: "GW_DESTINATION",
      destinationPath,
      intermediateOracles,
      finalOracle,
    };
  }
  return { root, bp, lr, bplr };
}

function launchEnvironment(userDataDir: string): Record<string, string> {
  const environment: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined) environment[key] = value;
  }
  environment.SLAPGENE_BUILD_ID = BUILD_ID;
  environment.ELECTRON_ENABLE_SECURITY_WARNINGS = "true";
  environment.SLAPGENE_E2E_DIALOG_SEAM = "1";
  environment.SLAPGENE_E2E_USER_DATA_DIR = userDataDir;
  return environment;
}

async function launch(
  workspace: Workspace,
  size: { readonly width: number; readonly height: number } = WINDOW_SIZE,
): Promise<{ readonly app: ElectronApplication; readonly page: Page }> {
  const app = await electron.launch({
    args: [APP_ROOT],
    cwd: APP_ROOT,
    env: launchEnvironment(path.join(workspace.root, "user-data")),
    chromiumSandbox: true,
  });
  const page = await app.firstWindow();
  await page.waitForLoadState("domcontentloaded");
  await expect(page.getByRole("heading", { name: "Map view" })).toBeVisible();
  await app.evaluate(({ BrowserWindow }, nextSize) => {
    const window = BrowserWindow.getAllWindows()[0];
    window?.show();
    window?.focus();
    window?.setSize(nextSize.width, nextSize.height);
  }, size);
  await page.bringToFront();
  await expect
    .poll(async () => page.evaluate(() => window.innerWidth))
    .toBeLessThanOrEqual(size.width);
  return { app, page };
}

type Seam = {
  setNextOpenPath(path: string | null): void;
  setNextSavePath(path: string | null): void;
};

async function setSeamPath(
  app: ElectronApplication,
  key: "setNextOpenPath" | "setNextSavePath",
  next: string,
): Promise<void> {
  await app.evaluate(
    (_electron, payload) => {
      const seam = (globalThis as typeof globalThis & { __slapgeneTestSeam?: Seam })
        .__slapgeneTestSeam;
      if (seam === undefined) throw new Error("dialog seam is not published");
      seam[payload.key](payload.path);
    },
    { key, path: next },
  );
}

async function openFileThroughSeam(
  page: Page,
  app: ElectronApplication,
  target: string,
  expectedTabs: number,
): Promise<void> {
  await setSeamPath(app, "setNextOpenPath", target);
  await page.getByRole("button", { name: "Open File" }).click();
  await expect(page.getByTestId("document-tab")).toHaveCount(expectedTabs);
}

async function openFiles(
  page: Page,
  app: ElectronApplication,
  targets: readonly string[],
): Promise<void> {
  let count = await page.getByTestId("document-tab").count();
  for (const target of targets) {
    count += 1;
    await openFileThroughSeam(page, app, target, count);
  }
}

async function activateDocument(page: Page, name: string): Promise<void> {
  const tab = page.getByRole("tab", { name, exact: true });
  await tab.click();
  await expect(tab).toHaveAttribute("aria-selected", "true");
}

async function saveAs(page: Page, app: ElectronApplication, target: string): Promise<void> {
  await setSeamPath(app, "setNextSavePath", target);
  await page.getByRole("menuitem", { name: "File", exact: true }).click();
  await page
    .getByRole("menu", { name: "File menu" })
    .getByRole("menuitem", { name: "Save As…", exact: true })
    .click();
  await expect.poll(() => existsSync(target)).toBe(true);
  await expect(page.getByTestId("status-document-save")).toContainText("Saved");
}

async function openView(
  page: Page,
  view: "Map" | "Features" | "History" | "Primers" | "Sequence",
): Promise<void> {
  await page.getByRole("tab", { name: view, exact: true }).click();
}

async function openGateway(page: Page, itemLabel: string): Promise<Locator> {
  await page.getByRole("menuitem", { name: "Actions", exact: true }).click();
  const menu = page.getByRole("menu", { name: "Actions menu" });
  const parent = menu.getByRole("menuitem", { name: "Gateway Cloning", exact: true });
  await expect(parent).toHaveAttribute("data-availability", "available");
  await parent.click();
  await page
    .getByRole("menu", { name: "Gateway Cloning" })
    .getByRole("menuitem", { name: itemLabel, exact: true })
    .click();
  const dialog = page.getByTestId("gateway-dialog");
  await expect(dialog).toBeVisible();
  return dialog;
}

async function optionValueFor(dialog: Locator, testId: string, name: string): Promise<string> {
  const value = await dialog
    .getByTestId(testId)
    .locator("option", { hasText: name })
    .first()
    .getAttribute("value");
  expect(value).not.toBeNull();
  return value!;
}

async function pickSource(dialog: Locator, roleKey: string, documentName: string): Promise<void> {
  await dialog.getByTestId(`gateway-role-${roleKey}`).click();
  const testId = `gateway-${roleKey}-source`;
  const value = await optionValueFor(dialog, testId, documentName);
  await dialog.getByTestId(testId).selectOption(value);
  await expect(dialog.getByTestId(`gateway-${roleKey}-document`)).toContainText(documentName);
}

async function expectSitesExtracted(dialog: Locator, roleKey: string): Promise<void> {
  await expect(dialog.getByTestId(`gateway-${roleKey}-sites-status`)).toContainText(
    "Extracted sites:",
  );
}

/** The selected role/product toggle must paint a state visually, not only aria-pressed. */
async function expectPressedButtonVisual(
  dialog: Locator,
  pressedTestId: string,
  unpressedTestId: string,
): Promise<void> {
  const readPaint = async (
    testId: string,
  ): Promise<{ readonly background: string; readonly border: string }> =>
    dialog.getByTestId(testId).evaluate((element) => {
      const style = getComputedStyle(element);
      return {
        background: style.backgroundColor,
        border: style.borderTopColor,
      };
    });
  await expect(dialog.getByTestId(pressedTestId)).toHaveAttribute("aria-pressed", "true");
  await expect(dialog.getByTestId(unpressedTestId)).toHaveAttribute("aria-pressed", "false");
  const pressed = await readPaint(pressedTestId);
  const unpressed = await readPaint(unpressedTestId);
  expect(pressed.background, `${pressedTestId} paints its selected background distinctly`).not.toBe(
    unpressed.background,
  );
  expect(pressed.border, `${pressedTestId} paints its selected border distinctly`).not.toBe(
    unpressed.border,
  );
}

function expectedFeatureRows(
  oracle: ProductOracle,
): readonly { readonly name: string; readonly location: string }[] {
  return oracle.sites.map((site) => ({
    name: fixtureSiteLabel(site),
    location: `${String(site.start)}–${String(site.end)}`,
  }));
}

async function expectProductSites(
  dialog: Locator,
  oracle: ProductOracle,
  testId = "gateway-product-sites",
): Promise<void> {
  const rows = dialog.getByTestId(testId).locator("li");
  await expect(rows).toHaveCount(oracle.sites.length);
  for (const [index, site] of oracle.sites.entries()) {
    const row = rows.nth(index);
    await expect(row).toContainText(fixtureSiteLabel(site));
    await expect(row).toContainText(`[${String(site.start)}, ${String(site.end)})`);
  }
}

async function renderedSequence(page: Page): Promise<string> {
  return page.evaluate(() => {
    const node = document.querySelector('.ove-surface--active[data-panel="sequence"] .veRowView');
    if (node === null) throw new Error("sequence row is not mounted");
    const fiberKey = Object.keys(node).find((key) => key.startsWith("__reactFiber$"));
    if (fiberKey === undefined) throw new Error("sequence row has no React fiber");
    interface Fiber {
      readonly memoizedProps?: {
        readonly sequence?: unknown;
        readonly sequenceData?: { readonly sequence?: unknown };
      };
      readonly return?: Fiber | null;
    }
    const sequenceOf = (fiber: Fiber): string | null => {
      const candidate =
        fiber.memoizedProps?.sequence ?? fiber.memoizedProps?.sequenceData?.sequence;
      return typeof candidate === "string" && candidate.length > 0 ? candidate : null;
    };
    let fiber = (node as unknown as Record<string, unknown>)[fiberKey] as Fiber | null;
    while (fiber !== null && fiber !== undefined) {
      const sequence = sequenceOf(fiber);
      if (sequence !== null) return sequence;
      fiber = fiber.return ?? null;
    }
    throw new Error("sequence row has no sequence prop");
  });
}

interface Facts {
  readonly length: string;
  readonly topology: string;
  readonly features: string;
  readonly primers: string;
  readonly history: string;
  readonly revision: string;
}

async function facts(page: Page): Promise<Facts> {
  return page.evaluate(() => {
    const text = (testId: string): string =>
      document.querySelector(`[data-testid="${testId}"]`)?.textContent?.trim() ?? "";
    return {
      length: text("info-document-length"),
      topology: text("info-document-topology"),
      features: text("info-document-features"),
      primers: text("info-document-primers"),
      history: text("info-document-history"),
      revision: text("info-document-revision"),
    };
  });
}

interface Snapshot {
  readonly residues: string;
  readonly facts: Facts;
  readonly features: readonly { readonly name: string; readonly location: string }[];
  readonly history: readonly string[];
}

async function captureProduct(page: Page): Promise<Snapshot> {
  const base = await facts(page);
  await openView(page, "Sequence");
  const residues = await renderedSequence(page);
  await openView(page, "Features");
  const rows = page.getByTestId("features-table").getByTestId("features-table-row");
  const count = await rows.count();
  const features: { name: string; location: string }[] = [];
  for (let index = 0; index < count; index += 1) {
    const row = rows.nth(index);
    features.push({
      name: ((await row.getByTestId("feature-name").textContent()) ?? "").trim(),
      location: ((await row.getByTestId("feature-location").textContent()) ?? "").trim(),
    });
  }
  await openView(page, "History");
  const history = await page.getByTestId("history-label").allTextContents();
  return { residues, facts: base, features, history };
}

async function selectHistoryNode(page: Page, pattern: RegExp, index = 0): Promise<void> {
  const labels = await page.getByTestId("history-label").allTextContents();
  const matches = labels
    .map((label, position) => ({ label, position }))
    .filter((entry) => pattern.test(entry.label));
  const target = matches[index];
  expect(target, `no History node #${String(index)} matching ${String(pattern)}`).toBeDefined();
  if (target === undefined) return;
  await page.getByTestId("history-event").nth(target.position).click();
}

async function historyParameters(page: Page, labelPattern: RegExp, index = 0): Promise<string> {
  await openView(page, "History");
  await selectHistoryNode(page, labelPattern, index);
  return ((await page.getByTestId("inspector-history-parameters").textContent()) ?? "").trim();
}

async function expectCreatedProduct(
  page: Page,
  expected: {
    readonly name: string;
    readonly oracle: ProductOracle;
    readonly features: readonly { readonly name: string; readonly location: string }[];
    readonly historyLabels: readonly string[];
  },
): Promise<Snapshot> {
  await expect(page.getByRole("tab", { name: expected.name, exact: true })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  const created = await facts(page);
  expect(created.length).toBe(`${String(expected.oracle.residues.length)} bp`);
  expect(created.topology).toBe("circular");
  expect(created.features).toBe(String(expected.features.length));
  expect(created.primers).toBe("0");
  expect(created.history).toBe(String(expected.historyLabels.length));
  await openView(page, "Sequence");
  expect(await renderedSequence(page)).toBe(expected.oracle.residues);
  await openView(page, "Features");
  const rows = page.getByTestId("features-table").getByTestId("features-table-row");
  await expect(rows).toHaveCount(expected.features.length);
  const readRows: { name: string; location: string }[] = [];
  for (let index = 0; index < expected.features.length; index += 1) {
    const row = rows.nth(index);
    readRows.push({
      name: ((await row.getByTestId("feature-name").textContent()) ?? "").trim(),
      location: ((await row.getByTestId("feature-location").textContent()) ?? "").trim(),
    });
  }
  expect(readRows).toEqual(expected.features.map((feature) => ({ ...feature })));
  await openView(page, "History");
  expect(await page.getByTestId("history-label").allTextContents()).toEqual([
    ...expected.historyLabels,
  ]);
  return captureProduct(page);
}

function expectedMarkerProductLocation(bp: BpWorkspaceFixture): string {
  const leftSiteEnd = bp.insertFragment.sites[0]?.end ?? 0;
  const siteZeroLength = bp.oracle.sites[0]?.end ?? 0;
  const markerSourceStart0 = bp.markerFeature.start - 1;
  const markerSourceLength = bp.markerFeature.end - markerSourceStart0;
  const markerProductStart0 = siteZeroLength + (markerSourceStart0 - leftSiteEnd);
  const markerProductEnd = markerProductStart0 + markerSourceLength;
  return `${String(markerProductStart0)}–${String(markerProductEnd)}`;
}

function expectedBpFeatures(
  bp: BpWorkspaceFixture,
): readonly { readonly name: string; readonly location: string }[] {
  return [
    { name: bp.markerName, location: expectedMarkerProductLocation(bp) },
    ...expectedFeatureRows(bp.oracle),
  ];
}

test("BP cloning creates the exact Entry Clone with remapped marker, History and .sdna save/reopen", async () => {
  const workspace = createWorkspace();
  const { app, page } = await launch(workspace);
  try {
    const bp = workspace.bp;
    await openFiles(page, app, [bp.donorPath, bp.insertPath]);
    await activateDocument(page, bp.insertName);
    const sourceBefore = await facts(page);
    const dialog = await openGateway(page, "BP Cloning…");
    await expect(dialog.locator('[id="gateway-dialog-title"]')).toContainText("Gateway BP Cloning");
    await pickSource(dialog, "insert", bp.insertName);
    await expectSitesExtracted(dialog, "insert");
    await pickSource(dialog, "donor", bp.donorName);
    await expectSitesExtracted(dialog, "donor");
    await expect(dialog.getByTestId("gateway-readiness")).toHaveAttribute("data-state", "ready");
    const productName = await dialog.getByTestId("gateway-product-name").inputValue();
    expect(productName).toBe(`${bp.insertName} + ${bp.donorName} Entry Clone`);
    await expect(dialog.getByTestId("gateway-product-residues")).toHaveText(bp.oracle.residues);
    await expect(dialog.getByTestId("gateway-product-facts")).toContainText(
      `${String(bp.oracle.residues.length)} bp`,
    );
    await expectProductSites(dialog, bp.oracle);
    const markers = dialog.getByTestId("gateway-product-junctions").locator("li");
    await expect(markers).toHaveCount(bp.oracle.sites.length);
    await expect(dialog.getByTestId("gateway-product-preview")).toBeVisible();
    await expect(dialog.getByTestId("gateway-product-create")).toHaveText("Clone");
    await dialog.getByTestId("gateway-product-create").click();
    await expect(dialog).toHaveCount(0);
    await expect(page.getByTestId("document-tab")).toHaveCount(3);

    const expectedFeatures = expectedBpFeatures(bp);
    const before = await expectCreatedProduct(page, {
      name: productName,
      oracle: bp.oracle,
      features: expectedFeatures,
      historyLabels: [BP_HISTORY_LABEL],
    });
    await expect(page.getByRole("tab", { name: productName, exact: true })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    const parameters = await historyParameters(page, new RegExp(`^${BP_HISTORY_LABEL}$`, "u"));
    await expect(parameters).toContain("gateway-bp");
    await expect(parameters).toContain("bp");
    await expect(parameters).toContain(bp.insertName);
    await expect(parameters).toContain(bp.donorName);
    await expect(parameters).toContain(String(bp.oracle.residues.length));

    const savedPath = path.join(workspace.root, "bp-entry-clone.sdna");
    await saveAs(page, app, savedPath);
    await page.getByRole("button", { name: `Close ${productName}`, exact: true }).click();
    await expect(page.getByTestId("document-tab")).toHaveCount(2);
    await openFileThroughSeam(page, app, savedPath, 3);
    await activateDocument(page, productName);
    const after = await captureProduct(page);
    expect(after).toEqual(before);
    expect(after.residues).toBe(bp.oracle.residues);
    expect(after.features).toEqual(expectedFeatures.map((feature) => ({ ...feature })));
    expect(after.history).toEqual([BP_HISTORY_LABEL]);

    await activateDocument(page, bp.insertName);
    expect((await facts(page)).revision).toBe(sourceBefore.revision);
  } finally {
    await forceExit(app);
    rmSync(workspace.root, { recursive: true, force: true });
  }
});

const LR_CASES: readonly { readonly count: 1 | 2 | 3 | 4; readonly label: string }[] = [
  { count: 1, label: "LR Cloning: One Fragment…" },
  { count: 2, label: "LR Cloning: Two Fragments…" },
  { count: 3, label: "LR Cloning: Three Fragments…" },
  { count: 4, label: "LR Cloning: Four Fragments…" },
];

for (const testCase of LR_CASES) {
  test(`LR cloning with ${String(testCase.count)} fragment${testCase.count === 1 ? "" : "s"} creates the exact Expression Clone`, async () => {
    const workspace = createWorkspace();
    const { app, page } = await launch(workspace);
    try {
      const fixture = workspace.lr[testCase.count];
      await openFiles(page, app, [fixture.destinationPath, ...fixture.entryPaths]);
      const dialog = await openGateway(page, testCase.label);
      await expect(dialog.locator('[id="gateway-dialog-title"]')).toContainText(
        `Gateway LR Cloning (${String(testCase.count)} Fragment${testCase.count === 1 ? "" : "s"})`,
      );
      for (let index = 0; index < fixture.entryNames.length; index += 1) {
        const name = fixture.entryNames[index];
        if (name === undefined) throw new Error("entry name missing");
        await pickSource(dialog, `entry-${String(index + 1)}`, name);
        await expectSitesExtracted(dialog, `entry-${String(index + 1)}`);
      }
      await pickSource(dialog, "destination", fixture.destinationName);
      await expectSitesExtracted(dialog, "destination");
      await expect(dialog.getByTestId("gateway-readiness")).toHaveAttribute("data-state", "ready");
      const expectedName = `${[...fixture.entryNames, fixture.destinationName].join(" + ")} Expression Clone`;
      expect(await dialog.getByTestId("gateway-product-name").inputValue()).toBe(expectedName);
      await expect(dialog.getByTestId("gateway-product-residues")).toHaveText(
        fixture.oracle.residues,
      );
      await expectProductSites(dialog, fixture.oracle);
      await expect(dialog.getByTestId("gateway-product-create")).toHaveText("Recombine");
      await dialog.getByTestId("gateway-product-create").click();
      await expect(dialog).toHaveCount(0);
      await expect(page.getByTestId("document-tab")).toHaveCount(testCase.count + 2);
      const expectedFeatures = expectedFeatureRows(fixture.oracle);
      const before = await expectCreatedProduct(page, {
        name: expectedName,
        oracle: fixture.oracle,
        features: expectedFeatures,
        historyLabels: [LR_HISTORY_LABEL],
      });
      const parameters = await historyParameters(page, new RegExp(`^${LR_HISTORY_LABEL}$`, "u"));
      await expect(parameters).toContain("gateway-lr");
      await expect(parameters).toContain("lr");
      await expect(parameters).toContain(String(testCase.count));
      await expect(parameters).toContain(fixture.destinationName);
      for (const name of fixture.entryNames) await expect(parameters).toContain(name);
      await expect(parameters).toContain(String(fixture.oracle.residues.length));

      if (testCase.count === 4) {
        const savedPath = path.join(workspace.root, "lr4-expression-clone.sdna");
        await saveAs(page, app, savedPath);
        await page.getByRole("button", { name: `Close ${expectedName}`, exact: true }).click();
        await expect(page.getByTestId("document-tab")).toHaveCount(5);
        await openFileThroughSeam(page, app, savedPath, 6);
        await activateDocument(page, expectedName);
        const after = await captureProduct(page);
        expect(after).toEqual(before);
        expect(after.residues).toBe(fixture.oracle.residues);
        expect(after.features).toEqual(expectedFeatures.map((feature) => ({ ...feature })));
      }
    } finally {
      await forceExit(app);
      rmSync(workspace.root, { recursive: true, force: true });
    }
  });
}

const BPLR_CASES: readonly { readonly count: 1 | 2; readonly label: string }[] = [
  { count: 1, label: "BP + LR Cloning: One Fragment…" },
  { count: 2, label: "BP + LR Cloning: Two Fragments…" },
];

for (const testCase of BPLR_CASES) {
  // eslint-disable-next-line complexity -- one real-Electron journey verifies intermediates, final product, order and reopen
  test(`BP + LR cloning with ${String(testCase.count)} fragment pair${testCase.count === 1 ? "" : "s"} creates intermediate Entry Clones then the final Expression Clone`, async () => {
    const workspace = createWorkspace();
    const { app, page } = await launch(workspace);
    try {
      const fixture = workspace.bplr[testCase.count];
      await openFiles(page, app, [
        fixture.destinationPath,
        ...fixture.insertPaths.flatMap((insertPath, index) => {
          const donorPath = fixture.donorPaths[index];
          if (donorPath === undefined) throw new Error("donor path missing");
          return [insertPath, donorPath];
        }),
      ]);
      const dialog = await openGateway(page, testCase.label);
      await expect(dialog.locator('[id="gateway-dialog-title"]')).toContainText(
        `Gateway BP + LR Cloning (${String(testCase.count)} Fragment Pair${testCase.count === 1 ? "" : "s"})`,
      );
      for (let index = 0; index < testCase.count; index += 1) {
        const insertName = fixture.insertNames[index];
        const donorName = fixture.donorNames[index];
        if (insertName === undefined || donorName === undefined) {
          throw new Error("BP+LR pair name missing");
        }
        await pickSource(dialog, `pair-${String(index + 1)}-insert`, insertName);
        await expectSitesExtracted(dialog, `pair-${String(index + 1)}-insert`);
        await pickSource(dialog, `pair-${String(index + 1)}-donor`, donorName);
        await expectSitesExtracted(dialog, `pair-${String(index + 1)}-donor`);
      }
      await pickSource(dialog, "destination", fixture.destinationName);
      await expectSitesExtracted(dialog, "destination");
      await expectPressedButtonVisual(
        dialog,
        "gateway-role-destination",
        "gateway-role-pair-1-insert",
      );
      await expect(dialog.getByTestId("gateway-readiness")).toHaveAttribute("data-state", "ready");

      const intermediateNames = fixture.insertNames.map(
        (insertName, index) =>
          `${insertName} + ${String(fixture.donorNames[index] ?? "")} Entry Clone`,
      );
      const finalName = `${[...intermediateNames, fixture.destinationName].join(" + ")} Expression Clone`;
      expect(await dialog.getByTestId("gateway-product-name").inputValue()).toBe(finalName);

      await expect(dialog.getByTestId("gateway-preview-selector")).toBeVisible();
      await expect(dialog.getByTestId("gateway-product-residues")).toHaveText(
        fixture.finalOracle.residues,
      );
      await expectProductSites(dialog, fixture.finalOracle);
      for (let index = 0; index < fixture.intermediateOracles.length; index += 1) {
        const oracle = fixture.intermediateOracles[index];
        if (oracle === undefined) throw new Error("intermediate oracle missing");
        await dialog.getByTestId(`gateway-preview-entry-${String(index)}`).click();
        await expectPressedButtonVisual(
          dialog,
          `gateway-preview-entry-${String(index)}`,
          "gateway-preview-final",
        );
        await expect(dialog.getByTestId("gateway-product-residues")).toHaveText(oracle.residues);
        await expectProductSites(dialog, oracle);
        await expect(dialog.getByTestId("gateway-preview-label")).toHaveCount(0);
      }
      await dialog.getByTestId("gateway-preview-final").click();
      await expectPressedButtonVisual(dialog, "gateway-preview-final", "gateway-preview-entry-0");
      await expect(dialog.getByTestId("gateway-product-residues")).toHaveText(
        fixture.finalOracle.residues,
      );

      const orderSteps = dialog.getByTestId("gateway-creation-order").locator("li");
      await expect(orderSteps).toHaveCount(testCase.count + 1);
      for (let index = 0; index < testCase.count; index += 1) {
        const intermediateName = intermediateNames[index];
        if (intermediateName !== undefined) {
          await expect(orderSteps.nth(index)).toContainText(intermediateName);
          await expect(orderSteps.nth(index)).toContainText("Entry Clone");
        }
      }
      await expect(orderSteps.nth(testCase.count)).toContainText("Expression Clone");
      await dialog.getByTestId("gateway-product-create").click();
      await expect(dialog).toHaveCount(0);
      const initialCount = 1 + testCase.count * 2;
      await expect(page.getByTestId("document-tab")).toHaveCount(initialCount + testCase.count + 1);
      const createdTabs = await page.getByTestId("document-tab").allTextContents();
      const createdSlice = createdTabs.slice(initialCount);
      expect(createdSlice).toHaveLength(testCase.count + 1);
      for (let index = 0; index < testCase.count; index += 1) {
        expect(createdSlice[index]).toContain(intermediateNames[index] ?? "");
      }
      expect(createdSlice[testCase.count]).toContain(finalName);

      const finalLabels = [
        LR_HISTORY_LABEL,
        ...Array.from({ length: testCase.count }, () => BP_HISTORY_LABEL),
      ];
      const finalBefore = await expectCreatedProduct(page, {
        name: finalName,
        oracle: fixture.finalOracle,
        features: expectedFeatureRows(fixture.finalOracle),
        historyLabels: finalLabels,
      });
      const finalParameters = await historyParameters(
        page,
        new RegExp(`^${LR_HISTORY_LABEL}$`, "u"),
      );
      await expect(finalParameters).toContain("gateway-bp-lr");
      await expect(finalParameters).toContain("bp-lr");
      await expect(finalParameters).toContain(`"arity": ${String(testCase.count)}`);
      await expect(finalParameters).toContain("provenanceChildren");
      await expect(finalParameters).toContain(BP_HISTORY_LABEL);
      await expect(finalParameters).toContain(String(fixture.finalOracle.residues.length));
      await openView(page, "History");
      const finalBpNode = await historyParameters(
        page,
        new RegExp(`^${BP_HISTORY_LABEL}$`, "u"),
        Math.min(1, testCase.count - 1),
      );
      await expect(finalBpNode).toContain("gateway-bp");
      await expect(finalBpNode).toContain("workflowOperation");

      for (let index = 0; index < testCase.count; index += 1) {
        const intermediateName = intermediateNames[index];
        const oracle = fixture.intermediateOracles[index];
        if (intermediateName === undefined || oracle === undefined) {
          throw new Error("intermediate expectation missing");
        }
        await activateDocument(page, intermediateName);
        await expectCreatedProduct(page, {
          name: intermediateName,
          oracle,
          features: expectedFeatureRows(oracle),
          historyLabels: [BP_HISTORY_LABEL],
        });
        const parameters = await historyParameters(page, new RegExp(`^${BP_HISTORY_LABEL}$`, "u"));
        await expect(parameters).toContain("gateway-bp");
        await expect(parameters).toContain("gateway-bp-lr");
        await expect(parameters).toContain(`"pairIndex": ${String(index)}`);
      }

      await activateDocument(page, finalName);
      await expect(page.getByRole("tab", { name: finalName, exact: true })).toHaveAttribute(
        "aria-selected",
        "true",
      );
      const savedPath = path.join(
        workspace.root,
        `bplr${String(testCase.count)}-expression-clone.sdna`,
      );
      await saveAs(page, app, savedPath);
      const beforeSave = await captureProduct(page);
      await page.getByRole("button", { name: `Close ${finalName}`, exact: true }).click();
      await expect(page.getByTestId("document-tab")).toHaveCount(initialCount + testCase.count);
      await openFileThroughSeam(page, app, savedPath, initialCount + testCase.count + 1);
      await activateDocument(page, finalName);
      const after = await captureProduct(page);
      expect(after).toEqual(beforeSave);
      expect(after).toEqual(finalBefore);
    } finally {
      await forceExit(app);
      rmSync(workspace.root, { recursive: true, force: true });
    }
  });
}

test("Gateway refuses circular/wrong-topology and missing sites, supports explicit declaration, stale range invalidation and cancel without writes", async () => {
  const workspace = createWorkspace();
  const { app, page } = await launch(workspace);
  try {
    const bp = workspace.bp;
    await openFiles(page, app, [
      bp.donorPath,
      bp.insertPath,
      bp.circularInsertPath,
      bp.rawInsertPath,
    ]);
    const sourceBefore = await facts(page);
    const dialog = await openGateway(page, "BP Cloning…");

    await pickSource(dialog, "insert", bp.circularInsertName);
    await expectSitesExtracted(dialog, "insert");
    await pickSource(dialog, "donor", bp.donorName);
    await expectSitesExtracted(dialog, "donor");
    const blocker = dialog.getByTestId("gateway-blocker");
    await expect(blocker).toBeVisible();
    await expect(dialog.getByTestId("gateway-blocker-wrap")).toHaveAttribute(
      "data-science-refusal",
      "true",
    );
    await expect(dialog.getByTestId("gateway-blocker-code")).toHaveText(
      "science.gateway.topology-mismatch",
    );
    await expect(blocker).toContainText("must be linear");
    await expect(blocker).toContainText("received circular");
    await expect(dialog.getByTestId("gateway-remedy")).toContainText("topology");
    await expect(dialog.getByTestId("gateway-product-create")).toBeDisabled();
    await expect(dialog.getByTestId("gateway-product-residues")).toHaveCount(0);

    await pickSource(dialog, "insert", bp.rawInsertName);
    await expect(dialog.getByTestId("gateway-insert-sites-refusal")).toContainText(
      "gateway.sites.missing",
    );
    await expect(dialog.getByTestId("gateway-readiness")).toHaveAttribute("data-state", "refused");
    await expect(dialog.getByTestId("gateway-product-create")).toBeDisabled();

    const insertSites = bp.insertFragment.sites;
    const first = insertSites[0];
    const second = insertSites[1];
    if (first === undefined || second === undefined) throw new Error("insert sites missing");
    const fillSite = async (siteNumber: 1 | 2, site: SiteDeclaration): Promise<void> => {
      const base = `gateway-insert-site-${String(siteNumber)}`;
      await dialog.getByTestId(`${base}-kind`).selectOption(site.kind);
      await dialog.getByTestId(`${base}-variant`).selectOption(String(site.variant));
      await dialog.getByTestId(`${base}-strand`).selectOption(String(site.strand));
      await dialog.getByTestId(`${base}-start`).fill(String(site.start));
    };
    await fillSite(1, first);
    await fillSite(2, second);
    await dialog.getByTestId("gateway-insert-sites-declare").click();
    await expect(dialog.getByTestId("gateway-insert-sites-status")).toContainText(
      "Declared sites:",
    );
    await expect(dialog.getByTestId("gateway-readiness")).toHaveAttribute("data-state", "ready");
    await expect(dialog.getByTestId("gateway-product-residues")).toHaveText(bp.oracle.residues);
    await expect(dialog.getByTestId("gateway-product-create")).toBeEnabled();

    // A changed captured range invalidates the revision-bound declaration by name.
    await dialog.getByTestId("gateway-insert-range-start").fill("1");
    await dialog
      .getByTestId("gateway-insert-range-end")
      .fill(String(bp.insertFragment.residues.length - 1));
    await expect(dialog.getByTestId("gateway-readiness")).toHaveAttribute("data-state", "refused");
    await expect(dialog.getByTestId("gateway-insert-sites-refusal")).toContainText(
      "gateway.sites.range-changed",
    );
    await expect(dialog.getByTestId("gateway-blocker-code")).toHaveText(
      "gateway.sites.range-changed",
    );
    await expect(dialog.getByTestId("gateway-product-residues")).toHaveCount(0);
    await expect(dialog.getByTestId("gateway-product-create")).toBeDisabled();
    await expect(dialog.getByTestId("gateway-remedy")).toContainText("Declare");

    await dialog.getByTestId("gateway-insert-range-clear").click();
    await expect(dialog.getByTestId("gateway-readiness")).toHaveAttribute("data-state", "ready");
    await expect(dialog.getByTestId("gateway-product-residues")).toHaveText(bp.oracle.residues);

    await dialog.getByTestId("gateway-insert-sites-clear-explicit").click();
    await expect(dialog.getByTestId("gateway-insert-sites-refusal")).toContainText(
      "gateway.sites.missing",
    );
    await expect(dialog.getByTestId("gateway-product-create")).toBeDisabled();

    await dialog.getByTestId("gateway-cancel").click();
    await expect(dialog).toHaveCount(0);
    await expect(page.getByTestId("document-tab")).toHaveCount(4);
    expect(await facts(page)).toEqual(sourceBefore);
  } finally {
    await forceExit(app);
    rmSync(workspace.root, { recursive: true, force: true });
  }
});

test("Gateway dialog stays usable at the compact 960x640 dark layout", async () => {
  const workspace = createWorkspace();
  const { app, page } = await launch(workspace, COMPACT_SIZE);
  try {
    const bp = workspace.bp;
    await openFiles(page, app, [bp.donorPath, bp.insertPath]);
    await page.getByRole("menuitem", { name: "View", exact: true }).click();
    await page.getByRole("menuitem", { name: "Appearance", exact: true }).click();
    await page.getByRole("menuitem", { name: /^Dark/u }).click();
    await expect
      .poll(async () =>
        page.evaluate(() => ({
          theme: document.documentElement.getAttribute("data-theme"),
          dark: document.documentElement.classList.contains("bp3-dark"),
        })),
      )
      .toEqual({ theme: "dark", dark: true });

    const dialog = await openGateway(page, "BP Cloning…");
    await pickSource(dialog, "insert", bp.insertName);
    await pickSource(dialog, "donor", bp.donorName);
    await expect(dialog.getByTestId("gateway-readiness")).toHaveAttribute("data-state", "ready");
    await expect(dialog.getByTestId("gateway-product-preview")).toBeVisible();
    await expect(dialog.getByTestId("gateway-product-create")).toBeVisible();
    await expect(dialog.getByTestId("gateway-product-residues")).toHaveText(bp.oracle.residues);
    const overflow = await dialog.evaluate((element) => {
      const style = getComputedStyle(element);
      return {
        width: element.getBoundingClientRect().width,
        viewport: window.innerWidth,
        overflowX: style.overflowX,
      };
    });
    expect(overflow.width).toBeLessThanOrEqual(overflow.viewport + 1);
    await dialog.getByTestId("gateway-cancel").click();
    await expect(dialog).toHaveCount(0);
  } finally {
    await forceExit(app);
    rmSync(workspace.root, { recursive: true, force: true });
  }
});
