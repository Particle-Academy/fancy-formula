/**
 * VLOOKUP, HLOOKUP, XLOOKUP, INDEX, MATCH and LOOKUP, each leaving a lookup
 * step for the trace (SPEC.md section 10): the key, the range, the match, the
 * approximate-match `bracket`, what was returned, whether the keys are sorted,
 * and how many probes the search made.
 *
 * Approximate match is a BINARY SEARCH, on sorted and unsorted data alike
 * (HYPOTHESIS H-09), so the answer follows Sheets' search even where a linear
 * scan would land elsewhere; unsorted keys add FORMULA_LOOKUP_UNSORTED. Exact
 * match is a linear scan with the engine's own equality.
 *
 * Rows and columns in a trace are 1-based within the range and COUNT a header
 * row, as INDEX numbers them.
 */
import { idiv } from "../../dates";
import type { TraceLookup, TraceStep } from "../../types";
import { Matrix } from "../../value/matrix";
import {
  BLANK,
  compare,
  compareOrder,
  ErrorValue,
  identity,
  kindRank,
  scalarCell,
  toBool,
  toCell,
  toJson,
  toText,
  type Scalar,
  type Value,
} from "../../value/values";
import { asMatrix, scalarOf } from "../args";
import { wildcard } from "../criteria";
import type { Evaluator } from "../evaluator";
import type { Eager } from "./index";

/** A 0-based position, -1 for none, and how many values the search looked at. */
type Found = [position: number, probes: number];

/** The last position whose value is <= key (or, descending, >= key). */
function binarySearch(vector: Scalar[], key: Scalar, descending: boolean): Found {
  let lo = 0;
  let hi = vector.length - 1;
  let probes = 0;
  while (lo <= hi) {
    // The UPPER middle: over the unsorted keys 30,10,50,20,40 Sheets finds 10
    // for a key of 25 (captured, L-0001 / L-0005), which only this split
    // reaches. Order is the raw double (L-0015), not 15 digits.
    const mid = idiv(lo + hi + 1, 2);
    probes++;
    const v = vector[mid];
    const c = v instanceof ErrorValue ? 1 : compareOrder(v, key);
    if (descending ? c >= 0 : c <= 0) lo = mid + 1;
    else hi = mid - 1;
  }
  return [hi, probes];
}

/** The positions of a vector in search order. */
function* positions(length: number, reverse: boolean): Generator<number> {
  for (let k = 0; k < length; k++) yield reverse ? length - 1 - k : k;
}

/** The first (or, reversed, last) position equal to key; wildcards apply to a text key when asked. */
function linearSearch(
  e: Evaluator,
  vector: Scalar[],
  key: Scalar,
  wildcards: boolean,
  reverse = false,
): Found {
  const pattern = wildcards && typeof key === "string" ? wildcard(key, e.budget.checkTime) : null;
  const wanted = identity(key);
  let probes = 0;
  for (const i of positions(vector.length, reverse)) {
    probes++;
    const v = vector[i];
    if (pattern === null ? wanted !== null && identity(v) === wanted : typeof v === "string" && pattern(v)) {
      return [i, probes];
    }
  }
  return [-1, probes];
}

/**
 * Are the values of the key's kind in order? A header row and cells of other
 * kinds are not part of the question.
 */
function inOrder(vector: Scalar[], key: Scalar, header: boolean, descending: boolean): boolean {
  const kind = kindRank(key);
  let previous: Scalar | null = null;
  for (const [i, v] of vector.entries()) {
    if ((header && i === 0) || v === BLANK || v instanceof ErrorValue || kindRank(v) !== kind) continue;
    if (previous !== null) {
      const c = compare(previous, v);
      if (descending ? c < 0 : c > 0) return false;
    }
    previous = v;
  }
  return true;
}

function bracket(vector: Scalar[], at: number): TraceLookup["bracket"] {
  const position = (i: number) => ({ row: i + 1, key: toJson(vector[i]) });
  return { from: position(at), to: at + 1 < vector.length ? position(at + 1) : null };
}

