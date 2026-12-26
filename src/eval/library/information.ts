/** Information functions inspect the kind of a value instead of coercing it. */
import { Matrix } from "../../value/matrix";
import { ErrorValue } from "../../value/values";
import { scalarOf } from "../args";
import type { Eager } from "./index";

const ERROR_TYPES = new Map<string, number>([
  ["#NULL!", 1], ["#DIV/0!", 2], ["#VALUE!", 3], ["#REF!", 4],
  ["#NAME?", 5], ["#NUM!", 6], ["#N/A", 7], ["#ERROR!", 8],
]);

export const typeOf: Eager = (_, [arg], nodes) => {
  let node = nodes[0];
  while (node.type === "paren") node = node.expr;
  if (arg instanceof Matrix && (arg.height > 1 || arg.width > 1 || node.type === "array")) return 64;
  const value = scalarOf(arg);
  if (value instanceof ErrorValue) return 16;
  if (typeof value === "string") return 2;
  if (typeof value === "boolean") return 4;
  return 1;
};

export const errorType: Eager = (_, [arg]) => {
  const value = scalarOf(arg);
  if (value instanceof ErrorValue) {
    const code = ERROR_TYPES.get(value.code);
    if (code !== undefined) return code;
  }
  return ErrorValue.na("ERROR.TYPE requires an error value.");
};
