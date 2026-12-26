/** The registry's implementations. `functions.ts` says which names exist; this says what they do. */
import type { AstNode } from "../../syntax/ast";
import { ErrorValue, BLANK, toNumber, type Scalar, type Value } from "../../value/values";
import { asMatrix, scalarOf, type Arg } from "../args";
import type { Env, Evaluator } from "../evaluator";
import * as logical from "./logical";
import * as information from "./information";
import * as lookup from "./lookup";
import * as math from "./math";
import * as operators from "./operators";
import * as text from "./text-date";
import * as moreText from "./text-more";

/** Arguments arrive evaluated; `nodes` are their syntax, for a trace's labels. */
export type Eager = (e: Evaluator, args: Arg[], nodes: AstNode[]) => Value;
export type Lazy = (e: Evaluator, args: AstNode[], env: Env) => Value;

export const LAZY_CALLS: Record<string, Lazy> = {
  IF: logical.fnIf,
  IFS: logical.fnIfs,
  SWITCH: logical.fnSwitch,
  IFERROR: logical.fnIfError(() => true),
  IFNA: logical.fnIfError((error) => error.code === "#N/A"),
  CHOOSE: logical.fnChoose,
};

const probe =
  (test: (v: Scalar | null) => boolean): Eager =>
  (_, [v]) =>
    test(v === null || v === undefined ? null : scalarOf(v));

export const EAGER: Record<string, Eager> = {
  ADD: operators.binary("+"),
  MINUS: operators.binary("-"),
  MULTIPLY: operators.binary("*"),
  DIVIDE: operators.binary("/"),
  POW: operators.binary("^"),
  UMINUS: math.unary((x) => x === 0 ? 0 : -x),
  UPLUS: (_, [arg]) => scalarOf(arg),
  UNARY_PERCENT: math.unary((x) => x / 100),
  EQ: operators.binary("="),
  NE: operators.binary("<>"),
  GT: operators.binary(">"),
  GTE: operators.binary(">="),
  LT: operators.binary("<"),
  LTE: operators.binary("<="),
  ISBETWEEN: operators.between,
  HYPERLINK: operators.hyperlink,
  SUM: math.aggregate("sum"),
  PRODUCT: math.aggregate("product"),
  MIN: math.aggregate("min"),
  MAX: math.aggregate("max"),
  AVERAGE: math.aggregate("average"),
  COUNT: math.count,
  COUNTA: math.countA,
  SUMPRODUCT: math.sumProduct,
  SUMIF: math.sumIf("sum"),
  AVERAGEIF: math.sumIf("average"),
  COUNTIF: math.countIfs,
  COUNTIFS: math.countIfs,
  SUMIFS: math.sumIfs,
  MINIFS: math.reductionIfs("min"),
  MAXIFS: math.reductionIfs("max"),
  AVERAGEIFS: math.reductionIfs("average"),
  COUNTBLANK: math.countBlank,
  MEDIAN: math.orderStatistic("median"),
  LARGE: math.orderStatistic("large"),
  SMALL: math.orderStatistic("small"),
  ROUND: math.rounding("half"),
  ROUNDUP: math.rounding("up"),
  ROUNDDOWN: math.rounding("down"),
  TRUNC: math.rounding("down"),
  MROUND: math.mround,
  CEILING: math.ceilingFloor("CEILING"),
  FLOOR: math.ceilingFloor("FLOOR"),
  "CEILING.MATH": math.mathCeilingFloor(true),
  "FLOOR.MATH": math.mathCeilingFloor(false),
  SIGN: math.unary(Math.sign),
  QUOTIENT: math.quotient,
  INT: math.int,
  ABS: math.unary(Math.abs),
  SQRT: math.unary((x) => (x < 0 ? ErrorValue.num("SQRT of a negative number.") : Math.sqrt(x))),
  MOD: math.binary(math.mod),
  POWER: math.binary(math.power),
  AND: logical.andOr("AND"),
  OR: logical.andOr("OR"),
  XOR: logical.xor,
  NOT: logical.not,
  TRUE: () => true,
  FALSE: () => false,
  VLOOKUP: lookup.vlookup(true),
  HLOOKUP: lookup.vlookup(false),
  XLOOKUP: lookup.xlookup,
  INDEX: lookup.index,
  MATCH: lookup.match,
  LOOKUP: lookup.lookup,
  ROWS: (_, [v]) => asMatrix(v).height,
  COLUMNS: (_, [v]) => asMatrix(v).width,
  N: logical.n,
  ISBLANK: (_, [v]) => scalarOf(v) === BLANK,
  ISERROR: probe((v) => v instanceof ErrorValue),
  ISERR: probe((v) => v instanceof ErrorValue && v.code !== "#N/A"),
  ISLOGICAL: probe((v) => typeof v === "boolean"),
  TYPE: information.typeOf,
  "ERROR.TYPE": information.errorType,
  ISNA: probe((v) => v instanceof ErrorValue && v.code === "#N/A"),
  ISNUMBER: probe((v) => typeof v === "number"),
  ISTEXT: probe((v) => typeof v === "string"),
  NA: () => ErrorValue.na("NA() was called."),
  CONCATENATE: text.concatenate,
  CONCAT: (e, [a, b], nodes) => text.concatenate(e, [scalarOf(a), scalarOf(b)], nodes),
  LEN: text.len,
  TEXTJOIN: moreText.join,
  REPT: moreText.repeat,
  LEFT: moreText.slice("LEFT"),
  RIGHT: moreText.slice("RIGHT"),
  MID: moreText.slice("MID"),
  UPPER: moreText.letterCase("UPPER"),
  LOWER: moreText.letterCase("LOWER"),
  PROPER: moreText.letterCase("PROPER"),
  TRIM: moreText.letterCase("TRIM"),
  SUBSTITUTE: moreText.substitute,
  FIND: moreText.find(false),
  SEARCH: moreText.find(true),
  EXACT: moreText.exact,
  VALUE: (_, args) => toNumber(scalarOf(args[0])),
  CHAR: moreText.character,
  FIXED: moreText.fixed(false),
  DOLLAR: moreText.fixed(true),
  TEXT: text.text,
  DATE: text.date,
  YEAR: text.datePart(0),
  MONTH: text.datePart(1),
  DAY: text.datePart(2),
  EDATE: text.shiftMonths(false),
  EOMONTH: text.shiftMonths(true),
  TODAY: text.clock(Math.floor),
  NOW: text.clock((serial) => serial),
};
