import { score } from "cogplexity/score";

// Keep the existing JS/TS metric: fallback chains, recursion and direct JSX
// short-circuit rendering are not extra branches. Guard conditions still count.
function counted(step, source) {
  if (step.construct === "recursion" || step.operator === "||") return false;
  if (step.operator !== "&&") return true;
  let node = source.getNodeByRangeIndex(source.getIndexFromLoc(step.loc.start));
  while (node.parent?.type === "LogicalExpression" && node.parent.operator === "&&")
    node = node.parent;
  return node.parent?.type !== "JSXExpressionContainer";
}

function subtotal(fn, base, source) {
  return fn.increments.reduce(
    (sum, step) => (counted(step, source) ? sum + 1 + Math.max(0, step.nesting - base) : sum),
    0,
  );
}

// The library includes descendants in each score. Subtract each direct child's
// inclusive contribution at the parent's nesting level, then check it separately.
function ownScores(functions, source) {
  const totals = functions.map((fn) => subtotal(fn, fn.nesting, source));
  for (const fn of functions) {
    if (fn.parent !== null) totals[fn.parent] -= subtotal(fn, functions[fn.parent].nesting, source);
  }
  return totals;
}

const rule = {
  meta: { type: "suggestion", schema: [{ type: "integer", minimum: 0 }] },
  create(context) {
    const source = context.sourceCode;
    const [limit = 15] = context.options;
    return {
      "Program:exit"(ast) {
        const { functions } = score(ast, source.text, { scopeManager: source.scopeManager });
        const totals = ownScores(functions, source);
        functions.forEach((fn, i) => {
          if (totals[i] > limit)
            context.report({
              loc: fn.nameLoc,
              message: `${fn.name}: cognitive complexity ${totals[i]} exceeds ${limit}.`,
            });
        });
      },
    };
  },
};

export default { rules: { "cognitive-complexity": rule } };
