/**
 * x^n for a whole n, the same double on every engine and in every leg.
 *
 * `**` is libm's pow (PHP) or V8's own (JavaScript), and neither is the same
 * function everywhere: Node 22 answers 10^-5 as 0.000009999999999999999 where
 * Node 24 answers 0.00001, and PHP answers 10^126 as 1.0000000000000001e126 on
 * Windows but 1e126 on Linux. A whole power is plain arithmetic, so SPEC.md
 * section 6 does not grant it a tolerance; this is it, spelled out in IEEE
 * operations every language performs identically.
 *
 * The product is carried in double-double (about 106 bits) by binary powering,
 * with the binary exponent kept apart so nothing over- or underflows on the
 * way, and rounded ONCE at the end, subnormals included. The answer is the
 * correctly rounded double unless the exact power lies within about 2^-90 of
 * a half-way point; it is the same double on every platform either way.
 *
 * php/src/WholePower.php is this file, line for line. Change both.
 */

/** 2^e for e in [-1074, 1023], built by doubling and halving: every entry exact. */
const POW2: number[] = (() => {
  const table: number[] = new Array(2098);
  table[1074] = 1;
  for (let e = 1; e <= 1023; e++) table[1074 + e] = table[1073 + e] * 2;
  for (let e = -1; e >= -1074; e--) table[1074 + e] = table[1075 + e] / 2;
  return table;
})();

const pow2 = (e: number): number => POW2[1074 + e];

/**
 * Exponent steps the running product is renormalised by. Factors stay within
 * 2^±256, so a product and its error term stay normal: no bit is lost to
 * underflow before the final rounding.
 */
const STEP = 256;

/** Past this many binary orders of magnitude the answer is certainly 0 or infinite. */
const FAR = 1 << 20;

const SPLITTER = 134217729; // 2^27 + 1

/** a * b exactly, as [product, error] (Dekker, no FMA). */
function twoProduct(a: number, b: number): [number, number] {
  const p = a * b;
  let c = SPLITTER * a;
  const ah = c - (c - a);
  const al = a - ah;
  c = SPLITTER * b;
  const bh = c - (c - b);
  const bl = b - bh;
  return [p, ((ah * bh - p) + ah * bl + al * bh) + al * bl];
}

/** a + b as [sum, error], for |a| >= |b|. */
function fastTwoSum(a: number, b: number): [number, number] {
  const s = a + b;
  return [s, b - (s - a)];
}

function multiply(ah: number, al: number, bh: number, bl: number): [number, number] {
  const [p, e] = twoProduct(ah, bh);
  return fastTwoSum(p, e + (ah * bl + al * bh));
}

function reciprocal(h: number, l: number): [number, number] {
  const q1 = 1 / h;
  const [p, e] = twoProduct(q1, h);
  const r = ((1 - p) - e) - q1 * l;
  return fastTwoSum(q1, r / h);
}

/** [h, l, exponent] with |h| moved into [2^-STEP, 2^STEP) by exact powers of two. */
function normalise(h: number, l: number, exponent: number): [number, number, number] {
  while (Math.abs(h) >= pow2(STEP)) {
    h *= pow2(-STEP);
    l *= pow2(-STEP);
    exponent += STEP;
  }
  while (Math.abs(h) < pow2(-STEP)) {
    h *= pow2(STEP);
    l *= pow2(STEP);
    exponent -= STEP;
  }
  return [h, l, exponent];
}

/**
 * x^n for a finite, non-zero x and a whole n: the rounded double, which may be
 * Infinity or a (signed) zero; the caller decides what those mean.
 */
export function wholePower(x: number, n: number): number {
  const negative = x < 0 && n % 2 !== 0;
  const growing = Math.abs(x) > 1 === n > 0;
  let [bh, bl, be] = normalise(Math.abs(x), 0, 0);
  let [rh, rl, re] = [1, 0, 0];
  let rest = Math.abs(n);
  while (rest > 0) {
    if (rest % 2 === 1) {
      [rh, rl] = multiply(rh, rl, bh, bl);
      [rh, rl, re] = normalise(rh, rl, re + be);
    }
    rest = Math.floor(rest / 2);
    if (rest > 0) {
      [bh, bl] = multiply(bh, bl, bh, bl);
      [bh, bl, be] = normalise(bh, bl, be * 2);
      // Every factor still to come is at least this far from 1, on the same side.
      if (Math.abs(be) > FAR) return round(growing ? 1 : 0, 0, growing ? FAR : -FAR, negative);
    }
  }
  if (n < 0) {
    [rh, rl] = reciprocal(rh, rl);
    [rh, rl, re] = normalise(rh, rl, -re);
  }
  return round(rh, rl, re, negative);
}

/** (h + l) * 2^exponent rounded once to a double, with h already the nearest double to h + l. */
function round(h: number, l: number, exponent: number, negative: boolean): number {
  const sign = negative ? -1 : 1;
  if (h === 0 || exponent < -1074 - STEP - 64) return sign * 0;
  if (exponent > 1023 + STEP) return sign * Infinity;
  const magnitude = Math.abs(h);
  const below = h < 0 ? -l : l;

  // A normal answer: the scaling is exact, and h is already rounded.
  if (magnitude >= pow2(Math.max(-1074, -1022 - exponent))) {
    let out = magnitude;
    let left = exponent;
    while (left !== 0) {
      const step = Math.max(-STEP, Math.min(STEP, left));
      out *= pow2(step);
      left -= step;
    }
    return sign * out;
  }

  // A subnormal answer: round h + l to the grid of 2^-1074, which is g in h's units.
  const g = pow2(-1074 - exponent);
  const half = g / 2;
  let m = Math.floor(magnitude / g);
  const rem = magnitude - m * g;
  if (rem > half || (rem === half && (below > 0 || (below === 0 && m % 2 === 1)))) m += 1;
  return sign * (m * pow2(-1074));
}
