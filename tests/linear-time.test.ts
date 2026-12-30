import { describe, expect, it } from "vitest";
import { Engine, type FormulaRequest } from "../src/index";
import { trimBoth, trimRight } from "../src/trim";

/**
 * The largest text a cell may hold, built so that a pattern anchored only at the
 * end tries again at every character. Before 0.3.1 the first three took about four seconds each.
 */
const LONG = 49_000;
const LIMIT_MS = 1_000;

function timed(formula: string) {
  const start = performance.now();
  const out = new Engine().evaluate({ version: 1, formulas: { x: formula }, trace: "none" } as unknown as FormulaRequest);
  const ms = performance.now() - start;
  expect(out.ok).toBe(true);
  if (!out.ok) throw new Error(JSON.stringify(out));
  return { ms, value: out.results.x.value };
}

describe("text at the length limit takes linear time", () => {
  it.each([
    ["TRIM", `=LEN(TRIM("a"&REPT(" ",${LONG})&"a"))`, { t: "number", v: 3 }],
    ["DATEVALUE", `=IFERROR(DATEVALUE("a"&REPT(" ",${LONG})&"a"),"no date")`, { t: "string", v: "no date" }],
    ["TEXT with optional decimals", `=LEN(TEXT(1,"0."&REPT("#",${LONG})&"0"))`, { t: "number" }],
    ["TEXT with grouping", `=LEN(TEXT(1,"#,"&REPT("0",${LONG - 20000})))`, { t: "number" }],
  ])("%s", (_name, formula, expected) => {
    const { ms, value } = timed(formula);
    expect(value).toMatchObject(expected);
    expect(ms).toBeLessThan(LIMIT_MS);
  });
});

describe("the trims take off what the patterns took off", () => {
  it.each(["", " ", "a", " a ", "\t a b \t", "\r\n a \v\0", "a ", "  ", "\u00a0a\u00a0"])("%j", (text) => {
    expect(trimBoth(text, " \t")).toBe(text.replace(/^[ \t]+|[ \t]+$/g, ""));
    expect(trimBoth(text, " \t\r\n\0\v")).toBe(text.replace(/^[ \t\r\n\0\v]+|[ \t\r\n\0\v]+$/g, ""));
    expect(trimRight(text, " ")).toBe(text.replace(/ +$/, ""));
  });
});
