/**
 * The CLOSED function registry (SPEC.md section 11.1), keyed by upper-case
 * name. A user string is looked up here and never selects a host method.
 *
 * The registry covers the shared pricing and scalar conformance suites.
 * LATER names functions outside this implementation; `check()` refuses them
 * with FORMULA_UNKNOWN_FUNCTION rather than guessing.
 */
export type FunctionCategory = "math" | "statistical" | "logical" | "lookup" | "info" | "text" | "date";

export interface FunctionSpec {
  category: FunctionCategory;
  min: number;
  /** null = variadic */
  max: number | null;
  /** Arguments that come in pairs make the count odd or even. */
  parity: "odd" | "even" | null;
}

export interface FunctionInfo {
  name: string;
  category: FunctionCategory;
  phase: string;
  minArgs: number;
  maxArgs: number | null;
  volatile: boolean;
  external: boolean;
  returnsArray: boolean;
}

type Row = [name: string, min: number, max: number | null, parity?: "odd" | "even"];

const TABLE: Record<FunctionCategory, Row[]> = {
  math: [
    ["ADD", 2, 2], ["MINUS", 2, 2], ["MULTIPLY", 2, 2], ["DIVIDE", 2, 2], ["POW", 2, 2],
    ["UMINUS", 1, 1], ["UPLUS", 1, 1], ["UNARY_PERCENT", 1, 1],
    ["SUM", 1, null],
    ["SUMIF", 2, 3],
    ["SUMIFS", 3, null, "odd"],
    ["SUMPRODUCT", 1, null],
    ["PRODUCT", 1, null],
    ["ROUND", 1, 2],
    ["ROUNDUP", 1, 2],
    ["ROUNDDOWN", 1, 2],
    ["MROUND", 2, 2],
    ["CEILING", 1, 2],
    ["FLOOR", 1, 2],
    ["CEILING.MATH", 1, 3],
    ["FLOOR.MATH", 1, 3],
    ["SIGN", 1, 1],
    ["QUOTIENT", 2, 2],
    ["INT", 1, 1],
    ["TRUNC", 1, 2],
    ["ABS", 1, 1],
    ["MOD", 2, 2],
    ["POWER", 2, 2],
    ["SQRT", 1, 1],
  ],
  statistical: [
    ["MIN", 1, null],
    ["MAX", 1, null],
    ["AVERAGE", 1, null],
    ["COUNT", 1, null],
    ["COUNTA", 1, null],
    ["COUNTIF", 2, 2],
    ["COUNTIFS", 2, null, "even"],
    ["AVERAGEIF", 2, 3],
    ["MINIFS", 3, null, "odd"],
    ["MAXIFS", 3, null, "odd"],
    ["AVERAGEIFS", 3, null, "odd"],
    ["COUNTBLANK", 1, 1],
    ["MEDIAN", 1, null],
    ["LARGE", 2, 2],
    ["SMALL", 2, 2],
  ],
  logical: [
    ["EQ", 2, 2], ["NE", 2, 2], ["GT", 2, 2], ["GTE", 2, 2], ["LT", 2, 2], ["LTE", 2, 2],
    ["ISBETWEEN", 3, 5],
    ["IF", 2, 3],
    ["IFS", 2, null, "even"],
    ["SWITCH", 3, null],
    ["IFERROR", 1, 2],
    ["IFNA", 2, 2],
    ["AND", 1, null],
    ["OR", 1, null],
    ["XOR", 1, null],
    ["NOT", 1, 1],
    ["TRUE", 0, 0],
    ["FALSE", 0, 0],
    // A syntax node, listed for the inventory.
    ["LET", 3, null, "odd"],
  ],
  lookup: [
    ["VLOOKUP", 3, 4],
    ["HLOOKUP", 3, 4],
    ["XLOOKUP", 3, 6],
    ["INDEX", 2, 3],
    ["MATCH", 2, 3],
    ["LOOKUP", 2, 3],
    ["CHOOSE", 2, null],
    ["ROWS", 1, 1],
    ["COLUMNS", 1, 1],
  ],
  info: [
    ["N", 1, 1],
    ["ISBLANK", 1, 1],
    ["ISERROR", 1, 1],
    ["ISERR", 1, 1],
    ["ISLOGICAL", 1, 1],
    ["TYPE", 1, 1],
    ["ERROR.TYPE", 1, 1],
    ["ISNA", 1, 1],
    ["ISNUMBER", 1, 1],
    ["ISTEXT", 1, 1],
    ["NA", 0, 0],
  ],
  text: [
    ["HYPERLINK", 1, 2],
    ["CONCATENATE", 1, null],
    ["CONCAT", 2, 2],
    ["LEN", 1, 1],
    ["TEXTJOIN", 3, null],
    ["LEFT", 1, 2],
    ["RIGHT", 1, 2],
    ["MID", 3, 3],
    ["UPPER", 1, 1],
    ["LOWER", 1, 1],
    ["PROPER", 1, 1],
    ["TRIM", 1, 1],
    ["SUBSTITUTE", 3, 4],
    ["REPT", 2, 2],
    ["FIND", 2, 3],
    ["SEARCH", 2, 3],
    ["EXACT", 2, 2],
    ["VALUE", 1, 1],
    ["CHAR", 1, 1],
    ["FIXED", 1, 3],
    ["DOLLAR", 1, 2],
    ["TEXT", 2, 2],
  ],
  date: [
    ["DAYS", 2, 2], ["DATEDIF", 3, 3], ["DATEVALUE", 1, 1], ["WEEKDAY", 1, 2],
    ["NETWORKDAYS", 2, 3], ["WORKDAY", 2, 3],
    ["DATE", 3, 3],
    ["YEAR", 1, 1],
    ["MONTH", 1, 1],
    ["DAY", 1, 1],
    ["EDATE", 2, 2],
    ["EOMONTH", 2, 2],
    ["TODAY", 0, 0],
    ["NOW", 0, 0],
  ],
};

