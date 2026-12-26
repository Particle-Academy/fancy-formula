<?php

declare(strict_types=1);

namespace FancyFormula\Eval\Library;

use FancyFormula\Dates;
use FancyFormula\Decimal;
use FancyFormula\Value\Blank;
use FancyFormula\Value\ErrorValue;
use FancyFormula\Value\Matrix;
use FancyFormula\Value\Values;

/**
 * Text (CONCATENATE, CONCAT, LEN, TEXT) and date (DATE, YEAR, MONTH, DAY,
 * EDATE, EOMONTH, TODAY, NOW) functions of slice 1.
 */
trait TextDate
{
    /**
     * CONCATENATE joins every argument; a range argument contributes every
     * cell, row-major (Sheets' documented behaviour; E-0301 is the capture row,
     * filed under H-11). The first error wins (H-20).
     */
    private function concatenate(array $args): string|ErrorValue
    {
        $out = '';
        foreach ($args as $arg) {
            $values = $arg instanceof Matrix ? $arg->cells() : [$arg ?? Blank::get()];
            foreach ($values as $v) {
                $t = Values::toText($v);
                if ($t instanceof ErrorValue) {
                    return $t;
                }
                $out .= $t;
            }
            $this->budget()->text(Values::length($out));
        }

        return $out;
    }

    /** LEN in UTF-16 code units (HYPOTHESIS H-15). */
    private function len(array $a): float|ErrorValue
    {
        $t = Values::toText($this->scalar($a[0] ?? Blank::get()));

        return $t instanceof ErrorValue ? $t : (float) Values::length($t);
    }

    /**
     * TEXT(value, format) for number, percent, date and time format codes.
     * Unsupported codes return #VALUE!, never a guessed format. Numeric
     * rounding is the decimal-string algorithm (H-05).
     * A format code read from an input is interpreted: it is a closed grammar.
     */
    private function text(array $a): string|ErrorValue
    {
        $value = $this->scalar($a[0] ?? Blank::get());
        $format = Values::toText($this->scalar($a[1] ?? Blank::get()));
        if ($value instanceof ErrorValue) {
            return $value;
        }
        if ($format instanceof ErrorValue) {
            return $format;
        }
        $x = Values::toNumber($value);
        if ($x instanceof ErrorValue) {
            return is_string($value) ? $value : $x;
        }
        $out = self::numberFormat($x, $format);
        if ($out === null) {
            $out = $this->textDateFormat($x, $format);
        }
        if ($out instanceof ErrorValue) {
            return $out;
        }
        if ($out === null) {
            return ErrorValue::value("The format \"{$format}\" is not a number or percent format; other TEXT formats arrive in a later slice.");
        }
        $this->budget()->text(Values::length($out));

        return $out;
    }

    /** Date/time TEXT codes use the same serial calendar, including negative days. */
    private function textDateFormat(float $value, string $format): string|ErrorValue|null
    {
        $sections = self::sections($format);
        if ($sections === null) {
            return null;
        }
        $section = $sections[$value < 0 && count($sections) > 1 ? 1 : ($value == 0 && count($sections) > 2 ? 2 : 0)];
        $unquoted = preg_replace('/"[^"]*"|\\\\./u', '', $section);
        if (preg_match('/[ymdhs]/i', $unquoted) !== 1) {
            return null;
        }
        $day = floor($value);
        if ($day >= (float) PHP_INT_MAX || $day < (float) PHP_INT_MIN) {
            return ErrorValue::num('The date is out of range.');
        }
        $seconds = (int) floor(($value - $day) * 86400 + 0.5);
        if ($seconds === 86400) {
            $day++;
            $seconds = 0;
        }
        $parts = Dates::civilInRange((int) $day);
        if ($parts === null) {
            return ErrorValue::num('The date is out of range.');
        }
        [$year, $month, $date] = $parts;
        $week = (((int) $day + 6) % 7 + 7) % 7;
        $months = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
        $weekdays = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
        preg_match_all('/"[^"]*"|\\\\.|AM\/PM|y+|m+|d+|h+|s+|./iu', $section, $matches);
        $tokens = $matches[0];
        $twelve = preg_match('/AM\/PM/i', $unquoted) === 1;
        $last = '';
        $out = '';
        foreach ($tokens as $i => $token) {
            $this->budget()->step();
            $lower = strtolower($token);
            $n = strlen($token);
            if ($token[0] === '"') {
                $piece = substr($token, 1, -1);
            } elseif ($token[0] === '\\') {
                $piece = substr($token, 1);
            } elseif ($lower === 'am/pm') {
                $piece = $seconds < 43200 ? 'AM' : 'PM';
            } elseif (preg_match('/^[ymdhs]+$/', $lower) === 1) {
                $field = $lower[0];
                $next = '';
                for ($j = $i + 1; $j < count($tokens); $j++) {
                    if (preg_match('/^[ymdhs]+$/i', $tokens[$j]) === 1) {
                        $next = strtolower($tokens[$j][0]);
                        break;
                    }
                }
                $minute = $field === 'm' && $n < 3 && ($last === 'h' || $next === 's');
                $hour = intdiv($seconds, 3600);
                $piece = match ($field) {
                    'y' => $n <= 2 ? str_pad((string) (($year % 100 + 100) % 100), 2, '0', STR_PAD_LEFT) : str_pad((string) $year, $n, '0', STR_PAD_LEFT),
                    'm' => $minute ? (string) intdiv($seconds % 3600, 60) : ($n >= 3 ? ($n === 3 ? substr($months[$month - 1], 0, 3) : ($n === 5 ? $months[$month - 1][0] : $months[$month - 1])) : (string) $month),
                    'd' => $n >= 3 ? ($n === 3 ? substr($weekdays[$week], 0, 3) : $weekdays[$week]) : (string) $date,
                    'h' => (string) ($twelve ? (($hour + 11) % 12 + 1) : $hour),
                    default => (string) ($seconds % 60),
                };
                if ($n === 2 && $field !== 'y') {
                    $piece = str_pad($piece, 2, '0', STR_PAD_LEFT);
                }
                $last = $field;
            } elseif (preg_match('/[a-zA-Z\[\]@?*_]/', $token) === 1) {
                return null;
            } else {
                $piece = $token;
            }
            $this->budget()->text(Values::length($out) + Values::length($piece));
            $out .= $piece;
        }

        return $out;
    }

