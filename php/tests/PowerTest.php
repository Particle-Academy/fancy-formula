<?php

declare(strict_types=1);

use FancyFormula\Eval\Evaluator;
use FancyFormula\Value\ErrorValue;

/*
 * A whole power is exact arithmetic, so it is the correctly rounded double on
 * every platform. libm's pow() is not: it answers 10^23 as
 * 1.0000000000000001E+23 everywhere, and 10^126 or 10^210 depending on whether
 * PHP runs on Windows or Linux. A decimal literal is an oracle that never calls
 * pow(). tests/reference.test.ts holds the TypeScript leg to the same cases.
 */

function powerAnswer(float $x, float $y): float|string
{
    $r = Evaluator::power($x, $y);

    return $r instanceof ErrorValue ? $r->code : $r;
}

test('a whole power of ten is the double its decimal literal parses to', function () {
    $wrong = [];
    for ($k = 1; $k <= 330; $k++) {
        $sign = $k % 2 === 0 ? 1.0 : -1.0;
        foreach ([[10.0, -$k, (float) "1e-{$k}"], [10.0, $k, (float) "1e{$k}"], [-10.0, -$k, $sign * (float) "1e-{$k}"], [-10.0, $k, $sign * (float) "1e{$k}"]] as [$x, $y, $want]) {
            $expected = is_finite($want) ? $want : '#NUM!';
            $got = powerAnswer($x, (float) $y);
            if ($got !== $expected && ! ($got === 0.0 && $expected === -0.0)) {
                $wrong[] = sprintf('%s^%d = %s, want %s', $x, $y, var_export($got, true), var_export($expected, true));
            }
        }
    }

    expect($wrong)->toBe([]);
});

test('a whole power is rounded once, subnormals and overflow included', function (float $x, float $y, float|string $want) {
    expect(powerAnswer($x, $y))->toBe($want);
})->with([
    'the TS leg disagreed on Node 22' => [1.0833, 12.0, 2.6120706404537457],
    'the least subnormal' => [2.0, -1074.0, 5.0E-324],
    'half the least subnormal ties to even' => [2.0, -1075.0, 0.0],
    'below half of it' => [3.0, -679.0, 0.0],
    'the largest power of two' => [2.0, 1023.0, 8.98846567431158E+307],
    'past it' => [2.0, 1024.0, '#NUM!'],
    // Python's float(Fraction(x) ** n): the exact power, rounded once.
    'near 1, many times' => [1.0000001, 100000.0, 1.0100501665850403],
    'a rate over 60 periods' => [0.95, 60.0, 0.046069798986951946],
    'a rate over 360 periods' => [1.005, 360.0, 6.0225752122629865],
    'negative, odd and negative' => [-1.2, -37.0, -0.0011756929019845804],
]);