export const REGISTRY: ReadonlyMap<string, FunctionSpec> = new Map(
  (Object.keys(TABLE) as FunctionCategory[]).flatMap((category) =>
    TABLE[category].map(([name, min, max, parity = null]): [string, FunctionSpec] => [
      name,
      { category, min, max, parity },
    ]),
  ),
);

const set = (names: string): ReadonlySet<string> => new Set(names.split(" "));

/** Functions that evaluate only the arguments they need. */
export const LAZY = set("IF IFS SWITCH IFERROR IFNA CHOOSE");

/** Functions whose calls trace as lookup or criteria steps at level `lookups`. */
export const TRACED = set(
  "VLOOKUP HLOOKUP XLOOKUP INDEX MATCH LOOKUP SUMIF SUMIFS COUNTIF COUNTIFS AVERAGEIF MINIFS MAXIFS AVERAGEIFS",
);

/** Need a host clock (FORMULA_NEEDS_CLOCK without one). */
export const CLOCK = set("NOW TODAY");

/** Need a host seed (FORMULA_NEEDS_SEED without one). */
export const SEED = set("RAND RANDBETWEEN RANDARRAY");

export const VOLATILE = set("NOW RAND RANDARRAY RANDBETWEEN TODAY");

/** Refused unless a host registers a provider under that name. */
export const EXTERNAL = set(
  "DETECTLANGUAGE GOOGLEFINANCE GOOGLETRANSLATE IMAGE IMPORTDATA IMPORTFEED IMPORTHTML IMPORTRANGE IMPORTXML",
);

/** FORMULA_DYNAMIC_REFERENCE by default. */
export const DYNAMIC = set("INDIRECT OFFSET");

/** The rest of P1: known names that arrive in a later slice. */
export const LATER = set(
  "RAND RANDBETWEEN LAMBDA",
);

/** The inventory (SPEC.md section 1, `Engine.functions()`), sorted by name. */
export function inventory(): FunctionInfo[] {
  return [...REGISTRY]
    .map(([name, { category, min, max }]) => ({
      name,
      category,
      phase: "P1",
      minArgs: min,
      maxArgs: max,
      volatile: VOLATILE.has(name),
      external: false,
      returnsArray: false,
    }))
    .sort((a, b) => (a.name < b.name ? -1 : 1));
}
