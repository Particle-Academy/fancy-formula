<?php

declare(strict_types=1);

use FancyFormula\Engine;
use FancyFormula\Limits;
use FancyFormula\Options;
use FancyFormula\Tests\Support\Goldens;
use ParticleAcademy\Conformance\Conformance;

$calendarRows = [];
foreach (['formula/eval-date', 'formula/dates'] as $suite) {
    foreach (Conformance::cases($suite) as $row) {
        $calendarRows[$suite.'#'.$row['id']] = [$row];
    }
}
dataset('calendar captures', $calendarRows);

test('calendar functions match every captured answer without a skip', function (array $row): void {
    expect(Conformance::equals(Goldens::run($row), $row['expected'], $row['tolerance'] ?? null))
        ->toBeTrue($row['tags'][0]);
})->with('calendar captures');

test('calendar parsing validates dates without evaluating text', function (): void {
    $out = (new Engine)->evaluate(['version' => 1, 'formulas' => [
        'invalid' => '=DATEVALUE("2025-02-29")', 'code' => '=DATEVALUE("=1+1")',
        'mode' => '=WEEKDAY(46322,10)', 'unit' => '=DATEDIF(1,2,"bad")',
        'holiday' => '=NETWORKDAYS(1,5,{#N/A})',
    ]])->toArray();
    expect($out['ok'])->toBeTrue();
    foreach (['invalid', 'code'] as $key) {
        expect($out['results'][$key]['value'])->toMatchArray(e('#VALUE!'));
    }
    foreach (['mode', 'unit'] as $key) {
        expect($out['results'][$key]['value'])->toMatchArray(e('#NUM!'));
    }
    expect($out['results']['holiday']['value'])->toMatchArray(e('#N/A'));
});

test('working calendars exclude duplicate holidays and weekend holidays only once', function (): void {
    $out = (new Engine)->evaluate(['version' => 1, 'formulas' => [
        'count' => '=NETWORKDAYS(DATE(2026,10,9),DATE(2026,10,12),{46307,46307,46305})',
        'forward' => '=WORKDAY(DATE(2026,10,9),1,{46307,46307,46305})',
        'zero' => '=WORKDAY(DATE(2026,10,10),0)',
    ]])->toArray();
    expect($out['ok'])->toBeTrue()->and($out['results']['count']['value'])->toBe(n(1))
        ->and($out['results']['forward']['value']['v'])->toBe(46308)
        ->and($out['results']['zero']['value']['v'])->toBe(46305);
});

test('calendar scans refuse prospective huge work and excessive holiday traversal', function (string $formula, int $steps): void {
    $out = (new Engine(new Options(limits: Limits::defaults()->with(maxSteps: $steps))))->evaluate([
        'version' => 1, 'formulas' => ['x' => $formula],
        'inputs' => ['holidays' => ['type' => 'range', 'rows' => array_fill(0, 20, [46307])]],
    ])->toArray();
    expect($out)->toMatchArray(['ok' => false, 'code' => 'FORMULA_LIMIT_STEPS', 'limit' => $steps])
        ->and($out)->not->toHaveKey('results');
})->with([['=NETWORKDAYS(1,1E12)', 50], ['=WORKDAY(46322,1E12)', 50], ['=WORKDAY(46322,1,holidays)', 10], ['=WORKDAY(46322,1)', 5], ['=NETWORKDAYS(46322,46323)', 5]]);
