# ADR-0001 — Replace Qt hybrid with an OVE-first desktop application

**Status:** Accepted by product owner for implementation, 2026-11-12.
**Context:** OpenGene's PySide6 shell + embedded OVE creates two UI stacks, separate editing/undo/state concepts, duplicated views and complicated visual consistency. More bridge work is not a maintainability investment. The repository's biology engines, file tests, fixtures and SnapGene reference material remain valuable.

## Decision

- **Keep the repository** the SlapGene source repository and historical Git/test evidence.
- **Replace the frontend** with sandboxed Electron + React + TypeScript.
- **Keep OVE focused** on map and sequence rendering/edit interactions; use the vendored public OVE source at `web/ove` (approved upstream revision `a72264c8e681c3aa91050abbeafc635c429cbbae`) as a pinned, audited dependency.
- **One authority:** a framework-agnostic TypeScript document command core. OVE receives snapshots/events; no second durable document, revision, undo or History authority.
- **Retire Python fully at the final cutover.** Use legacy engines as golden-reference implementations during the migration; port or wrap mature scientific libraries via typed TS/native/WASM contracts. No permanent UI↔Python worker architecture.
- **Retire Qt fully** before production release; do not retain fallbacks or duplicate UI surfaces.
- Phase gates, acceptance and parallel execution are recorded with the project's planning history.

## Considered alternatives

1. **Keep Qt + WebEngine/OVE** — rejected: cross-language UI state/undo/selection is the main source of complexity and visual inconsistency.
2. **Make the OVE fork the entire desktop app** — rejected: OVE is an older React/Redux editor library; mixing application shell, biology, persistence and editor internals would repeat coupling.
3. **New repository** — rejected: loses continuity of scientific tests, provenance, reference captures and issue history; a clean branch is sufficient.
4. **React with a permanent Python subprocess** — rejected as the *final endpoint*: simplifies UI but prolongs dual runtimes, packaging, compatibility and update burden. Scientific functionality remains temporarily in Python as test evidence only.
5. **Rewrite every scientific algorithm in JavaScript immediately** — rejected: risks data integrity; migrate per function using conformance fixtures and audited libraries.

## Consequences and risks

- Work grows substantially before the first production-quality build; the previous Qt app remains untouched until gating.
- OVE's older Redux/Blueprint internals, global standalone store and inclusive coordinates need deliberate adapter or selected fork modernization.
- Scientific libraries (primer3, ViennaRNA, Biopython/PyDNA algorithms) may need native/WASM implementations and extensive cross-platform validation.
- Visual fidelity is measured against retained 8.2.2 references, not uninspectable SnapGene 9 exact appearance. Avoid proprietary code/branding/assets.
- The first scaffold is not a replacement release; no completeness claims until all R9 gates are met.
