<?php

declare(strict_types=1);

namespace FancyFormula\Eval\Library;

use FancyFormula\Decimal;
use FancyFormula\Eval\Criteria;
use FancyFormula\Value\Blank;
use FancyFormula\Value\ErrorValue;
use FancyFormula\Value\Matrix;
use FancyFormula\Value\Values;

/** Scalar text functions. All growing output is checked against the shared budget. */
trait TextMore
{
    /** REPT's captured spreadsheet rule, distinct from the host's tighter budget. */
    private const int REPT_TEXT_CEILING = 50_000;

    private function textJoin(array $a): string|ErrorValue
    {
        $delimiter = Values::toText($this->scalar($a[0] ?? Blank::get()));
        $ignore = Values::toBool($this->scalar($a[1] ?? Blank::get()));
        if ($delimiter instanceof ErrorValue) {
            return $delimiter;
        }
        if ($ignore instanceof ErrorValue) {
            return $ignore;
        }
        $out = '';
        $length = 0;
        $joined = false;
        $separator = Values::length($delimiter);
        foreach (array_slice($a, 2) as $arg) {
            foreach ($arg instanceof Matrix ? $arg->cells() : [$arg ?? Blank::get()] as $value) {
                $this->budget()->step();
                $text = Values::toText($value);
                if ($text instanceof ErrorValue) {
                    return $text;
                }
                if ($ignore && $text === '') {
                    continue;
                }
                $length += Values::length($text) + ($joined ? $separator : 0);
                $this->budget()->text($length);
                $out .= ($joined ? $delimiter : '').$text;
                $joined = true;
            }
        }

        return $out;
    }

    private function textRepeat(array $a): string|ErrorValue
    {
        $text = Values::toText($this->scalar($a[0] ?? Blank::get()));
        $count = Values::toNumber($this->scalar($a[1] ?? Blank::get()));
        if ($text instanceof ErrorValue) {
            return $text;
        }
        if ($count instanceof ErrorValue) {
            return $count;
        }
        if ($count < 0) {
            return ErrorValue::value('REPT requires a non-negative count.');
        }
        $count = floor($count);
        $unit = Values::length($text);
        if ($unit === 0 || $count == 0) {
            return '';
        }
        // Divide first: neither an integer cast nor the product may overflow.
        if ($count > intdiv(self::REPT_TEXT_CEILING, $unit)) {
            return ErrorValue::value('REPT cannot produce more than 50000 UTF-16 units.');
        }
        $length = $unit * (int) $count;
        $this->budget()->text($length);
        $this->budget()->step($length);

        return str_repeat($text, (int) $count);
    }

    private function textSlice(array $a, string $kind): string|ErrorValue
    {
        $text = Values::toText($this->scalar($a[0] ?? Blank::get()));
        $position = Values::toNumber($this->scalar($a[1] ?? 1.0));
        $count = $kind === 'MID' ? Values::toNumber($this->scalar($a[2] ?? Blank::get())) : $position;
        foreach ([$text, $position, $count] as $value) {
            if ($value instanceof ErrorValue) {
                return $value;
            }
        }
        if ($kind === 'MID' && $position < 1) {
            return ErrorValue::num('MID requires a positive starting position.');
        }
        if ($count < 0) {
            return ErrorValue::value('A text slice requires a non-negative count.');
        }
        $length = Values::length($text);
        $take = (int) min(floor($count), $length);
        $from = match ($kind) {
            'LEFT' => 0,
            'RIGHT' => $length - $take,
            default => (int) min(floor($position) - 1, $length),
        };
        $this->budget()->step($length);

        return self::sliceUtf16($text, $from, $take);
    }

    private static function sliceUtf16(string $text, int $from, int $count): string
    {
        $bytes = substr(mb_convert_encoding($text, 'UTF-16LE', 'UTF-8'), $from * 2, $count * 2);
        if ($bytes === '') {
            return '';
        }
        $first = ord($bytes[0]) + ord($bytes[1]) * 256;
        if ($first >= 0xDC00 && $first <= 0xDFFF) {
            $bytes = "?\0".substr($bytes, 2);
        }
        $last = strlen($bytes) - 2;
        $unit = ord($bytes[$last]) + ord($bytes[$last + 1]) * 256;
        if ($unit >= 0xD800 && $unit <= 0xDBFF) {
            $bytes = substr($bytes, 0, $last)."?\0";
        }

        return mb_convert_encoding($bytes, 'UTF-8', 'UTF-16LE');
    }

