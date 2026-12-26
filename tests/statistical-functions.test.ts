import { deepEquals, loadSuite } from "@particle-academy/fancy-conformance";
import { expect, it } from "vitest";
import { Engine, Limits, type FormulaRequest } from "../src/index";

it.each(loadSuite('formula/eval-stat').cases)("statistical functions match $id without a skip", (row) => {
  const out = new Engine().evaluate(row.input as unknown as FormulaRequest);
  expect(out.ok).toBe(true);
  if (!out.ok) return;
  const { format: _format, detail: _detail, ...value } = out.results.result.value as unknown as Record<string, unknown>;
  expect(deepEquals({ value }, row.expected, row.tolerance)).toBe(true);
});

it("criteria preserve shape errors and unmatched errors do not leak", () => {
  const out = new Engine().evaluate({ version: 1, formulas: {
    min: '=MINIFS({1,2},{1},1)', max: '=MAXIFS({1},{1,2},1)', average: '=AVERAGEIFS({1,2},{1},1)',
    unmatched: '=MINIFS({1,1/0},{1,0},1)', blank: '=COUNTBLANK({"",0,FALSE,#N/A})',
  } });
  expect(out.ok).toBe(true);
  if (!out.ok) return;
  for (const key of ['min', 'max', 'average']) expect(out.results[key].value).toMatchObject({ t: 'error', v: '#VALUE!' });
  expect(out.results.unmatched.value).toEqual({ t: 'number', v: 1 });
  expect(out.results.blank.value).toEqual({ t: 'number', v: 1 });
});

it("order statistics reject invalid ranks and preserve finite medians", () => {
  const out = new Engine().evaluate({ version: 1, formulas: {
    zero: '=LARGE({1,2},0)', huge: '=SMALL({1,2},1E300)', median: '=MEDIAN(1E308,1E308)', error: '=MEDIAN(1,NA())',
  } });
  expect(out.ok).toBe(true);
  if (!out.ok) return;
  for (const key of ['zero', 'huge']) expect(out.results[key].value).toMatchObject({ t: 'error', v: '#NUM!' });
  expect(out.results.median.value).toEqual({ t: 'number', v: 1E308 });
  expect(out.results.error.value).toMatchObject({ t: 'error', v: '#N/A' });
});

it.each([
  ['=MEDIAN(r)', 30], ['=LARGE(r,1)', 30], ['=SMALL(r,1)', 30], ['=COUNTBLANK(r)', 10],
] as const)("traversal and sorting charge work before allocation: %s", (formula, steps) => {
  const out = new Engine({ limits: Limits.defaults().with({ maxSteps: steps }) }).evaluate({
    version: 1, formulas: { x: formula }, inputs: { r: { type: 'range', rows: Array.from({ length: 16 }, (_, i) => [16 - i]) } },
  });
  expect(out).toMatchObject({ ok: false, code: 'FORMULA_LIMIT_STEPS', limit: steps });
  expect(out).not.toHaveProperty('results');
});
