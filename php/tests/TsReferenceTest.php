<?php

declare(strict_types=1);

require_once dirname(__DIR__, 2).'/scripts/build-ts-reference.php';

/*
 * tests/fixtures/php-reference.json is what this leg answers, and the TypeScript
 * leg is held to it byte for byte. If this leg changes and the file does not,
 * the TypeScript leg goes on asserting yesterday's answers and stays green.
 */
test('the TypeScript leg\'s reference file is exactly what this leg answers today', function (): void {
    $committed = (string) file_get_contents(dirname(__DIR__, 2).'/tests/fixtures/php-reference.json');

    expect(hash('sha256', TsReference::json()))->toBe(
        hash('sha256', $committed),
        'Run php scripts/build-ts-reference.php, then npm test, and commit both.',
    );
});

/*
 * strcmp() returns whatever the C library's memcmp() returns: -1/1 on Windows,
 * the byte difference (32, -98, ...) on Linux. A raw value made the file differ
 * by platform, so it records the sign, which is all the TypeScript leg reads.
 */
test('the reference records the sign of a byte comparison, never a platform\'s magnitude', function (): void {
    $orders = array_unique(array_map(static fn (array $pair): int => $pair[3], TsReference::build()['textPairs']['pairs']));
    sort($orders);

    expect($orders)->toBe([-1, 0, 1]);
});
