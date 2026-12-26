<?php

declare(strict_types=1);

use FancyFormula\Engine;
use FancyFormula\Limits;
use FancyFormula\Options;
use FancyFormula\Tests\Support\Goldens;
use ParticleAcademy\Conformance\Conformance;

$statRows = [];
foreach (Conformance::cases('formula/eval-stat') as $row) {
    $statRows[$row['id']] = [$row];
}
dataset('statistical captures', $statRows);

test('statistical functions match every captured answer without a skip', function (array $row): void {
    expect(Conformance::equals(Goldens::run($row), $row['expected'], $row['tolerance'] ?? null))
        ->toBeTrue($row['tags'][0]);
})->with('statistical captures');

test('statistical criteria preserve shape errors and unmatched errors do not leak', function (): void {
    $out = (new Engine)->evaluate(['version' => 1, 'formulas' => [
        'min' => '=MINIFS({1,2},{1},1)', 'max' => '=MAXIFS({1},{1,2},1)',
        'average' => '=AVERAGEIFS({1,2},{1},1)', 'unmatched' => '=MINIFS({1,1/0},{1,0},1)',
        'blank' => '=COUNTBLANK({"",0,FALSE,#N/A})',
    ]])->toArray();
    expect($out['ok'])->toBeTrue();
    foreach (['min', 'max', 'average'] as $key) {
        expect($out['results'][$key]['value'])->toMatchArray(e('#VALUE!'));
    }
    expect($out['results']['unmatched']['value'])->toBe(n(1))
        ->and($out['results']['blank']['value'])->toBe(n(1));
});

test('order statistics reject invalid ranks and preserve finite medians', function (): void {
    $out = (new Engine)->evaluate(['version' => 1, 'formulas' => [
        'zero' => '=LARGE({1,2},0)', 'huge' => '=SMALL({1,2},1E300)',
        'median' => '=MEDIAN(1E308,1E308)', 'error' => '=MEDIAN(1,NA())',
    ]])->toArray();
    expect($out['ok'])->toBeTrue()->and($out['results']['zero']['value'])->toMatchArray(e('#NUM!'))
        ->and($out['results']['huge']['value'])->toMatchArray(e('#NUM!'))
        ->and($out['results']['median']['value'])->toBe(n(1E308))
        ->and($out['results']['error']['value'])->toMatchArray(e('#N/A'));
});

test('statistical traversal and sorting charge their work before allocation', function (string $formula, int $steps): void {
    $out = (new Engine(new Options(limits: Limits::defaults()->with(maxSteps: $steps))))->evaluate([
        'version' => 1, 'formulas' => ['x' => $formula],
        'inputs' => ['r' => ['type' => 'range', 'rows' => array_map(static fn (int $x): array => [$x], range(16, 1))]],
    ])->toArray();
    expect($out)->toMatchArray(['ok' => false, 'code' => 'FORMULA_LIMIT_STEPS', 'limit' => $steps])
        ->and($out)->not->toHaveKey('results');
})->with([['=MEDIAN(r)', 30], ['=LARGE(r,1)', 30], ['=SMALL(r,1)', 30], ['=COUNTBLANK(r)', 10]]);
