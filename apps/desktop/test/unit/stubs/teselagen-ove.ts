/**
 * Test-only stub for the pinned OVE fork's `@teselagen/ove` deep imports
 * (`Editor/index.js`, `redux/index.js`, `updateEditor.js`). The node unit
 * suite never mounts a surface; the alias exists so `document-store` can
 * import the real adapter workspace headless. Every property access yields the
 * same callable proxy, so any accidental call fails loudly only if its result
 * is used.
 */
const callable = (): undefined => undefined;
// The type annotation breaks the self-reference: the handler closes over `stub`,
// and without it the initializer's type is inferred from itself (TS7022/7023).
const stub: Record<string, unknown> = new Proxy(callable as unknown as Record<string, unknown>, {
  get: (_target, property) => {
    if (property === "then") return undefined;
    return stub;
  },
  apply: () => undefined,
  construct: () => stub,
});

export default stub;
export const actions = stub;
export const vectorEditorMiddleware = stub;
export const Provider = stub;
// The workspace sequence view imports the fork's named row renderer; the node
// suite never reaches that branch, but the named import must resolve.
export const RowView = stub;
export const editorClicked = stub;
