<?php

declare(strict_types=1);

use FancyFormula\Engine;
use FancyFormula\Limits;
use FancyFormula\Options;
use FancyFormula\Tests\Support\Goldens;
use ParticleAcademy\Conformance\Conformance;

$informationRows = [];
foreach (Conformance::cases('formula/eval-info') as $row) {
    $informationRows[$row['id']] = [$row];
}
dataset('information captures', $informationRows);

test('parentheses do not change the type of a one-cell array literal', function (): void {
    $out = (new Engine)->evaluate(['version' => 1, 'formulas' => [
        'direct' => '=TYPE({1})', 'wrapped' => '=TYPE(({1}))',
    ]])->toArray();
    expect($out['ok'])->toBeTrue()->and($out['results']['direct']['value'])->toBe(n(64))
        ->and($out['results']['wrapped']['value'])->toBe($out['results']['direct']['value']);
});

test('information functions match every captured answer without a skip', function (array $row): void {
    $actual = Goldens::run($row);
    expect(Conformance::equals($actual, $row['expected'], $row['tolerance'] ?? null))
        ->toBeTrue($row['tags'][0].': '.json_encode($actual, JSON_PARTIAL_OUTPUT_ON_ERROR));
})->with('information captures');

test('information arguments enforce the array budget before allocating intermediate arrays', function (string $formula): void {
    $out = (new Engine(new Options(limits: Limits::defaults()->with(maxArrayCells: 2))))->evaluate([
        'version' => 1,
        'formulas' => ['x' => $formula],
        'inputs' => ['S!A1:A3' => ['type' => 'range', 'rows' => [[1], [2], [3]]]],
    ])->toArray();
    expect($out)->toMatchArray(['ok' => false, 'code' => 'FORMULA_LIMIT_ARRAY', 'limit' => 2])
        ->and($out)->not->toHaveKey('results');
})->with(['=TYPE({1,2,3})', '=TYPE(SUMPRODUCT({1;2}*{1,2}))', '=TYPE(SUMPRODUCT(-S!A1:A3))']);
