/**
 * Date serials (SPEC.md section 7): days since 1899-12-30, with NO 1900
 * leap-year bug, by Howard Hinnant's integer civil-calendar algorithms. No
 * `Date` and no time zone database: the same integer arithmetic runs in every
 * leg.
 */
import { roundTo } from "./decimal";

/** days_from_civil(1899, 12, 30): the serial epoch. */
const EPOCH = -25569;

/** The Gregorian calendar repeats every 400 years, exactly this many days. */
const CYCLE = 146097;

export type Civil = [year: number, month: number, day: number];

/** Integer division toward zero, exact for every safe integer. */
export function idiv(a: number, b: number): number {
  return (a - (a % b)) / b || 0;
}

/** Remainder with the sign of the (positive) divisor. */
const mod = (a: number, b: number): number => ((a % b) + b) % b;

export function serial(y: number, m: number, d: number): number {
  return daysFromCivil(y, m, d) - EPOCH;
}

/** [year, month, day] of a serial within the safe integers. */
export function civil(days: number): Civil {
  return civilFromDays(days + EPOCH);
}

function daysFromCivil(year: number, m: number, d: number): number {
  const y = year - (m <= 2 ? 1 : 0);
  const era = idiv(y >= 0 ? y : y - 399, 400);
  const yoe = y - era * 400;
  const doy = idiv(153 * (m + (m > 2 ? -3 : 9)) + 2, 5) + d - 1;
  const doe = yoe * 365 + idiv(yoe, 4) - idiv(yoe, 100) + doy;
  return era * CYCLE + doe - 719468;
}

function civilFromDays(days: number): Civil {
  const z = days + 719468;
  const era = idiv(z >= 0 ? z : z - (CYCLE - 1), CYCLE);
  const doe = z - era * CYCLE;
  const yoe = idiv(doe - idiv(doe, 1460) + idiv(doe, 36524) - idiv(doe, 146096), 365);
  const doy = doe - (365 * yoe + idiv(yoe, 4) - idiv(yoe, 100));
  const mp = idiv(5 * doy + 2, 153);
  const d = doy - idiv(153 * mp + 2, 5) + 1;
  const m = mp + (mp < 10 ? 3 : -9);
  return [yoe + era * 400 + (m <= 2 ? 1 : 0), m, d];
}

const INT64_MAX = 2n ** 63n - 1n;
const INT64_MIN = -(2n ** 63n);

/**
 * The day a date function reads out of ANY finite double, as a day inside the
 * first 400-year cycle plus whole cycles.
 *
 * The reference converts to a 64-bit integer, which WRAPS past 2^63 (so
 * YEAR(1E+300) is 1899 there), and a JavaScript number loses integers past
 * 2^53. Both are handled here so no caller has to think about it. Null when the
 * calendar arithmetic itself leaves 64 bits.
 */
export function foldSerial(x: number): { day: number; cycles: bigint } | null {
  const day = Math.floor(x);
  if (Math.abs(day) < 2 ** 45) return { day, cycles: 0n };
  const wrapped = BigInt.asIntN(64, BigInt(day));
  if (wrapped + BigInt(EPOCH) < INT64_MIN || wrapped + BigInt(EPOCH) + 719468n > INT64_MAX) return null;
  const size = BigInt(CYCLE);
  const rest = ((wrapped % size) + size) % size;
  return { day: Number(rest), cycles: (wrapped - rest) / size };
}

/** DATE(y, m, d) with month and day overflow rolling forward or back, as a serial. */
export function fromParts(y: number, m: number, d: number): number {
  return Number(exactParts(y, m, d));
}

function exactParts(y: number, m: number, d: number): bigint {
  const month = mod(m - 1, 12);
  const year = y + (m - 1 - month) / 12;
  // Whole cycles apart, so a year in the trillions still multiplies out exactly.
  const cycles = Math.floor(year / 400);
  const first = serial(year - cycles * 400, month + 1, 1);
  return BigInt(first) + BigInt(d - 1) + BigInt(cycles) * BigInt(CYCLE);
}

/**
 * EDATE and EOMONTH: a serial's date `months` later, its day clamped to the
 * month's end (or, with `endOfMonth`, that end). Null out of 64-bit range.
 */
export function addMonths(x: number, months: number, endOfMonth: boolean): number | null {
  const at = foldSerial(x);
  if (at === null) return null;
  const [y, m, d] = civil(at.day);
  const index = y * 12 + (m - 1) + months;
  const month = mod(index, 12);
  const year = (index - month) / 12;
  const last = daysInMonth(year, month + 1);
  const total =
    exactParts(year, month + 1, endOfMonth ? last : Math.min(d, last)) + at.cycles * BigInt(CYCLE);
  return total > INT64_MAX || total < INT64_MIN ? null : Number(total);
}

/** [year, month, day] of any finite double's day; null when out of range. */
export function dateParts(x: number): Civil | null {
  const at = foldSerial(x);
  if (at === null) return null;
  const [y, m, d] = civil(at.day);
  return [y + Number(at.cycles) * 400, m, d];
}

export function daysInMonth(y: number, m: number): number {
  if (m === 2) return (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0 ? 29 : 28;
  return m === 4 || m === 6 || m === 9 || m === 11 ? 30 : 31;
}

// The optional final newline is the reference's: PHP's `$` matches before one.
const DATE = /^([0-9]{4})-([0-9]{2})-([0-9]{2})\n?$/;
const DATETIME = /^([0-9]{4})-([0-9]{2})-([0-9]{2})T([0-9]{2}):([0-9]{2}):([0-9]{2})Z?\n?$/;

/** A real calendar `YYYY-MM-DD` (or, with `time`, `YYYY-MM-DDTHH:MM:SS`) as a serial, else null. */
export function parseIso(text: string, time: boolean): number | null {
  const m = (time ? DATETIME : DATE).exec(text);
  if (m === null) return null;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  if (mo < 1 || mo > 12 || d < 1 || d > daysInMonth(y, mo)) return null;
  const day = serial(y, mo, d);
  if (!time) return day;
  const [h, mi, s] = [Number(m[4]), Number(m[5]), Number(m[6])];
  if (h > 23 || mi > 59 || s > 59) return null;
  return day + (h * 3600 + mi * 60 + s) / 86400;
}

/** A year printed to four digits, the sign inside the width. */
function year4(day: number, cycles: bigint): string {
  const [y] = civil(day);
  const text = (BigInt(y) + cycles * 400n).toString();
  return text.startsWith("-") ? `-${text.slice(1).padStart(3, "0")}` : text.padStart(4, "0");
}

const two = (n: number): string => String(n).padStart(2, "0");

/** `YYYY-MM-DD` of a serial's day; null when the day is past the calendar's range. */
export function iso(x: number): string | null {
  const at = foldSerial(x);
  if (at === null) return null;
  const [, m, d] = civil(at.day);
  return `${year4(at.day, at.cycles)}-${two(m)}-${two(d)}`;
}

/** `YYYY-MM-DDTHH:MM:SS` of a serial, to the nearest second; null when out of range. */
export function isoDateTime(x: number): string | null {
  const total = roundTo(x * 86400, 0);
  if (!Number.isFinite(total)) return null;
  const seconds = BigInt.asIntN(64, BigInt(total));
  const rest = Number(((seconds % 86400n) + 86400n) % 86400n);
  const date = iso(Number((seconds - BigInt(rest)) / 86400n));
  if (date === null) return null;
  return `${date}T${two(idiv(rest, 3600))}:${two(idiv(rest % 3600, 60))}:${two(rest % 60)}`;
}