    /**
     * Render a number with a number/percent format code, or null when
     * unsupported; #NUM! when the number scaled for the code is infinite.
     */
    public static function numberFormat(float $x, string $format): string|ErrorValue|null
    {
        if (strcasecmp($format, 'General') === 0 || $format === '') {
            return Decimal::general($x);
        }
        $sections = self::sections($format);
        if ($sections === null) {
            return null;
        }
        $explicitSign = false;
        if ($x < 0 && count($sections) >= 2) {
            $section = $sections[1];
            $x = -$x;
            $explicitSign = true;
        } elseif ($x == 0.0 && count($sections) >= 3) {
            $section = $sections[2];
        } else {
            $section = $sections[0];
        }

        $parsed = self::parseSection($section);
        if ($parsed === null) {
            return null;
        }
        [$prefix, $intPattern, $fracPattern, $suffix, $percents, $grouping] = $parsed;
        if ($intPattern === '' && $fracPattern === '' && $percents === 0) {
            return $prefix.$suffix;
        }

        $value = abs($x) * (100 ** $percents);
        $decimals = strlen($fracPattern);
        // `%` multiplies by 100 (1.5E+308 * 100 is INF), and rounding the
        // largest double to 15 digits passes it: neither has digits to print.
        $rounded = is_finite($value) ? Decimal::round($value, $decimals, Decimal::HALF) : INF;
        if (! is_finite($rounded)) {
            return ErrorValue::num('The number is too large to format.');
        }
        // sprintf() prints at most 53 decimals (and says so in a notice); ask for no more.
        $shown = min($decimals, 53);
        $text = $shown > 0 ? sprintf('%.'.$shown.'F', $rounded) : sprintf('%.0F', $rounded);
        [$int, $frac] = array_pad(explode('.', $text, 2), 2, '');

        $minInt = substr_count($intPattern, '0');
        $int = ltrim($int, '0');
        if (strlen($int) < $minInt) {
            $int = str_pad($int, $minInt, '0', STR_PAD_LEFT);
        }
        if ($grouping && $int !== '') {
            $int = strrev(implode(',', str_split(strrev($int), 3)));
        }
        $minFrac = strlen(rtrim($fracPattern, '#'));
        while (strlen($frac) > $minFrac && str_ends_with($frac, '0')) {
            $frac = substr($frac, 0, -1);
        }
        $number = $int.($fracPattern !== '' && ($frac !== '' || str_contains($section, '.')) ? '.'.$frac : '');
        $negative = $x < 0 && ! $explicitSign && $rounded != 0.0;

        return ($negative ? '-' : '').$prefix.$number.$suffix;
    }

    /** @return list<string>|null */
    private static function sections(string $format): ?array
    {
        $sections = [''];
        $len = strlen($format);
        for ($i = 0; $i < $len; $i++) {
            $ch = $format[$i];
            if ($ch === '"') {
                $end = strpos($format, '"', $i + 1);
                if ($end === false) {
                    return null;
                }
                $sections[count($sections) - 1] .= substr($format, $i, $end - $i + 1);
                $i = $end;
            } elseif ($ch === '\\' && $i + 1 < $len) {
                $sections[count($sections) - 1] .= substr($format, $i, 2);
                $i++;
            } elseif ($ch === ';') {
                $sections[] = '';
            } else {
                $sections[count($sections) - 1] .= $ch;
            }
        }

        return count($sections) > 4 ? null : $sections;
    }

