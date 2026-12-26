<?php

declare(strict_types=1);

namespace FancyFormula\Eval\Library;

use FancyFormula\Value\ErrorValue;
use FancyFormula\Value\Matrix;

/** Information functions inspect values, including errors, without coercing their kind. */
trait Information
{
    private const array ERROR_TYPE_CODES = [
        '#NULL!' => 1, '#DIV/0!' => 2, '#VALUE!' => 3, '#REF!' => 4,
        '#NAME?' => 5, '#NUM!' => 6, '#N/A' => 7, '#ERROR!' => 8,
    ];

    private function informationType(mixed $value, array $node): float
    {
        while ($node['type'] === 'paren') {
            $node = $node['expr'];
        }
        if ($value instanceof Matrix && ($value->height() > 1 || $value->width() > 1 || $node['type'] === 'array')) {
            return 64.0;
        }
        $value = $this->scalar($value);

        return match (true) {
            $value instanceof ErrorValue => 16.0,
            is_string($value) => 2.0,
            is_bool($value) => 4.0,
            default => 1.0,
        };
    }

    private function informationErrorType(mixed $value): float|ErrorValue
    {
        $value = $this->scalar($value);
        if ($value instanceof ErrorValue && isset(self::ERROR_TYPE_CODES[$value->code])) {
            return (float) self::ERROR_TYPE_CODES[$value->code];
        }

        return ErrorValue::na('ERROR.TYPE requires an error value.');
    }
}
