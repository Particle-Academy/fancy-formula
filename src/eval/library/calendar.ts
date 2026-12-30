/** Locale-independent calendar functions and budgeted working-day traversal. */
import { civil, daysInMonth, fromParts, serial } from "../../dates";
import { trimBoth } from "../../trim";
import { BLANK, ErrorValue, toNumber, toText } from "../../value/values";
import { asMatrix, scalarOf, type Arg } from "../args";
import type { Evaluator } from "../evaluator";
import type { Eager } from "./index";

const MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];

function parseDateText(raw: string): number | ErrorValue {
  const text = trimBoth(raw, " \t");
  let year: number, month: number, day: number;
  let m: RegExpExecArray | null;
  if ((m = /^([0-9]{4})-([0-9]{1,2})-([0-9]{1,2})$/.exec(text)) && m[0] === text) {
    [year, month, day] = [Number(m[1]), Number(m[2]), Number(m[3])];
  } else if ((m = /^([0-9]{1,2})\/([0-9]{1,2})\/([0-9]{2}|[0-9]{4})$/.exec(text)) && m[0] === text) {
    [year, month, day] = [Number(m[3]), Number(m[1]), Number(m[2])];
    if (m[3].length === 2) year += year < 30 ? 2000 : 1900;
  } else if ((m = /^([A-Za-z]+) ([0-9]{1,2}), ([0-9]{4})$/.exec(text)) && m[0] === text) {
    const word = m[1].toLowerCase();
    month = MONTHS.findIndex((name) => word === name || word === name.slice(0, 3)) + 1;
    [year, day] = [Number(m[3]), Number(m[2])];
  } else return ErrorValue.value("The text is not a supported calendar date.");
  if (year < 1 || year > 9999 || month < 1 || month > 12 || day < 1 || day > daysInMonth(year, month)) {
    return ErrorValue.value("The text is not a supported calendar date.");
  }
  return serial(year, month, day);
}

export const dateValue: Eager = (_, args) => {
  const value = scalarOf(args[0]);
  if (value instanceof ErrorValue) return value;
  return typeof value === "string" ? parseDateText(value) : ErrorValue.value("DATEVALUE needs date text.");
};

/** Whole nonnegative days, inside the evaluator's exact integer-argument domain. */
function calendarDay(arg: Arg | undefined): number | ErrorValue {
  const value = scalarOf(arg);
  const n = typeof value === "string" ? parseDateText(value) : toNumber(value);
  if (n instanceof ErrorValue) return n;
  if (n < 0 || n > 1e15) return ErrorValue.num("The date is out of range.");
  return Math.floor(n);
}

export const days: Eager = (_, args) => {
  const end = calendarDay(args[0]);
  if (end instanceof ErrorValue) return end;
  const start = calendarDay(args[1]);
  return start instanceof ErrorValue ? start : end - start;
};

export const dateDif: Eager = (_, args) => {
  const start = calendarDay(args[0]);
  if (start instanceof ErrorValue) return start;
  const end = calendarDay(args[1]);
  if (end instanceof ErrorValue) return end;
  const text = toText(scalarOf(args[2]));
  if (text instanceof ErrorValue) return text;
  const unit = text.toUpperCase();
  if (end < start || !["Y", "M", "D", "MD", "YM", "YD"].includes(unit)) {
    return ErrorValue.num("DATEDIF needs ordered dates and a supported unit.");
  }
  const [sy, sm, sd] = civil(start), [ey, em, ed] = civil(end);
  const months = (ey - sy) * 12 + em - sm - (ed < sd ? 1 : 0);
  if (unit === "YD") {
    let anniversary = fromParts(sy, em, ed);
    if (anniversary < start) anniversary = fromParts(sy + 1, em, ed);
    return anniversary - start;
  }
  if (unit === "MD") {
    const borrow = em === 1 ? daysInMonth(ey - 1, 12) : daysInMonth(ey, em - 1);
    return ed - sd + (ed < sd ? borrow : 0);
  }
  return unit === "Y" ? Math.floor(months / 12) : unit === "M" ? months : unit === "YM" ? months % 12 : end - start;
};

/** Monday=0 through Sunday=6. The serial epoch is Saturday. */
const weekIndex = (day: number): number => (day + 5) % 7;

export const weekday: Eager = (e, args) => {
  const day = calendarDay(args[0]);
  if (day instanceof ErrorValue) return day;
  const type = e.integer(args[1], 1);
  if (type instanceof ErrorValue) return type;
  const index = weekIndex(day);
  if (type === 1) return (index + 1) % 7 + 1;
  if (type === 2 || type === 3) return index + (type === 2 ? 1 : 0);
  if (type >= 11 && type <= 17) return (index - type + 18) % 7 + 1;
  return ErrorValue.num("WEEKDAY has an unsupported return type.");
};

function holidayDays(e: Evaluator, arg: Arg | undefined): Set<number> | ErrorValue {
  const days = new Set<number>();
  for (const value of asMatrix(arg).cells()) {
    e.budget.step();
    if (value === BLANK) continue;
    const day = calendarDay(value);
    if (day instanceof ErrorValue) return day;
    days.add(day);
  }
  return days;
}

export const networkDays: Eager = (e, args) => {
  const start = calendarDay(args[0]);
  if (start instanceof ErrorValue) return start;
  const end = calendarDay(args[1]);
  if (end instanceof ErrorValue) return end;
  const holidays = holidayDays(e, args[2]);
  if (holidays instanceof ErrorValue) return holidays;
  e.budget.step(Math.abs(end - start) + 1);
  let count = 0;
  for (let day = Math.min(start, end), last = Math.max(start, end); day <= last; day++) {
    if (day % 1024 === 0) e.budget.checkTime();
    if (weekIndex(day) < 5 && !holidays.has(day)) count++;
  }
  return end < start ? -count : count;
};

export const workday: Eager = (e, args) => {
  let day = calendarDay(args[0]);
  if (day instanceof ErrorValue) return day;
  const count = e.integer(args[1]);
  if (count instanceof ErrorValue) return count;
  const holidays = holidayDays(e, args[2]);
  if (holidays instanceof ErrorValue) return holidays;
  let remaining = Math.abs(count);
  e.budget.step(remaining);
  const direction = count < 0 ? -1 : 1;
  while (remaining > 0) {
    e.budget.step();
    day += direction;
    if (day < 0 || day > 1e15) return ErrorValue.num("The date is out of range.");
    if (weekIndex(day) < 5 && !holidays.has(day)) remaining--;
  }
  return day;
};