    /**
     * [prefix, integer placeholders, fraction placeholders, suffix, percent
     * count, grouping]; null for a code outside number and percent formats.
     *
     * @return array{0: string, 1: string, 2: string, 3: string, 4: int, 5: bool}|null
     */
    private static function parseSection(string $section): ?array
    {
        $prefix = '';
        $suffix = '';
        $int = '';
        $frac = '';
        $percents = 0;
        $grouping = false;
        $inFraction = false;
        $seenDigit = false;
        $len = strlen($section);
        for ($i = 0; $i < $len; $i++) {
            $ch = $section[$i];
            $literal = null;
            if ($ch === '"') {
                $end = strpos($section, '"', $i + 1);
                $literal = substr($section, $i + 1, $end - $i - 1);
                $i = $end;
            } elseif ($ch === '\\') {
                $literal = $section[++$i] ?? '';
            } elseif ($ch === '0' || $ch === '#') {
                if ($inFraction) {
                    $frac .= $ch;
                } else {
                    $int .= $ch;
                }
                $seenDigit = true;

                continue;
            } elseif ($ch === '.') {
                if ($inFraction) {
                    return null;
                }
                $inFraction = true;
                $seenDigit = true;

                continue;
            } elseif ($ch === ',') {
                if ($seenDigit && ! $inFraction) {
                    $grouping = true;
                }

                continue;
            } elseif ($ch === '%') {
                $percents++;
                $literal = '%';
            } elseif (ctype_alpha($ch) || $ch === '@' || $ch === '?' || $ch === '*' || $ch === '_' || $ch === '[') {
                // Dates, times, text, padding and conditions: a later slice.
                return null;
            } else {
                $literal = $ch;
            }
            if ($seenDigit) {
                $suffix .= $literal;
            } else {
                $prefix .= $literal;
            }
        }

        return [$prefix, $int, $frac, $suffix, $percents, $grouping];
    }

    // ------------------------------------------------------------------ dates

    /**
     * DATE(y, m, d): arguments truncated; a year in 0..1899 has 1900 added; a
     * year below 0 or from 10000 is #NUM! (HYPOTHESIS H-08); month and day
     * overflow roll over; no 1900 leap-year bug (HYPOTHESIS H-06).
     */
    private function date(array $a): float|ErrorValue
    {
        $parts = [];
        foreach ([0, 1, 2] as $k) {
            $x = $this->integer($a[$k] ?? null);
            if ($x instanceof ErrorValue) {
                return $x;
            }
            $parts[] = $x;
        }
        [$y, $m, $d] = $parts;
        if ($y < 0 || $y >= 10000) {
            return ErrorValue::num("DATE year {$y} is outside 0..9999.");
        }
        if ($y < 1900) {
            $y += 1900;
        }
        $serial = Dates::fromParts($y, $m, $d);
        if ($serial < 0) {
            return ErrorValue::num('DATE is before 1899-12-30.');
        }

        return (float) $serial;
    }

    /** YEAR / MONTH / DAY of a serial. A negative serial is #NUM! (HYPOTHESIS H-07). */
    private function datePart(array $a, int $part): float|ErrorValue
    {
        $x = $this->number($a[0]);
        if ($x instanceof ErrorValue) {
            return $x;
        }
        if ($x < 0) {
            return ErrorValue::num('A date serial cannot be negative.');
        }

        $civil = Dates::civilInRange((int) floor($x));

        return $civil === null ? ErrorValue::num('The date is out of range.') : (float) $civil[$part];
    }

    /** EDATE / EOMONTH(start, months): the day clamps to the target month's end. */
    private function edate(array $a, bool $endOfMonth): float|ErrorValue
    {
        $start = $this->number($a[0]);
        if ($start instanceof ErrorValue) {
            return $start;
        }
        $months = $this->integer($a[1]);
        if ($months instanceof ErrorValue) {
            return $months;
        }
        if ($start < 0) {
            return ErrorValue::num('A date serial cannot be negative.');
        }
        $civil = Dates::civilInRange((int) floor($start));
        if ($civil === null) {
            return ErrorValue::num('The date is out of range.');
        }
        [$y, $m, $d] = $civil;
        // $months is at most 1e15 and $y at most ~2.5e16, so the index fits.
        $index = $y * 12 + ($m - 1) + $months;
        $y = intdiv($index - (($index % 12) + 12) % 12, 12);
        $m = (($index % 12) + 12) % 12 + 1;
        $last = Dates::daysInMonth($y, $m);
        $serial = Dates::serialInRange($y, $m, $endOfMonth ? $last : min($d, $last));
        if ($serial === null) {
            return ErrorValue::num('The date is out of range.');
        }
        if ($serial < 0) {
            return ErrorValue::num('The date is before 1899-12-30.');
        }

        return (float) $serial;
    }

    /** TODAY / NOW from the HOST clock; check() refuses them without one. */
    private function today(bool $withTime): float|ErrorValue
    {
        $serial = $this->clockSerial();
        if ($serial === null) {
            return ErrorValue::value('No host clock.');
        }
        $this->recorder()->clock = $this->clockText();

        return $withTime ? $serial : floor($serial);
    }
}
