/**
 * The floating-point policy of SPEC.md section 6, in one place.
 *
 * Every rounding goes through ONE algorithm: render the double to 15
 * significant digits, correctly rounded, then round that DECIMAL STRING half
 * away from zero. That is why ROUND(1.005, 2) is 1.01 while native rounding of
 * the double gives 1.
 *
 * The first step hides a trap. PHP's `%.14e` and Python's `.14e` break an exact
 * tie to the EVEN digit; ECMAScript's `toExponential` picks the LARGER one. A
 * double such as 1000000000000.125 is exactly half-way at the 15th digit, so
 * the languages disagree on it, and SPEC.md's reference is the even one. See
 * `scientific`.
 */
export type RoundMode = "half" | "up" | "down";

/**
 * |x| to `significant` digits, half to even: [digits, decimal exponent].
 * `x` must be finite and positive.
 */
export function scientific(x: number, significant: number): [string, number] {
  const text = x.toExponential(significant - 1);
  const e = text.indexOf("e");
  const digits = text[0] + text.slice(2, e);
  const exponent = Number(text.slice(e + 1));

  // toExponential only differs from half-to-even on an exact tie: one more
  // digit, a 5, and nothing after it in the double's full expansion.
  const next = x.toExponential(significant);
  if (next[next.indexOf("e") - 1] !== "5") return [digits, exponent];
  const full = x.toExponential(100);
  const end = full.indexOf("e");
  const all = full[0] + full.slice(2, end);
  if (all[significant] !== "5" || /[1-9]/.test(all.slice(significant + 1))) return [digits, exponent];
  const lower = all.slice(0, significant);
  return Number(lower[significant - 1]) % 2 === 0
    ? [lower, Number(full.slice(end + 1))]
    : [digits, exponent];
}

/** The exact decimal expansion of a finite x >= 0, rounded half to even at `places`. */
export function toFixedExact(x: number, places: number): string {
  // x = m * 2^-shift exactly, with m an integer.
  let m = x;
  let shift = 0;
  while (!Number.isInteger(m)) {
    m *= 2;
    shift++;
  }
  let scaled = BigInt(m) * 10n ** BigInt(places);
  if (shift > 0) {
    const divisor = 1n << BigInt(shift);
    const rest = scaled % divisor;
    scaled /= divisor;
    const twice = rest * 2n;
    if (twice > divisor || (twice === divisor && scaled % 2n === 1n)) scaled += 1n;
  }
  const text = scaled.toString().padStart(places + 1, "0");
  return places === 0 ? text : `${text.slice(0, -places)}.${text.slice(-places)}`;
}

/**
 * [sign, 15 significant digits, decimal exponent], so that
 * |x| ~= D.DDDDDDDDDDDDDD * 10^exponent. Zero is [0, "000000000000000", 0].
 */
function digitsOf(x: number): [-1 | 0 | 1, string, number] {
  if (x === 0) return [0, "000000000000000", 0];
  const [digits, exponent] = scientific(Math.abs(x), 15);
  return [x < 0 ? -1 : 1, digits, exponent];
}

/** x snapped to 15 significant digits: the value Sheets displays and compares. */
export function snap(x: number): number {
  if (x === 0) return 0;
  if (!Number.isFinite(x)) return x;
  const [sign, digits, exponent] = digitsOf(x);
  return sign * Number(`${digits}e${exponent - 14}`);
}

/** Round to `places` decimals (negative rounds left of the point) on the 15-digit decimal string. */
export function roundTo(x: number, places: number, mode: RoundMode = "half"): number {
  const [sign, digits, exponent] = digitsOf(x);
  if (sign === 0) return 0;
  // Digits before the decimal point, in the 15-digit form, plus the decimals kept.
  const keep = exponent + 1 + places;
  if (keep >= 15) return snap(x);

  let kept: string;
  let rest: string;
  if (keep < 0) {
    kept = "0";
    rest = "0".repeat(-keep) + digits;
  } else {
    kept = keep === 0 ? "0" : digits.slice(0, keep);
    rest = digits.slice(keep);
  }
  const bump = mode === "half" ? rest !== "" && rest[0] >= "5" : mode === "up" ? /[1-9]/.test(rest) : false;
  // At most 15 digits, so adding one is exact.
  if (bump) kept = String(Number(kept) + 1);

  const value = Number(`${kept}e${-places}`);
  return value === 0 ? 0 : sign * value;
}

/**
 * The 15-significant-digit general form (H-23): what `&` and the text functions
 * produce from a number, and every result's `display`. Numbers from 1E+15 stay
 * in decimal notation, TRUNCATED to 15 digits and zero-padded (captured);
 * only numbers below 1E-9 go scientific.
 */
export function general(x: number): string {
  const [sign, digits, exponent] = digitsOf(x);
  if (sign === 0) return "0";
  const significant = digits.replace(/0+$/, "");
  const minus = sign < 0 ? "-" : "";

  if (exponent >= 15) {
    // Not always whole: 999999999999999.9 is 1E+15 at 15 digits.
    const exact = toFixedExact(Math.abs(x), 0);
    return minus + exact.slice(0, 15).padEnd(exact.length, "0");
  }
  if (exponent < -9) {
    const mantissa = significant.length > 1 ? `${significant[0]}.${significant.slice(1)}` : significant;
    return `${minus}${mantissa}E-${String(-exponent).padStart(2, "0")}`;
  }
  if (exponent < 0) return `${minus}0.${"0".repeat(-exponent - 1)}${significant}`;

  const whole = significant.padEnd(exponent + 1, "0").slice(0, exponent + 1);
  const fraction = significant.slice(exponent + 1);
  return minus + whole + (fraction === "" ? "" : `.${fraction}`);
}

/** A finite number, or null for NaN and infinity, which never surface. -0 becomes 0. */
export function finite(x: number): number | null {
  if (!Number.isFinite(x)) return null;
  return x === 0 ? 0 : x;
}
