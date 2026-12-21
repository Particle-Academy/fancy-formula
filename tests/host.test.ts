/**
 * What a host can rely on and a hostile request cannot do: the parts of this leg
 * that have no row in the shared fixtures, because they are JavaScript's own
 * (prototypes, promises, NaN) or because the PHP leg stops, loops or answers
 * nonsense there.
 */
import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { compareBytes } from "../src/bytes";
import { sha256 } from "../src/sha256";
import {
  Engine,
  FixedClock,
  Formula,
  FormulaError,
  FunctionPolicy,
  Limits,
  RULE_ORDER,
  Seed,
  violationRefusal,
  type Clock,
  type EngineOptions,
  type EvaluationSuccess,
  type FormulaRequest,
  type ScalarCell,
} from "../src/index";
import VIOLATION_SCHEMA from "../schema/evaluation.schema.json" with { type: "json" };

const request = (formulas: string | Record<string, string>, more: object = {}): FormulaRequest => ({
  version: 1,
  formulas: typeof formulas === "string" ? { x: formulas } : formulas,
  ...more,
});

function run(r: FormulaRequest, options: EngineOptions = {}): EvaluationSuccess {
  const out = new Engine(options).evaluate(r);
  if (!out.ok) throw new Error(JSON.stringify(out));
  return out;
}

const value = (formula: string, more: object = {}, options: EngineOptions = {}): unknown =>
  run(request(formula, more), options).results.x.value;

describe("hashing and ordering", () => {
  it("is SHA-256, at every padding boundary and past ASCII", () => {
    const texts = [
      ...Array.from({ length: 200 }, (_, n) => "x".repeat(n)),
      "é".repeat(77),
      "\u{1F600}日本",
      "a".repeat(100_000),
    ];
    for (const text of texts) {
      expect(sha256(text)).toBe(createHash("sha256").update(text, "utf8").digest("hex"));
    }
  });

  it("orders by UTF-8 bytes, which UTF-16 order is not", () => {
    const texts = ["", "a", "ab", "é", "�", "", "\u{1F600}", "\u{1F601}", "\u{10000}", "퟿"];
    for (const a of texts) {
      for (const b of texts) {
        expect(compareBytes(a, b)).toBe(Math.sign(Buffer.compare(Buffer.from(a), Buffer.from(b))) + 0);
      }
    }
    expect("\u{1F600}" < "�").toBe(true);
    expect(compareBytes("\u{1F600}", "�")).toBe(1);
  });
});

describe("host policy", () => {
  it("limits: a host loosens up to the ceiling, a request only tightens", () => {
    expect(Limits.defaults().get("maxSteps")).toBe(1_000_000);
    const host = Limits.defaults().with({ maxFormulaBytes: 65536, maxSteps: 500 });
    expect(host.get("maxFormulaBytes")).toBe(65536);
    expect(() => Limits.defaults().with({ maxFormulaBytes: 65537 })).toThrow(RangeError);
    expect(() => Limits.defaults().with({ maxDepth: 0 })).toThrow(RangeError);
    expect(() => Limits.defaults().with({ maxDepth: 1.5 })).toThrow(RangeError);
    expect(() => Limits.defaults().with({ toString: 5 } as object)).toThrow("Unknown limit");
    const tightened = host.tighten({ maxSteps: 499, maxFormulaBytes: 99999, maxDepth: "3" });
    expect([tightened.get("maxSteps"), tightened.get("maxFormulaBytes"), tightened.get("maxDepth")]).toEqual([
      499, 65536, 64,
    ]);
    expect(host.tighten({ maxSteps: 501 }).get("maxSteps")).toBe(500);
  });

  it("refuses a bad clock, zone or provider at construction, never mid-run", () => {
    expect(() => new FixedClock("2026-02-30T00:00:00", "UTC")).toThrow(RangeError);
    expect(() => new FixedClock("2026-10-27", "UTC")).toThrow(RangeError);
    expect(() => new FixedClock("2026-10-27T09:00:00", "not a zone!")).toThrow(RangeError);
    const clock: Clock = { localDateTime: () => "yesterday", zone: () => "UTC" };
    expect(() => new Engine({ clock })).toThrow(RangeError);
    const provider = (name: string) => ({ name: () => name, call: (): ScalarCell => ({ t: "empty" }) });
    expect(() => new Engine({ providers: [provider("SUM")] })).toThrow("not an external function");
    expect(() => new Engine({ providers: [provider("IMAGE"), provider("image")] })).toThrow("Two providers");
  });

  it("reads the clock once per run", () => {
    let reads = 0;
    const clock: Clock = {
      localDateTime: () => `2026-10-27T09:00:${String(reads++).padStart(2, "0")}`,
      zone: () => "Europe/London",
    };
    const engine = new Engine({ clock });
    reads = 0;
    const out = engine.evaluate(request({ a: "=NOW()", b: "=NOW()+a*0", same: "=a=b" }));
    expect(out.ok && out.results.same.value).toEqual({ t: "bool", v: true });
    expect(reads).toBe(1);
  });

  it("seeds from the SHA-256 of a string", () => {
    const seed = Seed.fromString("quote-8812");
    expect(seed.digest).toBe(createHash("sha256").update("quote-8812").digest("hex"));
    expect(Buffer.from(seed.state()).toString("hex")).toBe(seed.digest.slice(0, 32));
  });

  it("function policy folds case and composes", () => {
    const policy = FunctionPolicy.only(["sum", "max"]).deny(["MAX"]);
    expect(["SUM", "Sum", "MAX", "MIN"].map((name) => policy.allows(name))).toEqual([true, true, false, false]);
  });

  it("a provider is synchronous: a promise is not a cell", () => {
    const provider = {
      name: () => "IMPORTDATA",
      call: () => Promise.resolve({ t: "number", v: 1 }) as unknown as ScalarCell,
    };
    expect(value('=IMPORTDATA("https://example.com")', {}, { providers: [provider] })).toMatchObject({
      t: "error",
      v: "#VALUE!",
    });
  });
});