/** A scalar result: a 1x1 block becomes its cell. */
const cellOf = (v: Value): Value => (v instanceof Matrix && v.size === 1 ? v.first() : v);

const noMatch = (key: Scalar): ErrorValue =>
  ErrorValue.na(`No match for ${typeof key === "string" ? `"${key}"` : (toText(key) as string)}.`);

/** Everything a lookup step holds about one search. */
interface Search {
  mode: NonNullable<TraceStep["mode"]>;
  key: Scalar;
  range: string;
  sorted: boolean;
  probes: number;
  /** Set for an approximate match: the vector searched and where it landed. */
  bracket?: TraceLookup["bracket"];
}

/** A hit at a 0-based row and column, and what the function returned from it. */
interface Hit {
  row: number;
  column: number;
  cell: string | null;
  rowValues: Scalar[];
  header?: Scalar[] | null;
  value: Value;
}

function record(e: Evaluator, s: Search, hit: Hit | null): void {
  const { mode, sorted, probes } = s;
  const lookup = { key: scalarCell(s.key), range: s.range };
  if (hit === null) {
    e.detail({ mode, lookup: { ...lookup, match: null, sorted, probes } });
    return;
  }
  const at = { row: hit.row + 1, column: hit.column + 1 };
  const match = {
    ...at,
    cell: hit.cell,
    rowValues: hit.rowValues.map(toJson),
    header: hit.header?.map(toJson) ?? null,
  };
  const bracket = s.bracket && { bracket: s.bracket };
  const returned = { ...at, value: toCell(hit.value) };
  // Member order is the reference's: INDEX, which searches nothing, writes its
  // `returned` last.
  e.detail({
    mode,
    lookup:
      probes === 0
        ? { ...lookup, match, sorted, probes, returned }
        : { ...lookup, match, ...bracket, returned, sorted, probes },
  });
}

/** VLOOKUP / HLOOKUP(key, range, index, [is_sorted = TRUE]). */
export const vlookup =
  (vertical: boolean): Eager =>
  (e, args, nodes) => {
    const key = scalarOf(args[0]);
    if (key instanceof ErrorValue) return key;
    const table = asMatrix(args[1]);
    const index = e.integer(args[2]);
    if (index instanceof ErrorValue) return index;
    const approximate = args[3] === null || args[3] === undefined ? true : toBool(e.scalar(args[3]));
    if (approximate instanceof ErrorValue) return approximate;
    const width = vertical ? table.width : table.height;
    if (index < 1) return ErrorValue.value("The index must be at least 1.");
    if (index > width) {
      const unit = vertical ? "columns" : "rows";
      return ErrorValue.ref(`The index ${index} is past the range's ${width} ${unit}.`);
    }

    const keys = vertical ? table.column(0) : table.row(0);
    e.budget.step(keys.length);
    const [at, probes] = approximate ? binarySearch(keys, key, false) : linearSearch(e, keys, key, true);
    const sorted = inOrder(keys, key, table.header, false);
    if (approximate && !sorted) e.markUnsorted();
    const search: Search = {
      mode: approximate ? "approximate" : isWildcard(key) ? "wildcard" : "exact",
      key,
      range: e.label(nodes[1]),
      sorted,
      probes,
    };
    if (at < 0) {
      record(e, search, null);
      return noMatch(key);
    }
    const [row, column] = vertical ? [at, index - 1] : [index - 1, at];
    const value = table.at(row, column);
    if (approximate) search.bracket = bracket(keys, at);
    record(e, search, {
      row,
      column,
      cell: table.address(row, column),
      rowValues: vertical ? table.row(at) : table.column(at),
      header: table.header ? table.row(0) : null,
      value,
    });
    return value;
  };

const isWildcard = (key: Scalar): boolean => typeof key === "string" && wildcard(key) !== null;

