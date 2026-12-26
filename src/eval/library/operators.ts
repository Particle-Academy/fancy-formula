import { ErrorValue, compareNumbers, toBool, toText } from "../../value/values";
import { scalarOf } from "../args";
import type { Eager } from "./index";

/** Named operators use the same arithmetic and comparisons as expression operators. */
export const binary = (op: string): Eager => (e, [a, b]) => e.binary(op, scalarOf(a), scalarOf(b));

export const between: Eager = (e, args) => {
  const x = e.number(args[0]);
  if (x instanceof ErrorValue) return x;
  const low = e.number(args[1]);
  if (low instanceof ErrorValue) return low;
  const high = e.number(args[2]);
  if (high instanceof ErrorValue) return high;
  const includeLow = args[3] == null ? true : toBool(scalarOf(args[3]));
  const includeHigh = args[4] == null ? true : toBool(scalarOf(args[4]));
  if (includeLow instanceof ErrorValue) return includeLow;
  if (includeHigh instanceof ErrorValue) return includeHigh;
  const left = compareNumbers(x, low);
  const right = compareNumbers(x, high);
  return (includeLow ? left >= 0 : left > 0) && (includeHigh ? right <= 0 : right < 0);
};

/** HYPERLINK is label text, with no provider, network call or active link. */
export const hyperlink: Eager = (e, args) => {
  const url = scalarOf(args[0]);
  if (url instanceof ErrorValue) return url;
  const label = toText(scalarOf(args[1] ?? args[0]));
  if (!(label instanceof ErrorValue)) e.budget.text(label.length);
  return label;
};