describe("hostile requests", () => {
  it("cannot reach a prototype", () => {
    const hostile = JSON.parse(
      '{"version":1,"formulas":{"__proto__":"=constructor+1","x":"=__proto__*2"},' +
        '"inputs":{"constructor":{"type":"number","value":4,"__proto__":{"polluted":true}}},' +
        '"outputs":{"__proto__":{"type":"number"},"x":{}}}',
    ) as FormulaRequest;
    const out = run(hostile);
    expect(Object.keys(out.results)).toEqual(["__proto__", "x"]);
    expect(out.results.x.value).toEqual({ t: "number", v: 10 });
    expect(Object.getPrototypeOf(out.results)).toBe(Object.prototype);
    expect(({} as { polluted?: boolean }).polluted).toBeUndefined();
  });

  it("treats an inherited member as absent", () => {
    const inputs = { n: Object.create({ type: "number", value: 5 }) as object };
    expect(new Engine().check(request("=1", { inputs })).ok).toBe(false);
  });

  it("answers for anything at all in place of a request", () => {
    for (const junk of [null, undefined, 5, "x", [], { formulas: 5 }, { formulas: ["=1"] }, { inputs: null }]) {
      const out = new Engine().evaluate(junk as unknown as FormulaRequest);
      expect(out).toMatchObject({ ok: false, code: "FORMULA_CHECK_FAILED" });
    }
  });

  it("a member that is undefined is a member that is absent", () => {
    const bare = request("=n", { inputs: { n: { type: "number", value: 2 } } });
    const holes = request("=n", {
      inputs: { n: { type: "number", value: 2, currency: undefined, constraints: undefined }, m: undefined },
      outputs: undefined,
    });
    expect(run(holes)).toEqual(run(bare));
  });

  it("refuses NaN and infinity, which JSON cannot carry but an object can", () => {
    for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, "9".repeat(400)]) {
      const report = new Engine().check(request("=n", { inputs: { n: { type: "number", value: bad } } }));
      expect(report.diagnostics.map((d) => d.code)).toEqual(["FORMULA_INPUT_INVALID"]);
    }
  });

  it("text that looks like a formula stays text, wherever it is", () => {
    const cell = "=IMPORTXML(\"https://example.com\")";
    const inputs = {
      t: { type: "text", value: cell },
      r: { type: "range", rows: [[cell]] },
    };
    expect(value("=t&r", { inputs })).toEqual({ t: "string", v: cell + cell });
  });
});

/**
 * Each of these stopped, looped or threw in the PHP leg at 0.1.0. Since then the
 * PHP leg answers the same (php/tests/BoundsTest.php), except the wildcard.
 */
