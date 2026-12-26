import { deepEquals, loadSuite } from "@particle-academy/fancy-conformance";
import { expect, it } from "vitest";
import { Engine, Limits, type FormulaRequest } from "../src/index";

const rows = ["formula/eval-math", "formula/eval-logical"].flatMap((suite) => loadSuite(suite).cases)
  .filter((row) => /\b(?:CEILING\.MATH|FLOOR\.MATH|SIGN|QUOTIENT|XOR)\(/.test((row.input as unknown as FormulaRequest).formulas.result));

it.each(rows)("scalar math and XOR match $id", (row) => {
  const out = new Engine().evaluate(row.input as unknown as FormulaRequest);
  expect(out.ok).toBe(true);
  if (!out.ok) return;
  const { format: _format, detail: _detail, ...value } = out.results.result.value as unknown as Record<string, unknown>;
  expect(deepEquals({ value }, row.expected, row.tolerance)).toBe(true);
});

it.each([
  ['=CEILING.MATH(1E300,1E-300)', '#NUM!'], ['=FLOOR.MATH(1E300,1E-300)', '#NUM!'],
  ['=QUOTIENT(1E300,1E-300)', '#NUM!'], ['=SIGN(NA())', '#N/A'],
])("new scalar math keeps numeric errors finite: %s", (formula, error) => {
  const out = new Engine().evaluate({ version: 1, formulas: { x: formula } });
  expect(out.ok).toBe(true);
  if (out.ok) expect(out.results.x.value).toMatchObject({ t: 'error', v: error });
});

it("XOR propagates errors after true values and ignores text only in a range", () => {
  const out = new Engine().evaluate({ version: 1, formulas: {
    error: '=XOR(TRUE,1/0)', range: '=XOR({TRUE,"x",FALSE})', literal: '=XOR("x")',
  } });
  expect(out.ok).toBe(true);
  if (!out.ok) return;
  expect(out.results.error.value).toMatchObject({ t: 'error', v: '#DIV/0!' });
  expect(out.results.range.value).toEqual({ t: 'bool', v: true });
  expect(out.results.literal.value).toMatchObject({ t: 'error', v: '#VALUE!' });
});

it("XOR spends the deterministic budget for range values", () => {
  const out = new Engine({ limits: Limits.defaults().with({ maxSteps: 50 }) }).evaluate({
    version: 1, formulas: { x: '=XOR(r)' }, inputs: { r: { type: 'range', rows: Array.from({ length: 100 }, () => [true]) } },
  });
  expect(out).toMatchObject({ ok: false, code: 'FORMULA_LIMIT_STEPS', limit: 50 });
  expect(out).not.toHaveProperty('results');
});
