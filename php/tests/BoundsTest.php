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
