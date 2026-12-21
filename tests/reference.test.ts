/**
 * This leg against what the PHP leg answered (tests/fixtures/php-reference.json,
 * written by scripts/build-ts-reference.php).
 *
 * The Google Sheets goldens pin what a formula is WORTH. These rows pin the
 * rest of the contract: messages, byte offsets, spans, traces, digests,
 * fingerprints, diagnostics and violation order. Documents are compared as JSON
 * TEXT, so a member in another order is a failure too.
 */
import { describe, expect, it } from "vitest";
import { compareBytes } from "../src/bytes";
import { civil, iso, isoDateTime, parseIso } from "../src/dates";
import { general, roundTo, snap } from "../src/decimal";
import { Criteria } from "../src/eval/criteria";
import { power } from "../src/eval/library/math";
import { numberFormat } from "../src/eval/library/text-date";
import { canonicalJson, echoNumber, jsonNumberText } from "../src/json";
import { sha256 } from "../src/sha256";
import {
  BLANK,
  compareText,
  ErrorValue,
  fold,
  parseNumber,
  scalarCell,
  toBool,
  type Scalar,
} from "../src/value/values";
import {
  CHECK_ERROR_CODES,
  Engine,
  Formula,
  FormulaError,
  LIMIT_CODES,
  PARSE_CODES,
  REFUSAL_CODES,
  violationRefusal,
  WARNING_CODES,
} from "../src/index";
import { engineFor, REFERENCE, timeless } from "./support/reference";

/** Every row that disagrees, so one failure shows the whole pattern and not its first case. */
function disagreements<T>(rows: readonly T[], check: (row: T) => { actual: unknown; expected: unknown }) {
  return rows.flatMap((row, i) => {
    const { actual, expected } = check(row);
    return JSON.stringify(actual) === JSON.stringify(expected) ? [] : [{ row: i, expected, actual }];
  });
}

describe("the fixture", () => {
  it("holds the rows it claims to, so nothing below passes over an empty list", () => {
    const { decimals, parses, requests, random, conformance, formats, serials } = REFERENCE;
    expect(decimals.length).toBeGreaterThan(400);
    expect(parses.length).toBeGreaterThan(120);
    expect(requests.length).toBeGreaterThanOrEqual(74);
    expect(formats.length).toBeGreaterThan(900);
    expect(serials.length).toBeGreaterThan(200);
    expect(random.rows).toHaveLength(1500);
    expect(Object.keys(conformance)).toHaveLength(687);
  });

  it("covers every outcome an evaluation can have", () => {
    const codes = new Set(REFERENCE.requests.map(({ evaluate }) => (evaluate as { code?: string }).code ?? "ok"));
    // Time is the one limit no two machines hit at the same place.
    const reachable = LIMIT_CODES.filter(
      (c) => !["FORMULA_LIMIT_TIME", "FORMULA_LIMIT_ARRAY", "FORMULA_LIMIT_LAMBDA_DEPTH"].includes(c),
    );
    expect([...codes].sort()).toEqual(["ok", ...REFUSAL_CODES, ...reachable].sort());
  });
});

describe("numbers", () => {
  it("rounds, snaps and prints every double as PHP does", () => {
    const places = [-3, -1, 0, 1, 2, 3, 6, 12];
    const modes = ["half", "up", "down"] as const;
    expect(
      disagreements(REFERENCE.decimals, ({ x, ...expected }) => ({
        expected,
        actual: {
          general: general(x),
          snap: snap(x),
          rounds: places.flatMap((p) => modes.map((mode) => roundTo(x, p, mode))),
          json: jsonNumberText(x),
          echo: Number.isInteger(x) ? null : echoNumber(x),
        },
      })),
    ).toEqual([]);
  });

  it("raises to a power as PHP does", () => {
    expect(
      disagreements(REFERENCE.powers, ({ x, y, r }) => ({ expected: r, actual: scalarCell(power(x, y)) })),
    ).toEqual([]);
  });

  // `**` is not the same function on every engine: Node 22's V8 answers
  // 10^-5 as 0.000009999999999999999 where Node 24 and PHP answer 0.00001. A
  // whole power is exact arithmetic, so it is held to the correctly rounded
  // double, and a decimal literal is an oracle that does not call pow().
  it("raises to a whole power correctly rounded, on every engine", () => {
    const answer = (x: number, y: number): number | string => {
      const r = power(x, y);
      return typeof r === "number" ? r : r.code;
    };
    const wrong: string[] = [];
    for (let k = 1; k <= 330; k++) {
      const sign = k % 2 === 0 ? 1 : -1;
      for (const [x, y, want] of [
        [10, -k, Number(`1e-${k}`)],
        [10, k, Number(`1e${k}`)],
        [-10, -k, sign * Number(`1e-${k}`)],
        [-10, k, sign * Number(`1e${k}`)],
      ]) {
        const expected = Number.isFinite(want) ? want : "#NUM!";
        const got = answer(x, y);
        if (got !== expected) wrong.push(`${x}^${y} = ${got}, want ${expected}`);
      }
    }
    expect(wrong).toEqual([]);
    expect(answer(1.0833, 12)).toBe(2.6120706404537457);
    expect(answer(2, -1074)).toBe(5e-324);
    expect(answer(2, -1075)).toBe(0); // exactly half the least subnormal: ties to even
    expect(answer(3, -679)).toBe(0); // below half of it: zero
    expect(answer(2, 1023)).toBe(Number("8.98846567431158e307"));
    expect(answer(2, 1024)).toBe("#NUM!");
    // Python's float(Fraction(x) ** n): the exact power, rounded once.
    expect(answer(1.0000001, 100000)).toBe(1.0100501665850403);
    expect(answer(0.95, 60)).toBe(0.046069798986951946);
    expect(answer(1.005, 360)).toBe(6.0225752122629865);
    expect(answer(-1.2, -37)).toBe(-0.0011756929019845804);
  });

  it("formats with TEXT codes as PHP does", () => {
    expect(
      disagreements(REFERENCE.formats, ([x, format, expected]) => ({ expected, actual: numberFormat(x, format) })),
    ).toEqual([]);
  });
});