    private function textCase(array $a, string $kind): string|ErrorValue
    {
        $text = Values::toText($this->scalar($a[0] ?? Blank::get()));
        if ($text instanceof ErrorValue) {
            return $text;
        }
        $out = match ($kind) {
            'UPPER' => mb_strtoupper($text, 'UTF-8'),
            'LOWER' => mb_strtolower($text, 'UTF-8'),
            'TRIM' => preg_replace('/[ \t\r\n\v\f]+/', ' ', trim($text)),
            default => preg_replace_callback('/(^|[^\p{L}])(\p{L})/u', static fn (array $m): string => $m[1].mb_strtoupper($m[2], 'UTF-8'), mb_strtolower($text, 'UTF-8')),
        };
        $this->budget()->text(Values::length($out));
        $this->budget()->step(Values::length($text));

        return $out;
    }

    private function textSubstitute(array $a): string|ErrorValue
    {
        $strings = [];
        foreach (array_slice($a, 0, 3) as $arg) {
            $value = Values::toText($this->scalar($arg ?? Blank::get()));
            if ($value instanceof ErrorValue) {
                return $value;
            }
            $strings[] = $value;
        }
        [$source, $old, $new] = $strings;
        $wanted = Values::toNumber($this->scalar($a[3] ?? 0.0));
        if ($wanted instanceof ErrorValue) {
            return $wanted;
        }
        if ($wanted < 0) {
            return ErrorValue::value('SUBSTITUTE requires a non-negative occurrence.');
        }
        $wanted = floor($wanted);
        if ($old === '') {
            return $source;
        }
        $count = 0;
        $offset = 0;
        $selected = null;
        while (($at = strpos($source, $old, $offset)) !== false) {
            $this->budget()->step();
            $count++;
            if ($count == $wanted) {
                $selected = $at;
            }
            $offset = $at + strlen($old);
        }
        $changes = $wanted == 0 ? $count : ($selected === null ? 0 : 1);
        $length = Values::length($source) + $changes * (Values::length($new) - Values::length($old));
        $this->budget()->text($length);
        if ($wanted == 0) {
            return str_replace($old, $new, $source);
        }

        return $selected === null ? $source : substr($source, 0, $selected).$new.substr($source, $selected + strlen($old));
    }

    private function textExact(array $a): bool|ErrorValue
    {
        $left = Values::toText($this->scalar($a[0] ?? Blank::get()));
        $right = Values::toText($this->scalar($a[1] ?? Blank::get()));

        return $left instanceof ErrorValue ? $left : ($right instanceof ErrorValue ? $right : $left === $right);
    }

    private function textCharacter(array $a): string|ErrorValue
    {
        $code = Values::toNumber($this->scalar($a[0] ?? Blank::get()));
        if ($code instanceof ErrorValue) {
            return $code;
        }
        $code = floor($code);
        if ($code < 0 || $code > 0x10FFFF || ($code >= 0xD800 && $code <= 0xDFFF)) {
            return ErrorValue::value('CHAR requires a Unicode scalar value.');
        }
        $text = mb_chr((int) $code, 'UTF-8');
        $this->budget()->text(Values::length($text));

        return $text;
    }

