<?php

declare(strict_types=1);

use FancyFormula\Engine;
use FancyFormula\Limits;
use FancyFormula\Options;
use FancyFormula\Tests\Support\Goldens;
use ParticleAcademy\Conformance\Conformance;

$rows = [];
foreach (['formula/eval-math', 'formula/eval-logical'] as $suite) {
    foreach (Conformance::cases($suite) as $row) {
        if (preg_match('/\b(?:CEILING\.MATH|FLOOR\.MATH|SIGN|QUOTIENT|XOR)\(/', $row['input']['formulas']['result'])) {
            $rows[$row['id']] = [$row];
        }
    }
}
dataset('scalar math and XOR captures', $rows);

test('scalar math and XOR match the captured answers', function (array $row): void {
    expect(Conformance::equals(Goldens::run($row), $row['expected'], $row['tolerance'] ?? null))
        ->toBeTrue($row['tags'][0]);
})->with('scalar math and XOR captures');

test('new scalar math keeps numeric errors finite', function (string $formula, string $error): void {
    $out = (new Engine)->evaluate(['version' => 1, 'formulas' => ['x' => $formula]])->toArray();
    expect($out['ok'])->toBeTrue()->and($out['results']['x']['value'])->toMatchArray(e($error));
})->with([
    ['=CEILING.MATH(1E300,1E-300)', '#NUM!'],
    ['=FLOOR.MATH(1E300,1E-300)', '#NUM!'],
    ['=QUOTIENT(1E300,1E-300)', '#NUM!'],
    ['=SIGN(NA())', '#N/A'],
]);

test('XOR propagates errors after true values and ignores text only in a range', function (): void {
    $out = (new Engine)->evaluate(['version' => 1, 'formulas' => [
        'error' => '=XOR(TRUE,1/0)', 'range' => '=XOR({TRUE,"x",FALSE})', 'literal' => '=XOR("x")',
    ]])->toArray();
    expect($out['ok'])->toBeTrue()->and($out['results']['error']['value'])->toMatchArray(e('#DIV/0!'))
        ->and($out['results']['range']['value'])->toBe(b(true))
        ->and($out['results']['literal']['value'])->toMatchArray(e('#VALUE!'));
});

test('XOR spends the deterministic budget for range values', function (): void {
    $out = (new Engine(new Options(limits: Limits::defaults()->with(maxSteps: 50))))->evaluate([
        'version' => 1, 'formulas' => ['x' => '=XOR(r)'],
        'inputs' => ['r' => ['type' => 'range', 'rows' => array_fill(0, 100, [true])]],
    ])->toArray();
    expect($out)->toMatchArray(['ok' => false, 'code' => 'FORMULA_LIMIT_STEPS', 'limit' => 50])
        ->and($out)->not->toHaveKey('results');
});
