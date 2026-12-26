<?php

declare(strict_types=1);

use FancyFormula\Engine;
use FancyFormula\Limits;
use FancyFormula\Options;
use FancyFormula\Tests\Support\Goldens;
use ParticleAcademy\Conformance\Conformance;

$operatorRows = [];
foreach (['formula/eval-operators', 'formula/security'] as $suite) {
    foreach (Conformance::cases($suite) as $row) {
        $operatorRows[$suite.'#'.$row['id']] = [$row];
    }
}
dataset('operator and security captures', $operatorRows);

test('operator and security functions match every captured answer without a skip', function (array $row): void {
    expect(Conformance::equals(Goldens::run($row), $row['expected'], $row['tolerance'] ?? null))
        ->toBeTrue($row['tags'][0]);
})->with('operator and security captures');

test('DIVIDE keeps its binary numeric result instead of rounding to the export', function (): void {
    $out = (new Engine)->evaluate(['version' => 1, 'formulas' => ['x' => '=DIVIDE(1,3)']])->toArray();
    expect($out['ok'])->toBeTrue()->and($out['results']['x']['value'])->toBe(n(1 / 3));
});

test('operator calls propagate the first error and preserve unary plus values', function (): void {
    $out = (new Engine)->evaluate(['version' => 1, 'formulas' => [
        'left' => '=ADD(NA(),1/0)', 'comparison' => '=EQ(NA(),1)',
        'text' => '=UPLUS("abc")', 'boolean' => '=UPLUS(TRUE)', 'bound' => '=ISBETWEEN(5,1,10,NA())',
    ]])->toArray();
    expect($out['ok'])->toBeTrue();
    foreach (['left', 'comparison', 'bound'] as $key) {
        expect($out['results'][$key]['value'])->toMatchArray(e('#N/A'));
    }
    expect($out['results']['text']['value'])->toBe(s('abc'))
        ->and($out['results']['boolean']['value'])->toBe(b(true));
});

test('HYPERLINK is only label text and never an external provider call', function (): void {
    $out = (new Engine)->evaluate(['version' => 1, 'formulas' => [
        'label' => '=HYPERLINK("javascript:throw 1","=1+1")',
        'default' => '=HYPERLINK("https://example.com/no-request")',
        'error' => '=HYPERLINK(NA(),"label")',
    ], 'trace' => 'full'])->toArray();
    expect($out['ok'])->toBeTrue()->and($out['results']['label']['value'])->toBe(s('=1+1'))
        ->and($out['results']['default']['value'])->toBe(s('https://example.com/no-request'))
        ->and($out['results']['error']['value'])->toMatchArray(e('#N/A'));
    foreach ($out['traces'] as $trace) {
        expect($trace['external'] ?? [])->toBeEmpty();
    }
});

test('HYPERLINK label text still obeys the host budget', function (): void {
    $out = (new Engine(new Options(limits: Limits::defaults()->with(maxTextLength: 4))))->evaluate([
        'version' => 1, 'formulas' => ['x' => '=HYPERLINK("https://example.com","label")'],
    ])->toArray();
    expect($out)->toMatchArray(['ok' => false, 'code' => 'FORMULA_LIMIT_TEXT', 'limit' => 4])
        ->and($out)->not->toHaveKey('results');
});
