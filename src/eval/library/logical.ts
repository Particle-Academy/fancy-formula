/**
 * IF, IFS, SWITCH, IFERROR, IFNA and CHOOSE are LAZY: only the branch taken is
 * evaluated, so an untaken branch's error or lookup never happens and never
 * reaches the trace. AND and OR are NOT lazy (HYPOTHESIS H-10).
 */
import type { AstNode } from "../../syntax/ast";
import { Matrix } from "../../value/matrix";
import { BLANK, ErrorValue, same, toBool, type Scalar, type Value } from "../../value/values";
import { scalarOf, scalarsOf } from "../args";
import type { Env, Evaluator } from "../evaluator";
import type { Eager, Lazy } from "./index";

const scalarAt = (e: Evaluator, node: AstNode, env: Env): Scalar => e.scalar(e.evaluate(node, env, false));

export const fnIf: Lazy = (e, args, env) => {
  const condition = toBool(scalarAt(e, args[0], env));
  if (condition instanceof ErrorValue) return condition;
  if (condition) return e.evaluate(args[1], env, false);
  // IF(FALSE, x) is FALSE.
  return args.length < 3 ? false : e.evaluate(args[2], env, false);
};

export const fnIfs: Lazy = (e, args, env) => {
  for (let k = 0; k + 1 < args.length; k += 2) {
    const condition = toBool(scalarAt(e, args[k], env));
    if (condition instanceof ErrorValue) return condition;
    if (condition) return e.evaluate(args[k + 1], env, false);
  }
  return ErrorValue.na("IFS found no true condition.");
};

export const fnSwitch: Lazy = (e, args, env) => {
  const subject = scalarAt(e, args[0], env);
  if (subject instanceof ErrorValue) return subject;
  for (let k = 1; k + 1 < args.length; k += 2) {
    const option = scalarAt(e, args[k], env);
    if (option instanceof ErrorValue) return option;
    if (same(subject, option)) return e.evaluate(args[k + 1], env, false);
  }
  return args.length % 2 === 0
    ? e.evaluate(args[args.length - 1], env, false)
    : ErrorValue.na("SWITCH matched no case and has no default.");
};

/** IFERROR(value, [fallback]) and IFNA(value, fallback). */
export const fnIfError =
  (catches: (error: ErrorValue) => boolean): Lazy =>
  (e, args, env): Value => {
    const value = e.evaluate(args[0], env, false);
    const probe = e.scalar(value);
    if (!(probe instanceof ErrorValue) || !catches(probe)) return value;
    // An omitted fallback is EMPTY, not "" (captured, E-0186).
    return args.length < 2 || args[1].type === "empty" ? BLANK : e.evaluate(args[1], env, false);
  };

/** CHOOSE(index, ...): the index is truncated; outside 1..n is #NUM! (captured, E-0250 / E-0252). */
export const fnChoose: Lazy = (e, args, env) => {
  const index = e.integer(e.evaluate(args[0], env, false));
  if (index instanceof ErrorValue) return index;
  return index < 1 || index >= args.length
    ? ErrorValue.num(`CHOOSE has no option ${index}.`)
    : e.evaluate(args[index], env, false);
};

/**
 * AND / OR over every argument; the first error wins. In a reference, numbers
 * and booleans count and text and empties are skipped; a literal text argument
 * must read as TRUE or FALSE (H-18). Nothing to read is #VALUE!.
 */
export const andOr =
  (name: "AND" | "OR"): Eager =>
  (_, args) => {
    let seen = false;
    let result = name === "AND";
    for (const arg of args) {
      const block = arg instanceof Matrix;
      for (const v of scalarsOf(arg)) {
        if (v instanceof ErrorValue) return v;
        if (block && (v === BLANK || typeof v === "string")) continue;
        const b = toBool(v);
        if (b instanceof ErrorValue) return b;
        seen = true;
        result = name === "AND" ? result && b : result || b;
      }
    }
    return seen ? result : ErrorValue.value(`${name} found no logical values.`);
  };

/** XOR has AND/OR's coercions but counts the parity of true values. */
export const xor: Eager = (e, args) => {
  let seen = false;
  let odd = false;
  for (const arg of args) {
    for (const value of scalarsOf(arg)) {
      e.budget.step();
      if (value instanceof ErrorValue) return value;
      if (arg instanceof Matrix && (value === BLANK || typeof value === "string")) continue;
      const b = toBool(value);
      if (b instanceof ErrorValue) return b;
      seen = true;
      odd = odd !== b;
    }
  }
  return seen ? odd : ErrorValue.value("XOR found no logical values.");
};

export const not: Eager = (_, [v]) => {
  const b = toBool(scalarOf(v));
  return b instanceof ErrorValue ? b : !b;
};

/** N: a number as itself, TRUE as 1, text and empty as 0, an error as itself. */
export const n: Eager = (_, [arg]) => {
  const v = scalarOf(arg);
  if (typeof v === "number" || v instanceof ErrorValue) return v;
  return v === true ? 1 : 0;
};