    private function textFixed(array $a, bool $dollar): string|ErrorValue
    {
        $x = Values::toNumber($this->scalar($a[0] ?? Blank::get()));
        $places = Values::toNumber($this->scalar($a[1] ?? 2.0));
        $plain = $dollar ? false : Values::toBool($this->scalar($a[2] ?? false));
        foreach ([$x, $places, $plain] as $value) {
            if ($value instanceof ErrorValue) {
                return $value;
            }
        }
        $places = $places < 0 ? ceil($places) : floor($places);
        if ($places > 0) {
            $this->budget()->text($places + 2);
        }
        // A finite double has no digit farther left than decimal position 309.
        $rounded = $places < -309 ? 0.0 : Decimal::round($x, (int) $places);
        if (! is_finite($rounded)) {
            return ErrorValue::num('The number is too large to format.');
        }
        [$sign, $digits, $exponent] = Decimal::digits($rounded);
        $before = $rounded == 0.0 ? 1 : $exponent + 1;
        $precision = (int) max(0, $places);
        $wholeLength = max(1, $before);
        $length = $wholeLength + ($precision > 0 ? 1 + $precision : 0)
            + ($plain ? 0 : intdiv($wholeLength - 1, 3)) + ($sign < 0 ? 1 : 0) + ($dollar ? 1 : 0);
        $this->budget()->text($length);
        $whole = $before <= 0 ? '0' : substr(str_pad($digits, $before, '0'), 0, $before);
        $fraction = $before < 0 ? str_repeat('0', -$before).$digits : substr($digits, $before);
        $fraction = substr(str_pad($fraction, $precision, '0'), 0, $precision);
        if (! $plain) {
            $whole = strrev(implode(',', str_split(strrev($whole), 3)));
        }

        return ($sign < 0 ? '-' : '').($dollar ? '$' : '').$whole.($precision > 0 ? '.'.$fraction : '');
    }

    private function textFind(array $a, bool $search): float|ErrorValue
    {
        $needle = Values::toText($this->scalar($a[0] ?? Blank::get()));
        $text = Values::toText($this->scalar($a[1] ?? Blank::get()));
        $start = Values::toNumber($this->scalar($a[2] ?? 1.0));
        foreach ([$needle, $text, $start] as $value) {
            if ($value instanceof ErrorValue) {
                return $value;
            }
        }
        $size = Values::length($text);
        if ($start < 1 || $start > $size + 1) {
            return ErrorValue::value('The text search starts outside the text.');
        }
        $from = (int) floor($start) - 1;
        if (! $search) {
            $this->budget()->step($size + Values::length($needle));
            $hay = mb_convert_encoding($text, 'UTF-16LE', 'UTF-8');
            $key = mb_convert_encoding($needle, 'UTF-16LE', 'UTF-8');
            $at = strpos($hay, $key, $from * 2);
            while ($at !== false && $at % 2 !== 0) {
                $at = strpos($hay, $key, $at + 1);
            }

            return $at === false ? ErrorValue::value('The search text was not found.') : (float) (intdiv($at, 2) + 1);
        }
        $units = array_values(unpack('v*', mb_convert_encoding($needle, 'UTF-16LE', 'UTF-8')));
        $hay = array_values(unpack('v*', mb_convert_encoding($text, 'UTF-16LE', 'UTF-8')));
        $pattern = [];
        for ($i = 0; $i < count($units); $i++) {
            $unit = $units[$i];
            if ($unit === 126 && in_array($units[$i + 1] ?? null, [42, 63, 126], true)) {
                $pattern[] = ['literal', $units[++$i]];
            } else {
                $pattern[] = [$unit === 42 ? 'star' : ($unit === 63 ? 'one' : 'literal'), $unit];
            }
        }
        for ($begin = $from; $begin <= $size; $begin++) {
            $this->budget()->step();
            $g = 0;
            $t = $begin;
            $star = -1;
            $resume = $begin;
            while ($t < $size && $g < count($pattern)) {
                $this->budget()->step();
                [$kind, $unit] = $pattern[$g];
                if ($kind === 'star') {
                    $star = $g++;
                    $resume = $t;
                } elseif ($kind === 'one' || self::sameTextUnit($unit, $hay[$t])) {
                    $g++;
                    $t++;
                } elseif ($star >= 0) {
                    $g = $star + 1;
                    $t = ++$resume;
                } else {
                    break;
                }
            }
            while (($pattern[$g][0] ?? null) === 'star') {
                $this->budget()->step();
                $g++;
            }
            if ($g === count($pattern)) {
                return (float) ($begin + 1);
            }
        }

        return ErrorValue::value('The search text was not found.');
    }

    private static function sameTextUnit(int $left, int $right): bool
    {
        if ($left === $right) {
            return true;
        }
        if (($left >= 0xD800 && $left <= 0xDFFF) || ($right >= 0xD800 && $right <= 0xDFFF)) {
            return false;
        }

        return Criteria::sameLetter(mb_chr($left, 'UTF-8'), mb_chr($right, 'UTF-8'));
    }
}
