<?php

declare(strict_types=1);

namespace FancyFormula\Eval\Library;

use FancyFormula\Dates;
use FancyFormula\Value\Blank;
use FancyFormula\Value\ErrorValue;
use FancyFormula\Value\Values;

/** Locale-independent calendar functions and budgeted working-day traversal. */
trait Calendar
{
    private const array CALENDAR_MONTHS = [
        'january', 'february', 'march', 'april', 'may', 'june',
        'july', 'august', 'september', 'october', 'november', 'december',
    ];

    private function parseDateText(string $text): float|ErrorValue
    {
        $text = trim($text, " \t");
        if (preg_match('/^([0-9]{4})-([0-9]{1,2})-([0-9]{1,2})$/D', $text, $m)) {
            [$year, $month, $day] = [(int) $m[1], (int) $m[2], (int) $m[3]];
        } elseif (preg_match('/^([0-9]{1,2})\/([0-9]{1,2})\/([0-9]{2}|[0-9]{4})$/D', $text, $m)) {
            [$year, $month, $day] = [(int) $m[3], (int) $m[1], (int) $m[2]];
            if (strlen($m[3]) === 2) {
                $year += $year < 30 ? 2000 : 1900;
            }
        } elseif (preg_match('/^([A-Za-z]+) ([0-9]{1,2}), ([0-9]{4})$/D', $text, $m)) {
            $word = strtolower($m[1]);
            $month = 0;
            foreach (self::CALENDAR_MONTHS as $index => $name) {
                if ($word === $name || $word === substr($name, 0, 3)) {
                    $month = $index + 1;
                    break;
                }
            }
            [$year, $day] = [(int) $m[3], (int) $m[2]];
        } else {
            return ErrorValue::value('The text is not a supported calendar date.');
        }
        if ($year < 1 || $year > 9999 || $month < 1 || $month > 12 || $day < 1 || $day > Dates::daysInMonth($year, $month)) {
            return ErrorValue::value('The text is not a supported calendar date.');
        }

        return (float) Dates::serial($year, $month, $day);
    }

    private function dateValue(array $a): float|ErrorValue
    {
        $value = $this->scalar($a[0]);
        if ($value instanceof ErrorValue) {
            return $value;
        }

        return is_string($value) ? $this->parseDateText($value) : ErrorValue::value('DATEVALUE needs date text.');
    }

    /** Whole nonnegative days, inside the evaluator's exact integer-argument domain. */
    private function calendarDay(mixed $arg): int|ErrorValue
    {
        $value = $this->scalar($arg);
        $n = is_string($value) ? $this->parseDateText($value) : Values::toNumber($value ?? Blank::get());
        if ($n instanceof ErrorValue) {
            return $n;
        }
        if ($n < 0 || $n > 1e15) {
            return ErrorValue::num('The date is out of range.');
        }

        return (int) floor($n);
    }

    private function days(array $a): float|ErrorValue
    {
        $end = $this->calendarDay($a[0]);
        $start = $end instanceof ErrorValue ? $end : $this->calendarDay($a[1]);

        return $end instanceof ErrorValue ? $end : ($start instanceof ErrorValue ? $start : (float) ($end - $start));
    }

    private function dateDif(array $a): float|ErrorValue
    {
        $start = $this->calendarDay($a[0]);
        $end = $start instanceof ErrorValue ? $start : $this->calendarDay($a[1]);
        if ($start instanceof ErrorValue || $end instanceof ErrorValue) {
            return $start instanceof ErrorValue ? $start : $end;
        }
        $unit = Values::toText($this->scalar($a[2]));
        if ($unit instanceof ErrorValue) {
            return $unit;
        }
        $unit = strtoupper($unit);
        if ($end < $start || ! in_array($unit, ['Y', 'M', 'D', 'MD', 'YM', 'YD'], true)) {
            return ErrorValue::num('DATEDIF needs ordered dates and a supported unit.');
        }
        [$sy, $sm, $sd] = Dates::civil($start);
        [$ey, $em, $ed] = Dates::civil($end);
        $months = ($ey - $sy) * 12 + $em - $sm - ($ed < $sd ? 1 : 0);
        if ($unit === 'YD') {
            $anniversary = Dates::fromParts($sy, $em, $ed);
            if ($anniversary < $start) {
                $anniversary = Dates::fromParts($sy + 1, $em, $ed);
            }

            return (float) ($anniversary - $start);
        }
        if ($unit === 'MD') {
            $borrow = $em === 1 ? Dates::daysInMonth($ey - 1, 12) : Dates::daysInMonth($ey, $em - 1);

            return (float) ($ed - $sd + ($ed < $sd ? $borrow : 0));
        }

        return match ($unit) {
            'Y' => (float) intdiv($months, 12),
            'M' => (float) $months,
            'YM' => (float) ($months % 12),
            default => (float) ($end - $start),
        };
    }