describe("text", () => {
  it("reads numbers and booleans out of text as PHP does", () => {
    expect(
      disagreements(REFERENCE.numberTexts, ({ text, ...expected }) => {
        const bool = toBool(text);
        return {
          expected,
          actual: { number: parseNumber(text), bool: bool instanceof ErrorValue ? bool.detail : bool },
        };
      }),
    ).toEqual([]);
  });

  it("measures, folds and orders text as PHP does", () => {
    const { texts, pairs } = REFERENCE.textPairs;
    expect(disagreements(texts, (row) => ({ expected: row, actual: [row[0], row[0].length, fold(row[0])] }))).toEqual([]);
    expect(
      disagreements(pairs, ([a, b, folded, bytes]) => ({
        expected: [folded, Math.sign(bytes)],
        actual: [compareText(a, b), compareBytes(a, b)],
      })),
    ).toEqual([]);
  });

  it("parses and matches criteria as PHP does", () => {
    const { cells, rows } = REFERENCE.criteria;
    expect(
      disagreements(rows, ({ criteria, trace, hits }) => {
        const parsed = Criteria.from(criteria) as Criteria;
        const { matchedRows: _, ...actual } = parsed.trace([]);
        return {
          expected: { trace, hits },
          actual: {
            trace: actual,
            hits: cells.flatMap((cell, i) => (parsed.matches((cell ?? BLANK) as Scalar) ? [i] : [])),
          },
        };
      }),
    ).toEqual([]);
  });
});

describe("dates", () => {
  it("turns serials into dates as PHP does", () => {
    expect(
      disagreements(REFERENCE.serials, (row) => {
        const [serial, , a, , b] = row;
        return { expected: row, actual: [serial, civil(serial), a, iso(a), b, isoDateTime(b)] };
      }),
    ).toEqual([]);
  });

  it("reads ISO dates as PHP does", () => {
    expect(
      disagreements(REFERENCE.isoDates, (row) => ({
        expected: row,
        actual: [row[0], parseIso(row[0], false), parseIso(row[0], true)],
      })),
    ).toEqual([]);
  });
});

describe("parsing", () => {
  it.each(REFERENCE.parses.map((row) => [JSON.stringify(row.source).slice(0, 80), row] as const))(
    "%s",
    (_, { source, ...expected }) => {
      let actual: typeof expected;
      try {
        const f = Formula.parse(source);
        actual = { normalized: f.normalized(), spans: [...f.spans()], references: f.references() };
        if (expected.ast !== undefined) actual.ast = f.ast();
      } catch (e) {
        if (!(e instanceof FormulaError)) throw e;
        actual = { error: { code: e.errorCode, at: e.at, message: e.message } };
      }
      expect(JSON.stringify(actual)).toBe(JSON.stringify(expected));
    },
  );
});

describe("documents", () => {
  it("writes canonical JSON byte for byte", () => {
    expect(
      disagreements(REFERENCE.canonical, ({ json, canonical }) => ({
        expected: canonical,
        actual: canonicalJson(JSON.parse(json)),
      })),
    ).toEqual([]);
  });

  it("orders and caps violations as PHP does", () => {
    for (const { violations, refusal } of REFERENCE.refusals) {
      expect(JSON.stringify(violationRefusal(violations))).toBe(JSON.stringify(refusal));
    }
  });

  it("lists the same functions and the same codes", () => {
    expect(JSON.stringify(Engine.functions())).toBe(JSON.stringify(REFERENCE.functions));
    const ours = [PARSE_CODES, CHECK_ERROR_CODES, WARNING_CODES, LIMIT_CODES, REFUSAL_CODES].flat();
    expect([...ours].sort()).toEqual((Object.values(REFERENCE.codes as object).flat() as string[]).sort());
  });
});

describe("whole requests", () => {
  it.each(REFERENCE.requests.map((row) => [row.name, row] as const))(
    "%s",
    (_, { options, request, check, evaluate }) => {
      const engine = engineFor(options);
      const before = JSON.stringify(request);
      expect(JSON.stringify(engine.check(request))).toBe(JSON.stringify(check));
      expect(JSON.stringify(timeless(engine.evaluate(request)))).toBe(JSON.stringify(evaluate));
      // The request belongs to the host.
      expect(JSON.stringify(request)).toBe(before);
    },
  );
});

describe("random formulas", () => {
  it("answers every one as PHP does, trace and fingerprint included", () => {
    const { inputs, clock, rows } = REFERENCE.random;
    const engine = engineFor({ clock });
    const wrong = rows.flatMap(([formula, expected, digest]): object[] => {
      const request = { version: 1 as const, formulas: { r: formula }, inputs, trace: "full" as const };
      const evaluation = timeless(engine.evaluate(request));
      const answer = evaluation.ok ? evaluation.results.r : evaluation.code;
      if (JSON.stringify(answer) !== JSON.stringify(expected)) return [{ formula, expected, answer }];
      return sha256(canonicalJson([engine.check(request), evaluation])) === digest
        ? []
        : [{ formula, expected: "the same trace, diagnostics and fingerprint", answer: "a different digest" }];
    });
    expect(wrong).toEqual([]);
  });
});
