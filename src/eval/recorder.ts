import { plainJson } from "../json";
import { sha256 } from "../sha256";
import type { Cell, ScalarCell, Trace, TraceExternal, TraceLevel, TraceRead, TraceStep } from "../types";
import { Matrix } from "../value/matrix";
import { scalarCell } from "../value/values";

/**
 * Builds one formula's trace (SPEC.md section 10, schema/trace.schema.json):
 * what it read, which other formulas it depended on, and its steps. Levels:
 * `none` records nothing; `lookups` records lookup and criteria steps; `full`
 * records every function call. Hitting maxTraceSteps sets `truncated` and never
 * aborts.
 */
export class Recorder {
  private readonly reads = new Map<string, TraceRead>();
  private readonly dependsOn = new Set<string>();
  private readonly tables = new Set<string>();
  private readonly steps: TraceStep[] = [];
  private readonly externals: TraceExternal[] = [];
  private truncated = false;
  /** Set when the formula read the host clock. */
  clock: string | null = null;

  constructor(
    private readonly level: TraceLevel,
    private readonly maxSteps: number,
  ) {}

  /** Should this call get a step at this level? */
  wants(lookupOrCriteria: boolean): boolean {
    return this.level === "full" || (this.level === "lookups" && lookupOrCriteria);
  }

  read(ref: string, kind: TraceRead["kind"], source: TraceRead["source"], value: Matrix): void {
    if (this.level === "none" || this.reads.has(ref)) return;
    this.reads.set(
      ref,
      value.size > 1 || kind === "range"
        ? { ref, kind, source, shape: [value.height, value.width], digest: digest(value) }
        : { ref, kind, source, value: scalarCell(value.first()) },
    );
  }

  depends(binding: string): void {
    this.dependsOn.add(binding);
  }

  /** An input whose cells carried `formula` metadata, which is never evaluated. */
  ignoredMetadata(binding: string): void {
    this.tables.add(binding);
  }

  step(step: Omit<TraceStep, "id">): void {
    if (this.steps.length >= this.maxSteps) this.truncated = true;
    else this.steps.push({ id: this.steps.length + 1, ...step });
  }

  /** Recorded at EVERY level, `none` included: a run replays from these. */
  external(call: TraceExternal): void {
    this.externals.push(call);
  }

  truncate(): void {
    this.truncated = true;
  }

  trace(formula: string, value: Cell): Trace {
    return {
      formula,
      value,
      reads: [...this.reads.values()],
      dependsOn: [...this.dependsOn],
      steps: this.steps,
      volatile: { clock: this.clock, randomDraws: 0 },
      external: this.externals,
      truncated: this.truncated,
      ...(this.tables.size > 0 ? { formulaMetadataIgnored: [...this.tables] } : {}),
    };
  }
}

function digest(m: Matrix): string {
  const rows: ScalarCell[][] = m.rows.map((row) => row.map(scalarCell));
  return `sha256:${sha256(plainJson(rows))}`;
}
