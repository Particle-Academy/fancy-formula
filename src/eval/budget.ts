import type { LimitCode } from "../errors";
import type { Limits } from "../limits";
import { general } from "../decimal";

/**
 * A broken limit, unwinding the WHOLE run. Internal: `Engine.evaluate()` turns
 * it into an abort, and no partial result survives it.
 */
export class LimitExceeded extends Error {
  constructor(
    readonly code: LimitCode,
    readonly limit: number,
    message: string,
  ) {
    super(message);
  }
}

/**
 * The deterministic step budget plus the wall-clock backstop. One per
 * `evaluate()`, shared by every formula in it.
 *
 * A step is a node visit or a unit of per-cell work, so the count is the same
 * on every machine and in every leg; only FORMULA_LIMIT_TIME can differ between
 * runs, which is why it has its own code.
 */
export class Budget {
  private steps = 0;
  private nextClockCheck = 1024;
  private readonly deadline: number;

  constructor(private readonly limits: Limits) {
    this.deadline = performance.now() + limits.get("wallClockMs");
  }

  step(n = 1): void {
    this.steps += n;
    const max = this.limits.get("maxSteps");
    if (this.steps > max) {
      throw new LimitExceeded("FORMULA_LIMIT_STEPS", max, `Evaluation exceeded ${max} steps.`);
    }
    if (this.steps >= this.nextClockCheck) {
      this.nextClockCheck = this.steps + 1024;
      this.checkTime();
    }
  }

  /** The clock alone, for work that is not counted in steps. */
  checkTime = (): void => {
    if (performance.now() <= this.deadline) return;
    const ms = this.limits.get("wallClockMs");
    throw new LimitExceeded("FORMULA_LIMIT_TIME", ms, `Evaluation exceeded ${ms} ms of wall-clock time.`);
  };

  /** A text value longer than maxTextLength UTF-16 units aborts (HYPOTHESIS H-34). */
  text(length: number): void {
    const max = this.limits.get("maxTextLength");
    if (length <= max) return;
    throw new LimitExceeded(
      "FORMULA_LIMIT_TEXT",
      max,
      `A text value reached ${general(length)} characters; the limit is ${max}.`,
    );
  }

  /** Check before allocating an array, including an intermediate result. */
  arrayCells(cells: number): void {
    const max = this.limits.get("maxArrayCells");
    if (cells > max) {
      throw new LimitExceeded("FORMULA_LIMIT_ARRAY", max, `An array reached ${cells} cells; the limit is ${max}.`);
    }
  }

  rangeCells(cells: number, ref: string): void {
    const max = this.limits.get("maxRangeCells");
    if (cells <= max) return;
    throw new LimitExceeded(
      "FORMULA_LIMIT_RANGE",
      max,
      `${ref} covers ${BigInt(cells)} cells; the limit is ${max}.`,
    );
  }
}