    /** Monday=0 through Sunday=6. The serial epoch is Saturday. */
    private static function weekIndex(int $day): int
    {
        return ($day + 5) % 7;
    }

    private function weekday(array $a): float|ErrorValue
    {
        $day = $this->calendarDay($a[0]);
        $type = $day instanceof ErrorValue ? $day : $this->integer($a[1] ?? null, 1.0);
        if ($day instanceof ErrorValue || $type instanceof ErrorValue) {
            return $day instanceof ErrorValue ? $day : $type;
        }
        $index = self::weekIndex($day);
        if ($type === 1) {
            return (float) (($index + 1) % 7 + 1);
        }
        if ($type === 2 || $type === 3) {
            return (float) ($index + ($type === 2 ? 1 : 0));
        }
        if ($type >= 11 && $type <= 17) {
            return (float) (($index - (int) $type + 18) % 7 + 1);
        }

        return ErrorValue::num('WEEKDAY has an unsupported return type.');
    }

    /** @return array<int, true>|ErrorValue */
    private function holidayDays(mixed $arg): array|ErrorValue
    {
        $days = [];
        foreach ($this->asMatrix($arg)->rows as $row) {
            foreach ($row as $value) {
                $this->budget()->step();
                if ($value instanceof Blank) {
                    continue;
                }
                $day = $this->calendarDay($value);
                if ($day instanceof ErrorValue) {
                    return $day;
                }
                $days[$day] = true;
            }
        }

        return $days;
    }

    private function networkDays(array $a): float|ErrorValue
    {
        $start = $this->calendarDay($a[0]);
        $end = $start instanceof ErrorValue ? $start : $this->calendarDay($a[1]);
        if ($start instanceof ErrorValue || $end instanceof ErrorValue) {
            return $start instanceof ErrorValue ? $start : $end;
        }
        $holidays = $this->holidayDays($a[2] ?? null);
        if ($holidays instanceof ErrorValue) {
            return $holidays;
        }
        $this->budget()->step(abs($end - $start) + 1);
        $count = 0;
        for ($day = min($start, $end), $last = max($start, $end); $day <= $last; $day++) {
            if (($day & 1023) === 0) {
                $this->budget()->checkTime();
            }
            if (self::weekIndex($day) < 5 && ! isset($holidays[$day])) {
                $count++;
            }
        }

        return (float) ($end < $start ? -$count : $count);
    }

    private function workday(array $a): float|ErrorValue
    {
        $day = $this->calendarDay($a[0]);
        $count = $day instanceof ErrorValue ? $day : $this->integer($a[1]);
        if ($day instanceof ErrorValue || $count instanceof ErrorValue) {
            return $day instanceof ErrorValue ? $day : $count;
        }
        $holidays = $this->holidayDays($a[2] ?? null);
        if ($holidays instanceof ErrorValue) {
            return $holidays;
        }
        $remaining = (int) abs($count);
        $this->budget()->step($remaining);
        $direction = $count < 0 ? -1 : 1;
        while ($remaining > 0) {
            $this->budget()->step();
            $day += $direction;
            if ($day < 0 || $day > 1e15) {
                return ErrorValue::num('The date is out of range.');
            }
            if (self::weekIndex($day) < 5 && ! isset($holidays[$day])) {
                $remaining--;
            }
        }

        return (float) $day;
    }
}
