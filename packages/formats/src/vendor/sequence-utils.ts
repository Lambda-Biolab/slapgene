/**
 * Exact `@teselagen/sequence-utils` surface used by the pinned GenBank reader
 * and writer. Aliasing the fork's package index would pull in unrelated
 * utilities and their dependency tree; these are the only symbols reachable
 * from `genbankToJson.js`, `jsonToGenbank.js` and their local imports.
 */
// @ts-expect-error -- vendored, untyped JavaScript.
export { default as convertAACaretPositionOrRangeToDna } from "../../../../web/ove/packages/sequence-utils/src/convertAACaretPositionOrRangeToDna.js";
// @ts-expect-error -- vendored, untyped JavaScript.
export { getFeatureToColorMap, getFeatureTypes } from "../../../../web/ove/packages/sequence-utils/src/featureTypesAndColors.js";
// @ts-expect-error -- vendored, untyped JavaScript.
export { default as filterSequenceString } from "../../../../web/ove/packages/sequence-utils/src/filterSequenceString.js";
// @ts-expect-error -- vendored, untyped JavaScript.
export { default as guessIfSequenceIsDnaAndNotProtein } from "../../../../web/ove/packages/sequence-utils/src/guessIfSequenceIsDnaAndNotProtein.js";