/**
 * XLOOKUP(key, lookup, return, [if_not_found], [match_mode = 0], [search_mode = 1]).
 * match_mode 0 exact, -1 exact or next smaller, 1 exact or next larger, 2
 * wildcard; all LINEAR scans (L-0006 is the control for H-09).
 */
export const xlookup: Eager = (e, args, nodes) => {
  const key = scalarOf(args[0]);
  if (key instanceof ErrorValue) return key;
  const range = asMatrix(args[1]);
  const returns = asMatrix(args[2]);
  const matchMode = e.integer(args[4], 0);
  const searchMode = e.integer(args[5], 1);
  if (matchMode instanceof ErrorValue) return matchMode;
  if (searchMode instanceof ErrorValue) return searchMode;
  if (![-1, 0, 1, 2].includes(matchMode)) return ErrorValue.value(`XLOOKUP has no match mode ${matchMode}.`);
  if (![1, -1].includes(searchMode)) {
    return ErrorValue.value(`XLOOKUP search mode ${searchMode} arrives in a later slice.`);
  }
  const vector = range.vector();
  if (vector === null) return ErrorValue.value("XLOOKUP needs a single row or column to search.");
  const vertical = range.height !== 1 || range.width === 1;
  if ((vertical ? returns.height : returns.width) !== vector.length) {
    return ErrorValue.value("XLOOKUP needs the lookup and return ranges the same length.");
  }
  e.budget.step(vector.length);

  const reverse = searchMode === -1;
  const near = matchMode === -1 || matchMode === 1;
  let [at, probes] = linearSearch(e, vector, key, matchMode === 2, reverse);
  if (at < 0 && near) [at, probes] = nearest(vector, key, matchMode, reverse);
  const search: Search = {
    mode: reverse ? "reverse" : near ? "approximate" : matchMode === 2 ? "wildcard" : "exact",
    key,
    range: e.label(nodes[1]),
    sorted: inOrder(vector, key, false, false),
    probes,
  };
  if (at < 0) {
    record(e, search, null);
    return args[3] ?? noMatch(key);
  }
  const value = cellOf(
    vertical ? returns.slice(at, 0, 1, returns.width) : returns.slice(0, at, returns.height, 1),
  );
  const [row, column] = vertical ? [at, 0] : [0, at];
  if (near) search.bracket = bracket(vector, at);
  record(e, search, { row, column, cell: range.address(row, column), rowValues: [vector[at]], value });
  return value;
};

/**
 * The next smaller (-1) or next larger (1) value of the key's kind, by linear
 * scan; the first such in search order wins a tie.
 */
function nearest(vector: Scalar[], key: Scalar, mode: number, reverse: boolean): Found {
  let best = -1;
  let probes = 0;
  for (const i of positions(vector.length, reverse)) {
    const v = vector[i];
    if (v === BLANK || v instanceof ErrorValue || kindRank(v) !== kindRank(key)) continue;
    probes++;
    const c = compare(v, key);
    if (mode === -1 ? c >= 0 : c <= 0) continue;
    if (best < 0) {
      best = i;
      continue;
    }
    const better = compare(v, vector[best]);
    if (mode === -1 ? better > 0 : better < 0) best = i;
  }
  return [best, probes];
}

/**
 * INDEX(range, [row], [column]). A row or column of 0, or an EMPTY argument,
 * means the whole column or row (H-27). Past the range is #NUM! (captured,
 * E-0235 and A-0029).
 */
