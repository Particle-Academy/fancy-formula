<?php

declare(strict_types=1);

use FancyFormula\Engine;
use FancyFormula\Value\Values;

/*
 * Exchange-value builders for expectations, shared by every test file.
 */

function n(int|float $v): array
{
    return ['t' => 'number', 'v' => Values::jsonNumber((float) $v)];
}

function s(string $v): array
{
    return ['t' => 'string', 'v' => $v];
}

function b(bool $v): array
{
    return ['t' => 'bool', 'v' => $v];
}

function e(string $code): array
{
    return ['t' => 'error', 'v' => $code];
}

/** Numbers compare at 15 significant digits: the engine's one comparator. */
function expectValue(array $actual, array $expected, string $why): void
{
    if (($expected['t'] ?? null) === 'number' && ($actual['t'] ?? null) === 'number') {
        expect(Values::compareNumbers((float) $actual['v'], (float) $expected['v']))->toBe(0, $why.' got '.json_encode($actual));

        return;
    }
    expect($actual)->toBe($expected, $why);
}

/**
 * A request for one formula `x` (or several, by name).
 *
 * @param  string|array<string, string>  $formulas
 */
function boundsRequest(string|array $formulas, array $extra = []): array
{
    return ['version' => 1, 'formulas' => is_string($formulas) ? ['x' => $formulas] : $formulas] + $extra;
}

/** The value of formula `x`, after an evaluation that must succeed. */
function boundsValue(string $formula, array $extra = []): array
{
    $out = (new Engine)->evaluate(boundsRequest($formula, $extra))->toArray();
    expect($out['ok'])->toBeTrue(json_encode($out, JSON_PARTIAL_OUTPUT_ON_ERROR));

    return $out['results']['x']['value'];
}
