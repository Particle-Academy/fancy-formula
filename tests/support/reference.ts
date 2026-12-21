/** What the PHP leg answered, and the one way this leg's answers are put beside it. */
import { readFileSync } from "node:fs";
import type { AstNode, Evaluation, ExternalProvider, FormulaRequest, ScalarCell } from "../../src/index";
import { Engine, FixedClock, FunctionPolicy, Limits, Seed, type LimitValues } from "../../src/index";

export interface OptionsSpec {
  limits?: Partial<LimitValues>;
  clock?: [string, string];
  seed?: string;
  providers?: [name: string, response: ScalarCell | null][];
  only?: string[];
  deny?: string[];
}

type Triple = [number, number, number];

export interface Reference {
  functions: unknown[];
  codes: unknown;
  decimals: {
    x: number;
    general: string;
    snap: number;
    rounds: number[];
    json: string;
    echo: string | null;
  }[];
  powers: { x: number; y: number; r: ScalarCell }[];
  numberTexts: { text: string; number: number | null; bool: boolean | string }[];
  textPairs: { texts: [string, number, string][]; pairs: [string, string, number, number][] };
  criteria: {
    cells: (string | number | boolean | null)[];
    rows: { criteria: string; trace: object; hits: number[] }[];
  };
  formats: [number, string, string | null][];
  serials: [number, Triple, number, string, number, string][];
  isoDates: [string, number | null, number | null][];
  parses: {
    source: string;
    normalized?: string;
    spans?: [number, [number, number]][];
    references?: object;
    ast?: AstNode;
    error?: { code: string; at: number; message: string };
  }[];
  canonical: { json: string; canonical: string }[];
  refusals: { violations: never[]; refusal: object }[];
  requests: {
    name: string;
    options: OptionsSpec;
    request: FormulaRequest;
    check: object;
    evaluate: object;
  }[];
  random: {
    inputs: FormulaRequest["inputs"];
    clock: [string, string];
    rows: [formula: string, answer: unknown, digest: string][];
  };
  conformance: Record<string, string>;
}

export const REFERENCE = JSON.parse(
  readFileSync(new URL("../fixtures/php-reference.json", import.meta.url), "utf8"),
) as Reference;

/** The provider the generator registers: a fixed answer, its first argument, or who called it. */
function provider([name, response]: [string, ScalarCell | null]): ExternalProvider {
  return {
    name: () => name,
    call: (args, { binding, function: fn }) =>
      response ?? args[0] ?? { t: "string", v: `${binding}/${fn}` },
  };
}

export function engineFor(spec: OptionsSpec = {}): Engine {
  const policy = spec.only ? FunctionPolicy.only(spec.only) : FunctionPolicy.all();
  return new Engine({
    limits: Limits.defaults().with({ wallClockMs: 30000, ...spec.limits }),
    clock: spec.clock && new FixedClock(...spec.clock),
    random: spec.seed === undefined ? undefined : Seed.fromString(spec.seed),
    providers: (spec.providers ?? []).map(provider),
    functions: spec.deny ? policy.deny(spec.deny) : policy,
  });
}

/** An evaluation without `elapsedMs`, the one machine-dependent member. */
export function timeless(evaluation: Evaluation): Evaluation {
  if (evaluation.ok) {
    for (const trace of Object.values(evaluation.traces)) {
      for (const call of trace.external) delete call.elapsedMs;
    }
  }
  return evaluation;
}
