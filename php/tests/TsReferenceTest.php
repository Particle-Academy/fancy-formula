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
