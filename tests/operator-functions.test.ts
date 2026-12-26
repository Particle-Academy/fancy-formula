import { deepEquals, loadSuite } from "@particle-academy/fancy-conformance";
import { expect, it } from "vitest";
import { Engine, Limits, type FormulaRequest } from "../src/index";

const rows = ['formula/eval-operators', 'formula/security'].flatMap((suite) => loadSuite(suite).cases);
it.each(rows)("operator and security functions match $id without a skip", (row) => {
  const out = new Engine().evaluate(row.input as unknown as FormulaRequest);
  let actual: object;
  if (!out.ok) {
    const codes = out.code === 'FORMULA_CHECK_FAILED' ? [...new Set(out.diagnostics.map((d) => d.code))] : [];
    actual = codes.length === 1 && codes[0] === 'FORMULA_SYNTAX' ? { value: { t: 'error', v: '#ERROR!' } }
      : codes.length === 1 && codes[0] === 'FORMULA_ARITY' ? { value: { t: 'error', v: '#N/A' } } : { refused: out };
  } else {
    const { format: _format, detail: _detail, ...value } = out.results.result.value as unknown as Record<string, unknown>;
    actual = { value };
  }
  expect(deepEquals(actual, row.expected, row.tolerance)).toBe(true);
});

it("DIVIDE keeps its binary numeric result instead of rounding to the export", () => {
  const out = new Engine().evaluate({ version: 1, formulas: { x: '=DIVIDE(1,3)' } });
  expect(out.ok).toBe(true);
  if (out.ok) expect(out.results.x.value).toEqual({ t: 'number', v: 1 / 3 });
});

it("operators propagate the first error and preserve unary plus values", () => {
  const out = new Engine().evaluate({ version: 1, formulas: {
    left: '=ADD(NA(),1/0)', comparison: '=EQ(NA(),1)', text: '=UPLUS("abc")', boolean: '=UPLUS(TRUE)', bound: '=ISBETWEEN(5,1,10,NA())',
  } });
  expect(out.ok).toBe(true);
  if (!out.ok) return;
  for (const key of ['left', 'comparison', 'bound']) expect(out.results[key].value).toMatchObject({ t: 'error', v: '#N/A' });
  expect(out.results.text.value).toEqual({ t: 'string', v: 'abc' });
  expect(out.results.boolean.value).toEqual({ t: 'bool', v: true });
});

it("HYPERLINK is only label text and never an external provider call", () => {
  const out = new Engine().evaluate({ version: 1, formulas: {
    label: '=HYPERLINK("javascript:throw 1","=1+1")', default: '=HYPERLINK("https://example.com/no-request")', error: '=HYPERLINK(NA(),"label")',
  }, trace: 'full' });
  expect(out.ok).toBe(true);
  if (!out.ok) return;
  expect(out.results.label.value).toEqual({ t: 'string', v: '=1+1' });
  expect(out.results.default.value).toEqual({ t: 'string', v: 'https://example.com/no-request' });
  expect(out.results.error.value).toMatchObject({ t: 'error', v: '#N/A' });
  for (const trace of Object.values(out.traces)) expect(trace.external ?? []).toHaveLength(0);
});

it("HYPERLINK label text still obeys the host budget", () => {
  const out = new Engine({ limits: Limits.defaults().with({ maxTextLength: 4 }) }).evaluate({
    version: 1, formulas: { x: '=HYPERLINK("https://example.com","label")' },
  });
  expect(out).toMatchObject({ ok: false, code: 'FORMULA_LIMIT_TEXT', limit: 4 });
  expect(out).not.toHaveProperty('results');
});
