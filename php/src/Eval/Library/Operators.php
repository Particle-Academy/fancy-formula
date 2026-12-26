<?php

declare(strict_types=1);

namespace FancyFormula\Eval\Library;

use FancyFormula\Value\ErrorValue;
use FancyFormula\Value\Values;

/** Named operators use the same arithmetic and comparisons as expression operators. */
trait Operators
{
    private function between(array $a): bool|ErrorValue
    {
        $x = $this->number($a[0]);
        $low = $x instanceof ErrorValue ? $x : $this->number($a[1]);
        $high = $low instanceof ErrorValue ? $low : $this->number($a[2]);
        if ($x instanceof ErrorValue || $low instanceof ErrorValue || $high instanceof ErrorValue) {
            return $x instanceof ErrorValue ? $x : ($low instanceof ErrorValue ? $low : $high);
        }
        $includeLow = isset($a[3]) ? Values::toBool($this->scalar($a[3])) : true;
        $includeHigh = isset($a[4]) ? Values::toBool($this->scalar($a[4])) : true;
        if ($includeLow instanceof ErrorValue || $includeHigh instanceof ErrorValue) {
            return $includeLow instanceof ErrorValue ? $includeLow : $includeHigh;
        }
        $left = Values::compareNumbers($x, $low);
        $right = Values::compareNumbers($x, $high);

        return ($includeLow ? $left >= 0 : $left > 0) && ($includeHigh ? $right <= 0 : $right < 0);
    }

    /** HYPERLINK is label text, with no provider, network call or active link. */
    private function hyperlink(array $a): string|ErrorValue
    {
        $url = $this->scalar($a[0]);
        if ($url instanceof ErrorValue) {
            return $url;
        }
        $label = Values::toText($this->scalar($a[1] ?? $a[0]));
        if (! $label instanceof ErrorValue) {
            $this->budget()->text(Values::length($label));
        }

        return $label;
    }
}
