import { deepEquals, loadSuite } from "@particle-academy/fancy-conformance";
import { expect, it } from "vitest";
import { Engine, Limits, type FormulaRequest } from "../src/index";

const rows = ['formula/eval-date', 'formula/dates'].flatMap((suite) => loadSuite(suite).cases);
it.each(rows)("calendar functions match $id without a skip", (row) => {
  const out = new Engine().evaluate(row.input as unknown as FormulaRequest);
  expect(out.ok).toBe(true);
  if (!out.ok) return;
  const { format: _format, detail: _detail, ...value } = out.results.result.value as unknown as Record<string, unknown>;
  expect(deepEquals({ value }, row.expected, row.tolerance)).toBe(true);
});

it("parses calendar dates without evaluating text", () => {
  const out = new Engine().evaluate({ version: 1, formulas: {
    invalid: '=DATEVALUE("2025-02-29")', code: '=DATEVALUE("=1+1")', mode: '=WEEKDAY(46322,10)', unit: '=DATEDIF(1,2,"bad")', holiday: '=NETWORKDAYS(1,5,{#N/A})',
  } });
  expect(out.ok).toBe(true);
  if (!out.ok) return;
  for (const key of ['invalid', 'code']) expect(out.results[key].value).toMatchObject({ t: 'error', v: '#VALUE!' });
  for (const key of ['mode', 'unit']) expect(out.results[key].value).toMatchObject({ t: 'error', v: '#NUM!' });
  expect(out.results.holiday.value).toMatchObject({ t: 'error', v: '#N/A' });
});

it("excludes duplicate and weekend holidays only once", () => {
  const out = new Engine().evaluate({ version: 1, formulas: {
    count: '=NETWORKDAYS(DATE(2026,10,9),DATE(2026,10,12),{46307,46307,46305})',
    forward: '=WORKDAY(DATE(2026,10,9),1,{46307,46307,46305})', zero: '=WORKDAY(DATE(2026,10,10),0)',
  } });
  expect(out.ok).toBe(true);
  if (!out.ok) return;
  expect(out.results.count.value).toEqual({ t: 'number', v: 1 });
  expect(out.results.forward.value).toMatchObject({ t: 'number', v: 46308 });
  expect(out.results.zero.value).toMatchObject({ t: 'number', v: 46305 });
});

it.each([
  ['=NETWORKDAYS(1,1E12)', 50], ['=WORKDAY(46322,1E12)', 50], ['=WORKDAY(46322,1,holidays)', 10],
  ['=WORKDAY(46322,1)', 5],
  ['=NETWORKDAYS(46322,46323)', 5],
] as const)("bounds working-calendar scans and holiday traversal: %s", (formula, steps) => {
  const out = new Engine({ limits: Limits.defaults().with({ maxSteps: steps }) }).evaluate({
    version: 1, formulas: { x: formula }, inputs: { holidays: { type: 'range', rows: Array.from({ length: 20 }, () => [46307]) } },
  });
  expect(out).toMatchObject({ ok: false, code: 'FORMULA_LIMIT_STEPS', limit: steps });
  expect(out).not.toHaveProperty('results');
});
