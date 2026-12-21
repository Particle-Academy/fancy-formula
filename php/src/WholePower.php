<?php

declare(strict_types=1);

namespace FancyFormula;

/**
 * x^n for a whole n, the same double on every platform and in every leg.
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
 * src/power.ts is this file, line for line. Change both.
 */
final class WholePower
{
    /**
     * Exponent steps the running product is renormalised by. Factors stay
     * within 2^±256, so a product and its error term stay normal: no bit is
     * lost to underflow before the final rounding.
     */
    private const int STEP = 256;

    /** Past this many binary orders of magnitude the answer is certainly 0 or infinite. */
    private const int FAR = 1 << 20;

    private const float SPLITTER = 134217729.0; // 2^27 + 1

    /** @var list<float> 2^e at index 1074 + e, built by doubling and halving: every entry exact. */
    private static array $pow2 = [];

    private static function pow2(int $e): float
    {
        if (self::$pow2 === []) {
            $table = array_fill(0, 2098, 0.0);
            $table[1074] = 1.0;
            for ($k = 1; $k <= 1023; $k++) {
                $table[1074 + $k] = $table[1073 + $k] * 2;
            }
            for ($k = -1; $k >= -1074; $k--) {
                $table[1074 + $k] = $table[1075 + $k] / 2;
            }
            self::$pow2 = $table;
        }

        return self::$pow2[1074 + $e];
    }

    /**
     * a * b exactly, as [product, error] (Dekker, no FMA).
     *
     * @return array{0: float, 1: float}
     */
    private static function twoProduct(float $a, float $b): array
    {
        $p = $a * $b;
        $c = self::SPLITTER * $a;
        $ah = $c - ($c - $a);
        $al = $a - $ah;
        $c = self::SPLITTER * $b;
        $bh = $c - ($c - $b);
        $bl = $b - $bh;

        return [$p, (($ah * $bh - $p) + $ah * $bl + $al * $bh) + $al * $bl];
    }

    /**
     * a + b as [sum, error], for |a| >= |b|.
     *
     * @return array{0: float, 1: float}
     */
    private static function fastTwoSum(float $a, float $b): array
    {
        $s = $a + $b;

        return [$s, $b - ($s - $a)];
    }

    /** @return array{0: float, 1: float} */
    private static function multiply(float $ah, float $al, float $bh, float $bl): array
    {
        [$p, $e] = self::twoProduct($ah, $bh);

        return self::fastTwoSum($p, $e + ($ah * $bl + $al * $bh));
    }

    /** @return array{0: float, 1: float} */
    private static function reciprocal(float $h, float $l): array
    {
        $q1 = 1 / $h;
        [$p, $e] = self::twoProduct($q1, $h);
        $r = ((1 - $p) - $e) - $q1 * $l;

        return self::fastTwoSum($q1, $r / $h);
    }

    /**
     * [h, l, exponent] with |h| moved into [2^-STEP, 2^STEP) by exact powers of two.
     *
     * @return array{0: float, 1: float, 2: int}
     */
    private static function normalise(float $h, float $l, int $exponent): array
    {
        while (abs($h) >= self::pow2(self::STEP)) {
            $h *= self::pow2(-self::STEP);
            $l *= self::pow2(-self::STEP);
            $exponent += self::STEP;
        }
        while (abs($h) < self::pow2(-self::STEP)) {
            $h *= self::pow2(self::STEP);
            $l *= self::pow2(self::STEP);
            $exponent -= self::STEP;
        }

        return [$h, $l, $exponent];
    }

    /**
     * x^n for a finite, non-zero x and a whole n: the rounded double, which may
     * be INF or a (signed) zero; the caller decides what those mean.
     */
    public static function of(float $x, float $n): float
    {
        $negative = $x < 0 && fmod($n, 2.0) != 0.0;
        $growing = (abs($x) > 1) === ($n > 0);
        [$bh, $bl, $be] = self::normalise(abs($x), 0.0, 0);
        [$rh, $rl, $re] = [1.0, 0.0, 0];
        $rest = abs($n);
        while ($rest > 0) {
            if (fmod($rest, 2.0) == 1.0) {
                [$rh, $rl] = self::multiply($rh, $rl, $bh, $bl);
                [$rh, $rl, $re] = self::normalise($rh, $rl, $re + $be);
            }
            $rest = floor($rest / 2);
            if ($rest > 0) {
                [$bh, $bl] = self::multiply($bh, $bl, $bh, $bl);
                [$bh, $bl, $be] = self::normalise($bh, $bl, $be * 2);
                // Every factor still to come is at least this far from 1, on the same side.
                if (abs($be) > self::FAR) {
                    return self::round($growing ? 1.0 : 0.0, 0.0, $growing ? self::FAR : -self::FAR, $negative);
                }
            }
        }
        if ($n < 0) {
            [$rh, $rl] = self::reciprocal($rh, $rl);
            [$rh, $rl, $re] = self::normalise($rh, $rl, -$re);
        }

        return self::round($rh, $rl, $re, $negative);
    }

    /** (h + l) * 2^exponent rounded once to a double, with h already the nearest double to h + l. */
    private static function round(float $h, float $l, int $exponent, bool $negative): float
    {
        $sign = $negative ? -1.0 : 1.0;
        if ($h == 0.0 || $exponent < -1074 - self::STEP - 64) {
            return $sign * 0.0;
        }
        if ($exponent > 1023 + self::STEP) {
            return $sign * INF;
        }
        $magnitude = abs($h);
        $below = $h < 0 ? -$l : $l;

        // A normal answer: the scaling is exact, and h is already rounded.
        if ($magnitude >= self::pow2(max(-1074, -1022 - $exponent))) {
            $out = $magnitude;
            $left = $exponent;
            while ($left !== 0) {
                $step = max(-self::STEP, min(self::STEP, $left));
                $out *= self::pow2($step);
                $left -= $step;
            }

            return $sign * $out;
        }

        // A subnormal answer: round h + l to the grid of 2^-1074, which is g in h's units.
        $g = self::pow2(-1074 - $exponent);
        $half = $g / 2;
        $m = floor($magnitude / $g);
        $rem = $magnitude - $m * $g;
        if ($rem > $half || ($rem == $half && ($below > 0 || ($below == 0.0 && fmod($m, 2.0) == 1.0)))) {
            $m += 1;
        }

        return $sign * ($m * self::pow2(-1074));
    }
}