describe("work is bounded where the reference is not", () => {
  it("a row past every integer is one empty cell", () => {
    expect(value("=ISBLANK(A!A99999999999999999999)")).toEqual({ t: "bool", v: true });
    const out = new Engine().evaluate(request("=SUM(A!A1:B99999999999999999999)"));
    expect(out).toMatchObject({ ok: false, code: "FORMULA_LIMIT_RANGE", at: "x" });
  });

  it("a table span of two billion is a problem, not an allocation", () => {
    const table = (cell: object) => ({
      type: "table",
      table: { rows: [{ cells: [{ t: "number", v: 1, ...cell }] }] },
    });
    const inputs = {
      down: table({ rowSpan: 2_000_000_000 }),
      across: table({ colSpan: 2_000_000_000 }),
    };
    const { diagnostics } = new Engine().check(request("=1", { inputs }));
    expect(diagnostics.map((d) => [d.target, d.message])).toEqual([
      ["across", "across lays out to more than 5000000 cells."],
      ["down", "down has a span reaching below its last row."],
    ]);
  });

  it("a wildcard cannot backtrack, and its work counts against the clock", () => {
    const text = "a".repeat(40_000);
    const inputs = { t: { type: "range", rows: [[text], [`${text}b`]] } };
    expect(value('=COUNTIF(t,"*a*a*a*a*a*a*a*b")', { inputs })).toEqual({ t: "number", v: 1 });
    const heavy = `=COUNTIF(t,"*${"a".repeat(7000)}?b?")`;
    const out = new Engine({ limits: Limits.defaults().with({ wallClockMs: 5 }) }).evaluate(
      request(heavy, { inputs }),
    );
    expect(out).toMatchObject({ ok: false, code: "FORMULA_LIMIT_TIME", limit: 5, at: "x" });
  });

  it("infinity never surfaces", () => {
    const largest = "1.7976931348623157E+308";
    const formulas = {
      a: `=ROUND(${largest},0)`,
      b: `=ROUNDUP(-${largest},-300)`,
      c: '=TEXT(1.5E+308,"0%")',
      d: "=MROUND(1E+308,1E-10)",
      e: "=CEILING(1E+308,1E-10)",
      f: "=1E+308*10",
      g: "=SUM(1E+308,1E+308)",
      h: "=1E+999",
    };
    for (const [name, { value: cell }] of Object.entries(run(request(formulas)).results)) {
      expect([name, cell]).toMatchObject([name, { t: "error", v: "#NUM!" }]);
    }
  });

  it("a date past the calendar is #NUM!, never a crash", () => {
    const formulas = { a: "=YEAR(9223372036854774784)", b: "=EDATE(9223372036854774784,1)" };
    for (const { value: cell } of Object.values(run(request(formulas)).results)) {
      expect(cell).toMatchObject({ t: "error", v: "#NUM!" });
    }
  });

  it("a chain and a cycle of 5000 formulas do not overflow the stack", () => {
    const engine = new Engine({ limits: Limits.defaults().with({ maxFormulas: 5000 }) });
    const names = Array.from({ length: 5000 }, (_, i) => `step_${i}`);
    const chain = Object.fromEntries(names.map((n, i) => [n, i === 0 ? "=1" : `=${names[i - 1]}+1`]));
    const out = engine.evaluate(request(chain, { outputs: { step_4999: {} }, trace: "none" }));
    expect(out.ok && out.results.step_4999.value).toEqual({ t: "number", v: 5000 });
    const { diagnostics } = engine.check(request({ ...chain, step_0: "=step_4999" }));
    expect(diagnostics.map((d) => d.code)).toEqual(["FORMULA_CIRCULAR"]);
    expect(diagnostics[0].related).toHaveLength(5001);
  });

  it("a long unique key column is checked in one pass", () => {
    const rows = Array.from({ length: 100_000 }, (_, i) => [i]);
    const inputs = { r: { type: "range", rows: [...rows, [7]], constraints: { key: { column: 1, unique: true } } } };
    const started = performance.now();
    const out = new Engine().evaluate(request("=1", { inputs }));
    expect(out).toMatchObject({ violations: [{ input: "r", rule: "key.unique", row: 100_001, got: 7 }] });
    expect(performance.now() - started).toBeLessThan(5000);
  });
});

describe("parsing", () => {
  it("throws a FormulaError with a code, a byte offset and the reason alone", () => {
    let error: unknown;
    try {
      Formula.parse('="é"+|');
    } catch (e) {
      error = e;
    }
    expect(error).toBeInstanceOf(FormulaError);
    // Byte 6: the quote, the two bytes of the letter, the quote, the plus.
    expect(error).toMatchObject({ errorCode: "FORMULA_SYNTAX", at: 6, reason: "Unexpected '|'" });
  });

  it("counts length in UTF-8 bytes and takes its own limits", () => {
    expect(() => Formula.parse('="ééé"', 8)).toThrow("too long");
    expect(Formula.parse('="ééé"', 9).normalized()).toBe('="ééé"');
    expect(() => Formula.parse("=((1))", 100, 2)).toThrow("nested too deeply");
  });
});

describe("the contract files", () => {
  it("ranks exactly the rules the schema names", () => {
    const text = JSON.stringify(VIOLATION_SCHEMA);
    for (const rule of RULE_ORDER) expect(text).toContain(`"${rule}"`);
  });

  it("refuses a refusal with nothing in it", () => {
    expect(() => violationRefusal([])).toThrow(RangeError);
    expect(() => violationRefusal([{ input: "x", rule: "nope" as never }])).toThrow("Unknown violation rule");
  });
});
