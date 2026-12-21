<?php

declare(strict_types=1);

/* The inputs every random formula of build-ts-reference.php reads. */

return [
    'qty' => ['type' => 'number', 'value' => 120],
    'rate' => ['type' => 'percent', 'value' => '7.5%'],
    'price' => ['type' => 'money', 'value' => '950.10', 'currency' => 'USD'],
    'label' => ['type' => 'text', 'value' => 'Apple'],
    'flag' => ['type' => 'boolean', 'value' => true],
    'due' => ['type' => 'date', 'value' => '2026-10-27'],
    'missing' => ['type' => 'number'],
    'breaks' => ['type' => 'range', 'header' => true, 'rows' => [['min', 'price', 'name'], [1, 12.5, 'a'], [50, 11, 'b'], [100, 9.75, 'c'], [500, 8.4, 'd']]],
    'mixed' => ['type' => 'range', 'rows' => [[1, 'apple'], ['5', null], [true, 'Apple pie'], [-2.5, ['t' => 'error', 'v' => '#REF!']]]],
    'col' => ['type' => 'range', 'rows' => [[1], [2], [3], [5]]],
    'row' => ['type' => 'range', 'rows' => [['a', 'b', 'apple', 'z']]],
    'unsorted' => ['type' => 'range', 'rows' => [[30, 'x'], [10, 'y'], [50, 'z'], [20, 'w'], [40, 'v']]],
    'S!A1:C4' => ['type' => 'range', 'rows' => [[1, 'a', 0.1], [2, 'b', 0.2], [3, 'apple', null], [4, 'z', 'text']]],
];
