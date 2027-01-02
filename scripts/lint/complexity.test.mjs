import assert from "node:assert/strict";
import test from "node:test";
import { ESLint } from "eslint";

const eslint = new ESLint();
const guards = (n) => "if (x) return;".repeat(n);
async function findings(text, filePath = "scripts/example.mjs") {
  const [result] = await eslint.lintText(text, { filePath });
  assert.equal(result.fatalErrorCount, 0);
  assert.ok(!result.messages.some((m) => m.ruleId === null), JSON.stringify(result.messages));
  return result.messages.filter((m) => m.ruleId === "project/cognitive-complexity");
}

test("15 passes, 16 fails for JS and TS", async () => {
  for (const path of ["scripts/example.mjs", "scripts/example.ts"]) {
    const messages = await findings(
      `function ok(x){${guards(15)}}\nfunction bad(x){${guards(16)}}`,
      path,
    );
    assert.deepEqual(
      messages.map((m) => [m.line, m.severity]),
      [[2, 2]],
    );
  }
});
test("nested callbacks start at zero and do not inflate their parent", async () => {
  const messages = await findings(
    `function outer(x){${guards(14)}if(x){\nconst ok=()=>{${guards(15)}};\nconst bad=()=>{${guards(16)}}; return [ok,bad];}}`,
  );
  assert.deepEqual(
    messages.map((m) => m.line),
    [3],
  );
});
test("nesting increases the cost within a function", async () => {
  assert.equal((await findings(`function f(x){${guards(13)}if(x){if(x)return;}}`)).length, 1);
});
test("count boolean guards but not JSX short-circuit rendering or fallback values", async () => {
  const messages = await findings(
    `function View(x){${guards(15)}return <div>{x && <span>{x || 'fallback'}</span>}</div>;}\nfunction f(x){${guards(15)}return x && x.ready;}`,
    "scripts/example.tsx",
  );
  assert.deepEqual(
    messages.map((m) => m.line),
    [2],
  );
});
