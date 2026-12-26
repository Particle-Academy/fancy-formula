import { deepEquals, loadSuite } from "@particle-academy/fancy-conformance";
import { describe, expect, it } from "vitest";
import { Engine, Limits, type FormulaRequest } from "../src/index";

describe("captured information functions without skips", () => {
  it.each(loadSuite("formula/eval-info").cases)("$id", (row) => {
    const out = new Engine().evaluate(row.input as unknown as FormulaRequest);
    expect(out.ok, row.id).toBe(true);
    if (!out.ok) return;
    const { format: _format, detail: _detail, ...value } = out.results.result.value as unknown as Record<string, unknown>;
    expect(deepEquals({ value }, row.expected, row.tolerance), row.id).toBe(true);
  });
});

it("parentheses do not change the type of a one-cell array literal", () => {
  const out = new Engine().evaluate({ version: 1, formulas: { direct: '=TYPE({1})', wrapped: '=TYPE(({1}))' } });
  expect(out.ok).toBe(true);
  if (!out.ok) return;
  expect(out.results.direct.value).toEqual({ t: 'number', v: 64 });
  expect(out.results.wrapped.value).toEqual(out.results.direct.value);
});

it.each(['=TYPE({1,2,3})', '=TYPE(SUMPRODUCT({1;2}*{1,2}))', '=TYPE(SUMPRODUCT(-S!A1:A3))'])("enforces the array budget before allocating an intermediate: %s", (formula) => {
  const out = new Engine({ limits: Limits.defaults().with({ maxArrayCells: 2 }) })
    .evaluate({ version: 1, formulas: { x: formula }, inputs: { 'S!A1:A3': { type: 'range', rows: [[1], [2], [3]] } } });
  expect(out).toMatchObject({ ok: false, code: "FORMULA_LIMIT_ARRAY", limit: 2 });
  expect(out).not.toHaveProperty("results");
});
