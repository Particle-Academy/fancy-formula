<?php

declare(strict_types=1);

use FancyFormula\Engine;

/*
 * Work is bounded and a hostile request cannot crash the engine, loop, or get a
 * wrong answer through an overflow. Each case matches what the TypeScript leg
 * answers (tests/host.test.ts, "work is bounded where the reference is not").
 */

test('a row past every integer is one empty cell', function () {
    expect(boundsValue('=ISBLANK(A!A99999999999999999999)'))->toBe(b(true));
});

test('a range past every integer is a range-limit abort, not a TypeError', function () {
    $out = (new Engine)->evaluate(boundsRequest('=SUM(A!A1:B99999999999999999999)'))->toArray();

    expect($out)->toMatchArray(['ok' => false, 'code' => 'FORMULA_LIMIT_RANGE', 'at' => 'x'])
        ->and($out['message'])->toBe('A!A1:B99999999999999999999 covers 18446744073709551616 cells; the limit is '.$out['limit'].'.');
});

test('a table span of two billion is a problem, not an allocation', function () {
    $table = static fn (array $cell): array => [
        'type' => 'table',
        'table' => ['rows' => [['cells' => [['t' => 'number', 'v' => 1] + $cell]]]],
    ];
    $report = (new Engine)->check(boundsRequest('=1', ['inputs' => [
        'down' => $table(['rowSpan' => 2_000_000_000]),
        'across' => $table(['colSpan' => 2_000_000_000]),
    ]]))->toArray();

    $found = array_map(static fn (array $d): array => [$d['target'], $d['message']], $report['diagnostics']);
    expect($found)->toBe([
        ['across', 'across lays out to more than 5000000 cells.'],
        ['down', 'down has a span reaching below its last row.'],
    ]);
});

test('a date past the calendar is #NUM!, never a TypeError', function (string $formula) {
    expect(boundsValue($formula))->toBe(['t' => 'error', 'v' => '#NUM!', 'detail' => 'The date is out of range.']);
})->with([
    'YEAR' => '=YEAR(9223372036854774784)',
    'MONTH' => '=MONTH(9223372036854774784)',
    'EDATE' => '=EDATE(9223372036854774784,1)',
    'EOMONTH' => '=EOMONTH(9223372036854774784,1)',
    'EDATE far ahead' => '=EDATE(9223372036854000000,1000000000000000)',
]);

test('the calendar still reaches as far as 64 bits allow', function () {
    expect(boundsValue('=YEAR(9223372036853000000)'))->toBe(n(25252734927763590));
});

test('TEXT of a number too large to format is #NUM!, not a wrong digit', function () {
    $tooLarge = ['t' => 'error', 'v' => '#NUM!', 'detail' => 'The number is too large to format.'];
    expect(boundsValue('=TEXT(1.5E+308,"0%")'))->toBe($tooLarge)
        ->and(boundsValue('=TEXT(1.7976931348623157E+308,"0")'))->toBe($tooLarge)
        // Just under the edge it still prints (the double's exact digits).
        ->and(boundsValue('=TEXT(1.5E+306,"0%")')['v'])->toStartWith('15000000000000000')->toEndWith('%')->toHaveLength(310);
});

test('rounding that overflows to infinity is #NUM! and the evaluation stays JSON', function (string $formula) {
    $out = (new Engine)->evaluate(boundsRequest($formula));

    expect(json_encode($out))->not->toBeFalse(json_last_error_msg())
        ->and($out->toArray()['results']['x']['value'])->toBe(['t' => 'error', 'v' => '#NUM!', 'detail' => 'The result is too large.']);
})->with([
    'ROUND' => '=ROUND(1.7976931348623157E+308,0)',
    'ROUNDUP' => '=ROUNDUP(-1.7976931348623157E+308,-300)',
    'TRUNC' => '=TRUNC(1.7976931348623157E+308)',
    'INT' => '=INT(1.7976931348623157E+308)',
    'CEILING' => '=CEILING(1E+308,1E-10)',
    'MROUND' => '=MROUND(1E+308,1E-10)',
]);

