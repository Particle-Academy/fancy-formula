/**
 * Host policy: constructor state, NEVER request data (SPEC.md section 8.3).
 */
import { asciiUpper } from "./bytes";
import { parseIso } from "./dates";
import { EXTERNAL } from "./functions";
import { Limits } from "./limits";
import { sha256 } from "./sha256";
import type { ScalarCell } from "./types";

/**
 * A LOCAL date-time and the IANA zone it is in. The host does any zone
 * conversion; the engine consults no time zone database. It is read ONCE per
 * `evaluate()`, so every NOW() in a run sees the same instant.
 */
export interface Clock {
  /** `YYYY-MM-DDTHH:MM:SS`, a real calendar date and time. */
  localDateTime(): string;
  /** An IANA zone name, such as `Europe/London`. Recorded, never consulted. */
  zone(): string;
}

/** A clock that always reads the same local date-time: `new FixedClock("2026-10-27T09:00:00", "Europe/London")`. */
export class FixedClock implements Clock {
  readonly #localDateTime: string;
  readonly #zone: string;

  constructor(localDateTime: string, zone: string) {
    if (parseIso(localDateTime, true) === null) {
      throw new RangeError("A clock needs a real local date-time, YYYY-MM-DDTHH:MM:SS.");
    }
    if (!/^[A-Za-z_]+(?:\/[A-Za-z0-9_+-]+)*\n?$/.test(zone)) {
      throw new RangeError("A clock needs an IANA zone name, such as Europe/London.");
    }
    this.#localDateTime = localDateTime;
    this.#zone = zone;
  }

  localDateTime(): string {
    return this.#localDateTime;
  }

  zone(): string {
    return this.#zone;
  }
}

/**
 * A host seed for the random functions (SPEC.md section 11.3). Slice 1 folds
 * its digest into the fingerprint and does not evaluate the random functions
 * yet: with a seed they report FORMULA_UNKNOWN_FUNCTION ("a later slice"),
 * without one FORMULA_NEEDS_SEED.
 */
export class Seed {
  private constructor(
    /** Lower-case hex SHA-256 of the seed string. */
    readonly digest: string,
  ) {}

  static fromString(seed: string): Seed {
    return new Seed(sha256(seed));
  }

  /** The 128-bit xoshiro128** state: the first 16 bytes of the digest. */
  state(): Uint8Array {
    return Uint8Array.from({ length: 16 }, (_, i) => Number.parseInt(this.digest.slice(i * 2, i * 2 + 2), 16));
  }
}

/**
 * Which functions a host allows. One it refuses is FORMULA_REFUSED_FUNCTION at
 * `check()`: `FunctionPolicy.all().deny(["NOW"])`, `FunctionPolicy.only(["SUM"])`.
 */
export class FunctionPolicy {
  private constructor(
    private readonly allowed: ReadonlySet<string> | null,
    private readonly denied: ReadonlySet<string>,
  ) {}

  static all(): FunctionPolicy {
    return new FunctionPolicy(null, new Set());
  }

  static only(names: readonly string[]): FunctionPolicy {
    return new FunctionPolicy(new Set(names.map(asciiUpper)), new Set());
  }

  deny(names: readonly string[]): FunctionPolicy {
    return new FunctionPolicy(this.allowed, new Set([...this.denied, ...names.map(asciiUpper)]));
  }

  allows(name: string): boolean {
    const upper = asciiUpper(name);
    return !this.denied.has(upper) && (this.allowed === null || this.allowed.has(upper));
  }
}

/** What a provider is told about the call it serves. */
export interface ProviderContext {
  /** The function name, upper-case. */
  function: string;
  /** The formula binding being evaluated. */
  binding: string;
}

/**
 * The ONLY way an external function (IMPORTXML, GOOGLEFINANCE, ...) runs.
 *
 * `call` is SYNCHRONOUS, because the engine is: a host that has to fetch
 * something fetches it first and serves it from memory here. A response that is
 * not a scalar exchange cell, a Promise included, is a `#VALUE!`.
 */
export interface ExternalProvider {
  /** The upper-case function name served. */
  name(): string;
  call(args: ScalarCell[], context: ProviderContext): ScalarCell;
}

export interface EngineOptions {
  /** Default `Limits.defaults()`. */
  limits?: Limits;
  /** Without one, NOW and TODAY are FORMULA_NEEDS_CLOCK. */
  clock?: Clock;
  /** Without one, the random functions are FORMULA_NEEDS_SEED. */
  random?: Seed;
  providers?: readonly ExternalProvider[];
  /** Default `FunctionPolicy.all()`. */
  functions?: FunctionPolicy;
}

export interface ResolvedOptions {
  limits: Limits;
  clock: Clock | null;
  random: Seed | null;
  providers: ReadonlyMap<string, ExternalProvider>;
  functions: FunctionPolicy;
}

/** Validated at construction, so a bad clock or provider never surfaces mid-run. */
export function resolveOptions(options: EngineOptions): ResolvedOptions {
  const clock = options.clock ?? null;
  if (clock !== null && parseIso(clock.localDateTime(), true) === null) {
    throw new RangeError("The clock must give a real local date-time, YYYY-MM-DDTHH:MM:SS.");
  }
  const providers = new Map<string, ExternalProvider>();
  for (const provider of options.providers ?? []) {
    const name = asciiUpper(provider.name());
    if (!EXTERNAL.has(name)) {
      throw new RangeError(
        `${name} is not an external function; providers serve only ${[...EXTERNAL].join(", ")}.`,
      );
    }
    if (providers.has(name)) throw new RangeError(`Two providers are registered for ${name}.`);
    providers.set(name, provider);
  }
  return {
    limits: options.limits ?? Limits.defaults(),
    clock,
    random: options.random ?? null,
    providers,
    functions: options.functions ?? FunctionPolicy.all(),
  };
}
