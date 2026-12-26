import { deepEquals, loadSuite } from "@particle-academy/fancy-conformance";
import { describe, expect, it } from "vitest";
import { Engine, Limits, type FormulaRequest } from "../src/index";

describe("captured text functions without skips", () => {
  it.each(loadSuite("formula/eval-text").cases)("$id", (row) => {
    const out = new Engine().evaluate(row.input as unknown as FormulaRequest);
    expect(out.ok, row.id).toBe(true);
    if (!out.ok) return;
    const { format: _format, detail: _detail, ...value } = out.results.result.value as unknown as Record<string, unknown>;
    expect(deepEquals({ value }, row.expected, row.tolerance), row.id).toBe(true);
  });
});

function evaluateText(formula: string, cap = 50_000, steps = 1_000_000) {
  return new Engine({ limits: Limits.defaults().with({ maxTextLength: cap, maxSteps: steps }) })
    .evaluate({ version: 1, formulas: { x: formula }, trace: "none" });
}

function valueOf(formula: string, cap = 50_000, steps = 1_000_000) {
  const out = evaluateText(formula, cap, steps);
  expect(out.ok).toBe(true);
  if (!out.ok) throw new Error(JSON.stringify(out));
  return out.results.x.value;
}

it("keeps REPT's spreadsheet ceiling distinct from a tighter host budget", () => {
  expect(valueOf('=LEN(REPT("a",50000))')).toEqual({ t: "number", v: 50_000 });
  for (const cap of [50_000, 100]) {
    expect(valueOf('=LEN(REPT("a",50001))', cap)).toMatchObject({ t: "error", v: "#VALUE!" });
  }
  const tight = evaluateText('=LEN(REPT("a",101))', 100);
  expect(tight).toMatchObject({ ok: false, code: "FORMULA_LIMIT_TEXT", limit: 100 });
  expect(tight).not.toHaveProperty("results");
});

it("checks huge REPT counts before casting or allocating", () => {
  expect(valueOf('=REPT("ab",1E300)', 50_000, 30)).toMatchObject({ t: "error", v: "#VALUE!" });
  expect(valueOf('=REPT("",1E300)', 50_000, 30)).toEqual({ t: "string", v: "" });
});

it.each([
  ['=LEN(REPT("😀",25000))', { t: "number", v: 50_000 }],
  ['=REPT("😀",25001)', { t: "error", v: "#VALUE!" }],
  ['=LEFT("😀x",1)', { t: "string", v: "?" }],
  ['=LEFT("😀x",2)', { t: "string", v: "😀" }],
  ['=MID("a😀b",3,1)', { t: "string", v: "?" }],
] as const)("counts UTF-16 units with safe partial surrogates: %s", (formula, expected) => {
  expect(valueOf(formula)).toMatchObject(expected);
});

it.each([
  ['=TEXTJOIN("",TRUE,"aaaa","bbbb")', 7],
  ['=SUBSTITUTE("aaaa","a","bbbb")', 10],
  ['=UPPER("ßßßß")', 6],
  ['=FIXED(1,1E300)', 100],
] as const)("preserves the host text budget: %s", (formula, cap) => {
  const out = evaluateText('=LEN(' + formula.slice(1) + ')', cap);
  expect(out).toMatchObject({ ok: false, code: "FORMULA_LIMIT_TEXT", limit: cap });
  expect(out).not.toHaveProperty("results");
});

it.each([
  ['=SUBSTITUTE("aa","a","$&")', '$&$&'],
  ['=SUBSTITUTE("aa","a","$$")', '$$$$'],
  ['=SUBSTITUTE("ab","b","$`")', 'a$`'],
])("SUBSTITUTE replacement is literal text: %s", (formula, expected) => {
  expect(valueOf(formula)).toEqual({ t: "string", v: expected });
});

it("spends the deterministic work budget on hostile search patterns", () => {
  const out = new Engine({ limits: Limits.defaults().with({ maxSteps: 50 }) }).evaluate({
    version: 1,
    formulas: { x: '=SEARCH("*aaaaaaaaab",hay)' },
    inputs: { hay: { type: "text", value: "a".repeat(200) } },
  });
  expect(out)
    .toMatchObject({ ok: false, code: "FORMULA_LIMIT_STEPS", limit: 50 });
});