export const index: Eager = (e, args, nodes) => {
  const m = asMatrix(args[0]);
  let rowArg = args[1] ?? null;
  let columnArg = args[2] ?? null;
  // INDEX(row_vector, n) counts along the row.
  if (m.height === 1 && m.width > 1 && args.length === 2) [rowArg, columnArg] = [null, rowArg];
  let row = e.integer(rowArg);
  let column = e.integer(columnArg);
  if (row instanceof ErrorValue) return row;
  if (column instanceof ErrorValue) return column;
  const search: Search = {
    mode: "exact",
    key: scalarOf(rowArg ?? columnArg),
    range: e.label(nodes[0]),
    sorted: true,
    probes: 0,
  };
  if (row < 0 || column < 0) {
    record(e, search, null);
    return ErrorValue.value("INDEX positions cannot be negative.");
  }
  if (column === 0 && m.width === 1) column = 1;
  if (row === 0 && m.height === 1) row = 1;
  if (row > m.height || column > m.width) {
    record(e, search, null);
    return ErrorValue.num(
      `INDEX position ${row},${column} is outside the ${m.height}x${m.width} range.`,
    );
  }

  const [r, c] = [Math.max(row, 1) - 1, Math.max(column, 1) - 1];
  const result =
    row === 0 && column === 0
      ? m
      : m.slice(r, c, row === 0 ? m.height : 1, column === 0 ? m.width : 1);
  record(e, search, {
    row: r,
    column: c,
    cell: m.address(r, c),
    rowValues: m.row(r),
    header: m.header ? m.row(0) : null,
    value: cellOf(result),
  });
  // A single cell stays a REFERENCE (SUM(INDEX(...)) skips its text, H-12).
  return result;
};

/** MATCH(key, range, [type = 1]): 1 ascending binary, 0 exact, -1 descending binary. */
export const match: Eager = (e, args, nodes) => {
  const key = scalarOf(args[0]);
  if (key instanceof ErrorValue) return key;
  const m = asMatrix(args[1]);
  const type = e.integer(args[2], 1);
  if (type instanceof ErrorValue) return type;
  const vector = m.vector();
  if (vector === null) return ErrorValue.na("MATCH needs a single row or column.");
  e.budget.step(vector.length);
  const binary = type !== 0;
  const [at, probes] = binary
    ? binarySearch(vector, key, type < 0)
    : linearSearch(e, vector, key, true);
  const sorted = inOrder(vector, key, m.header, type < 0);
  if (binary && !sorted) e.markUnsorted();
  const search: Search = {
    mode: binary ? "approximate" : isWildcard(key) ? "wildcard" : "exact",
    key,
    range: e.label(nodes[1]),
    sorted,
    probes,
  };
  if (at < 0) {
    record(e, search, null);
    return noMatch(key);
  }
  const [row, column] = m.width === 1 ? [at, 0] : [0, at];
  if (binary) search.bracket = bracket(vector, at);
  record(e, search, { row, column, cell: m.address(row, column), rowValues: [vector[at]], value: at + 1 });
  return at + 1;
};

/** LOOKUP(key, search, [result]): approximate, binary (H-09). */
export const lookup: Eager = (e, args, nodes) => {
  const key = scalarOf(args[0]);
  if (key instanceof ErrorValue) return key;
  const range = asMatrix(args[1]);
  let vector: Scalar[] | null;
  let results: Scalar[] | null;
  if (args[2] !== undefined && args[2] !== null) {
    vector = range.vector();
    results = asMatrix(args[2]).vector();
    if (vector === null || results === null) return ErrorValue.na("LOOKUP needs single rows or columns.");
  } else if (range.height >= range.width) {
    vector = range.column(0);
    results = range.column(range.width - 1);
  } else {
    vector = range.row(0);
    results = range.row(range.height - 1);
  }
  e.budget.step(vector.length);
  const [at, probes] = binarySearch(vector, key, false);
  const sorted = inOrder(vector, key, range.header, false);
  if (!sorted) e.markUnsorted();
  const search: Search = { mode: "approximate", key, range: e.label(nodes[1]), sorted, probes };
  if (at < 0 || at >= results.length) {
    record(e, search, null);
    return noMatch(key);
  }
  search.bracket = bracket(vector, at);
  record(e, search, { row: at, column: 0, cell: null, rowValues: [vector[at]], value: results[at] });
  return results[at];
};
