/**
 * The Google Sheets goldens: fancy-conformance's `formula/*` suites, captured
 * from Google Sheets and run against this leg exactly as php/tests/
 * ConformanceTest.php runs them against PHP. The same rows pass and the same
 * rows are skipped, for the same reasons.
 */
import { listSuites, suiteVersion } from "@particle-academy/fancy-conformance";
import { describe, expect, it } from "vitest";
import COMPOSER from "../composer.json" with { type: "json" };
import PACKAGE from "../package.json" with { type: "json" };
import { canonicalJson } from "../src/json";
import { sha256 } from "../src/sha256";
import GAPS from "./conformance-gaps.json" with { type: "json" };
import { captureId, EXPORT_PRECISION, requestOf, rowsOf, runSuite, SUITES } from "./support/goldens";
import { engineFor, REFERENCE } from "./support/reference";

/** Moved deliberately, with the PHP leg, after re-running every suite in both. */
const PINNED = "0.70.0";

describe("the pinned fixture set", () => {
  it("is the one installed, and the one both legs declare", () => {
    console.info(`fancy-conformance installed: ${suiteVersion()}, pinned: ${PINNED}`);
    expect(suiteVersion()).toBe(PINNED);
    expect(PACKAGE.devDependencies["@particle-academy/fancy-conformance"]).toBe(`^${PINNED}`);
    expect(COMPOSER["require-dev"]["particle-academy/fancy-conformance"]).toBe(`^${PINNED}`);
  });

  it("has no formula suite this file does not run", () => {
    const present = listSuites().filter((suite) => suite.startsWith("formula/"));
    expect([...SUITES].sort()).toEqual(present.sort());
  });
});

describe("Google Sheets goldens", () => {
  const results = new Map(SUITES.map((suite) => [suite, runSuite(suite)]));

  it.each(SUITES)("%s", (suite) => {
    const { passed, failed, skipped } = results.get(suite)!;
    const lines = skipped.map(({ id, reason }) => `  skip ${id}: ${reason}`);
    console.info(
      [`${suite}: ${passed} passed, ${failed.length} failed, ${skipped.length} skipped`, ...lines].join("\n"),
    );
    expect(failed).toEqual([]);
    // The vacuity floor: a suite that ran nothing reports no failures too.
    expect(passed).toBeGreaterThan(0);
    for (const { reason } of skipped) expect(reason).toMatch(/^slice 2: /);
  });

  it("accounts for all 687 rows: 482 pass and 205 wait for slice 2", () => {
    const count = (pick: (r: ReturnType<typeof runSuite>) => number): number =>
      [...results.values()].reduce((n, r) => n + pick(r), 0);
    expect(SUITES.flatMap(rowsOf)).toHaveLength(687);
    expect({ passed: count((r) => r.passed), skipped: count((r) => r.skipped.length) }).toEqual({
      passed: 482,
      skipped: 205,
    });
  });

  it("declares every row it skips in conformance-gaps.json, and no other", () => {
    const skipped: Record<string, string[]> = {};
    for (const [suite, r] of results) {
      const ids = new Set(r.skipped.map(({ id }) => id));
      if (ids.size > 0) skipped[suite] = rowsOf(suite).filter((row) => ids.has(captureId(row))).map(({ id }) => id).sort();
    }
    expect(GAPS).toEqual({ fixtures: PINNED, gaps: skipped });
  });

  it("names only export-precision rows that exist", () => {
    const ids = new Set(SUITES.flatMap(rowsOf).map(captureId));
    expect(Object.keys(EXPORT_PRECISION).filter((id) => !ids.has(id))).toEqual([]);
    expect(Object.keys(EXPORT_PRECISION)).toHaveLength(4);
  });
});

/**
 * Every row again, the skipped ones included, against the digest of the PHP
 * leg's WHOLE answer at trace `full`: check report, value, trace, warnings,
 * fingerprint. A slice-2 row must be refused in the same words.
 */
describe("the PHP leg's whole answer", () => {
  it.each(SUITES)("%s", (suite) => {
    const engine = engineFor();
    const wrong = rowsOf(suite).filter((row) => {
      const request = { ...requestOf(row), trace: "full" as const };
      const answer = canonicalJson([engine.check(request), engine.evaluate(request)]);
      return sha256(answer) !== REFERENCE.conformance[`${suite}#${row.id}`];
    });
    expect(wrong.map(captureId)).toEqual([]);
  });
});
