<?php

declare(strict_types=1);

use FancyFormula\Engine;
use FancyFormula\Limits;
use FancyFormula\Options;
use FancyFormula\Tests\Support\Goldens;
use ParticleAcademy\Conformance\Conformance;

$textRows = [];
foreach (Conformance::cases('formula/eval-text') as $row) {
    $textRows[$row['id']] = [$row];
}
dataset('text function captures', $textRows);

test('text functions match the captured answer without a skip', function (array $row): void {
    $actual = Goldens::run($row);
    expect(Conformance::equals($actual, $row['expected'], $row['tolerance'] ?? null))
        ->toBeTrue($row['tags'][0].': '.json_encode($actual, JSON_PARTIAL_OUTPUT_ON_ERROR));
})->with('text function captures');

function textEvaluation(string $formula, int $cap = 50_000, int $steps = 1_000_000): array
{
    return (new Engine(new Options(limits: Limits::defaults()->with(maxTextLength: $cap, maxSteps: $steps))))
        ->evaluate(['version' => 1, 'formulas' => ['x' => $formula], 'trace' => 'none'])->toArray();
}

test('REPT keeps the spreadsheet ceiling distinct from a tighter host budget', function (): void {
    $full = textEvaluation('=LEN(REPT("a",50000))');
    expect($full['ok'])->toBeTrue()->and($full['results']['x']['value'])->toBe(n(50_000));

    foreach ([50_000, 100] as $cap) {
        $over = textEvaluation('=LEN(REPT("a",50001))', $cap);
        expect($over['ok'])->toBeTrue()->and($over['results']['x']['value'])->toMatchArray(e('#VALUE!'));
    }

    $tight = textEvaluation('=LEN(REPT("a",101))', 100);
    expect($tight)->toMatchArray(['ok' => false, 'code' => 'FORMULA_LIMIT_TEXT', 'limit' => 100])
        ->and($tight)->not->toHaveKey('results');
});

test('REPT checks huge counts before casting or allocating', function (): void {
    $huge = textEvaluation('=REPT("ab",1E300)', steps: 30);
    $empty = textEvaluation('=REPT("",1E300)', steps: 30);
    expect($huge['ok'])->toBeTrue()->and($huge['results']['x']['value'])->toMatchArray(e('#VALUE!'))
        ->and($empty['ok'])->toBeTrue()->and($empty['results']['x']['value'])->toBe(s(''));
});

test('text counts and slicing use UTF-16 units with safe partial surrogates', function (): void {
    foreach ([
        '=LEN(REPT("😀",25000))' => n(50_000),
        '=REPT("😀",25001)' => e('#VALUE!'),
        '=LEFT("😀x",1)' => s('?'),
        '=LEFT("😀x",2)' => s('😀'),
        '=MID("a😀b",3,1)' => s('?'),
    ] as $formula => $expected) {
        $out = textEvaluation($formula);
        expect($out['ok'])->toBeTrue($formula)
            ->and($out['results']['x']['value'])->toMatchArray($expected);
    }
});

test('text-producing functions preserve the host budget', function (string $formula, int $cap): void {
    $out = textEvaluation('=LEN('.substr($formula, 1).')', $cap);
    expect($out)->toMatchArray(['ok' => false, 'code' => 'FORMULA_LIMIT_TEXT', 'limit' => $cap])
        ->and($out)->not->toHaveKey('results');
})->with([
    ['=TEXTJOIN("",TRUE,"aaaa","bbbb")', 7],
    ['=SUBSTITUTE("aaaa","a","bbbb")', 10],
    ['=UPPER("ßßßß")', 6],
    ['=FIXED(1,1E300)', 100],
]);

test('SUBSTITUTE replacements are literal text', function (string $formula, string $expected): void {
    $out = textEvaluation($formula);
    expect($out['ok'])->toBeTrue()->and($out['results']['x']['value'])->toBe(s($expected));
})->with([
    ['=SUBSTITUTE("aa","a","$&")', '$&$&'],
    ['=SUBSTITUTE("aa","a","$$")', '$$$$'],
    ['=SUBSTITUTE("ab","b","$`")', 'a$`'],
]);

test('text search spends the deterministic work budget on hostile patterns', function (): void {
    $out = (new Engine(new Options(limits: Limits::defaults()->with(maxSteps: 50))))->evaluate([
        'version' => 1,
        'formulas' => ['x' => '=SEARCH("*aaaaaaaaab",hay)'],
        'inputs' => ['hay' => ['type' => 'text', 'value' => str_repeat('a', 200)]],
    ])->toArray();
    expect($out)->toMatchArray(['ok' => false, 'code' => 'FORMULA_LIMIT_STEPS', 'limit' => 50]);
});