test('TEXT with more than 53 decimals prints 53, without a notice', function () {
    $notices = [];
    set_error_handler(static function (int $no, string $message) use (&$notices): bool {
        $notices[] = $message;

        return true;
    });
    try {
        $value = boundsValue('=TEXT(1.25,"0.'.str_repeat('0', 60).'")');
    } finally {
        restore_error_handler();
    }

    expect($notices)->toBe([])
        ->and($value)->toBe(s('1.25'.str_repeat('0', 51)));
});

test('spans that fit still lay out', function () {
    $out = (new Engine)->evaluate(boundsRequest('=COUNTA(t)', ['inputs' => ['t' => ['type' => 'table', 'table' => ['rows' => [
        ['cells' => [['t' => 'number', 'v' => 1, 'rowSpan' => 2, 'colSpan' => 2], ['t' => 'number', 'v' => 2]]],
        ['cells' => [['t' => 'number', 'v' => 3]]],
    ]]]]]))->toArray();

    expect($out['results']['x']['value'])->toBe(n(3));
});

/** A text a backtracking regex cannot match `*a*a*...*b*` over, and the true answers for it. */
function hostileWildcard(): array
{
    return [str_repeat('*a', 12).'*b*', str_repeat('a', 3000).'b'.str_repeat('a', 3000)];
}

test('a wildcard matches in linear time, where a regex gives up', function (string $formula, array $expected) {
    [, $text] = hostileWildcard();
    $inputs = ['inputs' => ['t' => ['type' => 'range', 'rows' => [[$text]]]]];

    expect(boundsValue($formula, $inputs))->toBe($expected);
})->with([
    'COUNTIF' => ['=COUNTIF(t,"'.hostileWildcard()[0].'")', n(1)],
    'COUNTIFS' => ['=COUNTIFS(t,"'.hostileWildcard()[0].'")', n(1)],
    'COUNTIF <>' => ['=COUNTIF(t,"<>'.hostileWildcard()[0].'")', n(0)],
    'SUMIF over text' => ['=SUMIF(t,"'.hostileWildcard()[0].'")', n(0)],
    'MATCH' => ['=MATCH("'.hostileWildcard()[0].'",t,0)', n(1)],
    'XLOOKUP' => ['=XLOOKUP("'.hostileWildcard()[0].'",t,t,"none",2)', s(hostileWildcard()[1])],
]);

test('a wildcard still matches as before: escapes, ?, *, case and a final newline', function (string $criteria, string $text, bool $matches) {
    $inputs = ['inputs' => ['t' => ['type' => 'range', 'rows' => [[$text]]]]];

    expect(boundsValue('=COUNTIF(t,"'.$criteria.'")', $inputs))->toBe(n($matches ? 1 : 0));
})->with([
    'star' => ['a*c', 'abbbc', true],
    'star empty' => ['a*c', 'ac', true],
    'question' => ['a?c', 'abc', true],
    'question needs one' => ['a?c', 'ac', false],
    'escaped star' => ['*a~*c', 'xa*c', true],
    'escaped star is literal' => ['*a~*c', 'xabc', false],
    'escaped question' => ['*a~?', 'xa?', true],
    'escaped question is literal' => ['*a~?', 'xab', false],
    'escaped tilde' => ['*a~~', 'xa~', true],
    'lone tilde' => ['~x*', '~xyz', true],
    'ascii case' => ['AB*', 'abz', true],
    'unicode case' => ['É*', 'éa', true],
    'kelvin sign folds' => ['K*', "\u{212A}x", true],
    'a code point, not a byte' => ['?', 'é', true],
    'anchored' => ['b*', 'ab', false],
    'final newline' => ['a*b', "ab\n", true],
]);

test('wildcard work counts against the clock', function () {
    $text = str_repeat('a', 40000);
    $inputs = ['t' => ['type' => 'range', 'rows' => [[$text], [$text.'b']]]];
    $out = (new Engine)->evaluate(boundsRequest('=COUNTIF(t,"*'.str_repeat('a', 7000).'?b?")', [
        'inputs' => $inputs,
        'limits' => ['wallClockMs' => 5],
    ]))->toArray();

    expect($out)->toMatchArray(['ok' => false, 'code' => 'FORMULA_LIMIT_TIME', 'limit' => 5, 'at' => 'x']);
});
