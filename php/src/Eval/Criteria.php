<?php

declare(strict_types=1);

namespace FancyFormula\Eval;

use Closure;
use FancyFormula\Value\Blank;
use FancyFormula\Value\ErrorValue;
use FancyFormula\Value\Values;

/**
 * A criteria string (SUMIF, COUNTIF, ...): the ONE place a string from an
 * input is interpreted (SPEC.md section 11.2), because that is Sheets
 * semantics. It is a closed grammar, an optional comparison operator and an
 * operand, with wildcards `* ? ~` on text equality. It has no reach into
 * references or functions: HYPOTHESIS H-28, `"=SUM(A1)"` means "equals the text
 * SUM(A1)".
 */
final readonly class Criteria
{
    /** Glob kinds: a literal code point, `?` (exactly one), `*` (any run). */
    private const int CHAR = 0;

    private const int ONE = 1;

    private const int MANY = 2;

    /** @param (Closure(string): bool)|null $pattern */
    private function __construct(
        public string $source,
        public string $op,
        public mixed $operand,
        public ?Closure $pattern,
    ) {}

    /**
     * From a criteria argument's scalar value. $checkTime is the budget's
     * clock, called while a wildcard matches.
     *
     * @param  (Closure(): void)|null  $checkTime
     */
    public static function from(mixed $value, ?Closure $checkTime = null): self|ErrorValue
    {
        if ($value instanceof ErrorValue) {
            return $value;
        }
        if (is_float($value)) {
            return new self(Values::toText($value), '=', $value, null);
        }
        if (is_bool($value)) {
            return new self($value ? 'TRUE' : 'FALSE', '=', $value, null);
        }
        if ($value instanceof Blank) {
            return new self('', '=', Blank::get(), null);
        }
        $text = (string) $value;
        $op = '=';
        $rest = $text;
        foreach (['>=', '<=', '<>', '=', '>', '<'] as $candidate) {
            if (str_starts_with($text, $candidate)) {
                $op = $candidate;
                $rest = substr($text, strlen($candidate));
                break;
            }
        }
        if ($rest === '') {
            return new self($text, $op, Blank::get(), null);
        }
        $number = Values::parseNumber($rest);
        if ($number !== null) {
            return new self($text, $op, $number, null);
        }
        $upper = strtoupper($rest);
        if ($upper === 'TRUE' || $upper === 'FALSE') {
            return new self($text, $op, $upper === 'TRUE', null);
        }
        $pattern = ($op === '=' || $op === '<>') ? self::wildcard($rest, $checkTime) : null;

        return new self($text, $op, $rest, $pattern);
    }

    /**
     * A test for a pattern with an unescaped `*` or `?`; null when there is none.
     *
     * Matched with two pointers over code points, not a regular expression:
     * `*a*a*a*b` over a long text backtracks until PCRE gives up, and a PCRE
     * failure reads as "no match". The TypeScript leg's `wildcard()` is the
     * same algorithm. The clock is still checked, since a long pattern over
     * long text is a lot of work even in a single pass.
     *
     * @param  (Closure(): void)|null  $checkTime
     * @return (Closure(string): bool)|null
     */
    public static function wildcard(string $text, ?Closure $checkTime = null): ?Closure
    {
        if (preg_match('/(?<!~)[*?]/', $text) !== 1) {
            return null;
        }
        $chars = self::codePoints($text) ?? [];
        $glob = [];
        $count = count($chars);
        for ($i = 0; $i < $count; $i++) {
            $c = $chars[$i];
            if ($c === '~' && in_array($chars[$i + 1] ?? null, ['*', '?', '~'], true)) {
                $glob[] = [self::CHAR, $chars[++$i]];
            } elseif ($c === '*') {
                $glob[] = [self::MANY, ''];
            } elseif ($c === '?') {
                $glob[] = [self::ONE, ''];
            } else {
                $glob[] = [self::CHAR, $c];
            }
        }
        $checkTime ??= static function (): void {};

        return static function (string $subject) use ($glob, $checkTime): bool {
            $points = self::codePoints($subject);
            if ($points === null) {
                return false;
            }

            // Anchored as PCRE's `$` was, which also matches before a final newline.
            return self::globMatches($glob, $points, $checkTime)
                || ($points !== [] && $points[count($points) - 1] === "\n"
                    && self::globMatches($glob, array_slice($points, 0, -1), $checkTime));
        };
    }

    /** @return list<string>|null the UTF-8 code points; null when the text is not UTF-8 */
    private static function codePoints(string $text): ?array
    {
        $points = preg_split('//u', $text, -1, PREG_SPLIT_NO_EMPTY);

        return $points === false ? null : $points;
    }

    /**
     * @param  list<array{0: int, 1: string}>  $glob
     * @param  list<string>  $text
     */
    private static function globMatches(array $glob, array $text, Closure $checkTime): bool
    {
        $g = 0;
        $t = 0;
        // Where to resume after the last `*`: it swallows one character more each time.
        $star = -1;
        $resume = 0;
        $work = 0;
        $length = count($text);
        while ($t < $length) {
            if ((++$work & 0xFFFF) === 0) {
                $checkTime();
            }
            $p = $glob[$g] ?? null;
            if ($p !== null && $p[0] === self::MANY) {
                $star = $g++;
                $resume = $t;
            } elseif ($p !== null && ($p[0] === self::ONE || self::sameLetter($p[1], $text[$t]))) {
                $g++;
                $t++;
            } elseif ($star >= 0) {
                $g = $star + 1;
                $t = ++$resume;
            } else {
                return false;
            }
        }
        for ($count = count($glob); $g < $count; $g++) {
            if ($glob[$g][0] !== self::MANY) {
                return false;
            }
        }

        return true;
    }

    /** Two code points equal under Unicode case folding, as the TypeScript leg's sameLetter(). */
    private static function sameLetter(string $a, string $b): bool
    {
        if ($a === $b || mb_strtolower($a, 'UTF-8') === mb_strtolower($b, 'UTF-8')) {
            return true;
        }
        if (strlen($a) === 1 && strlen($b) === 1 && $a < "\x80" && $b < "\x80") {
            return false;
        }

        // The long s and the Kelvin sign fold without sharing a lower case.
        return preg_match('/^'.preg_quote($a, '/').'$/iuD', $b) === 1;
    }

    public function matches(mixed $cell): bool
    {
        if ($this->op === '<>') {
            return ! $this->equals($cell);
        }
        if ($this->op === '=') {
            return $this->equals($cell);
        }
        if ($cell instanceof Blank || $cell instanceof ErrorValue || $this->operand instanceof Blank) {
            return false;
        }
        if (Values::kindRank($cell) !== Values::kindRank($this->operand)) {
            return false;
        }
        $c = Values::compare($cell, $this->operand);

        return match ($this->op) {
            '<' => $c < 0,
            '>' => $c > 0,
            '<=' => $c <= 0,
            default => $c >= 0,
        };
    }

    private function equals(mixed $cell): bool
    {
        if ($this->operand instanceof Blank) {
            return $cell instanceof Blank || $cell === '';
        }
        if ($this->pattern !== null) {
            return is_string($cell) && ($this->pattern)($cell);
        }
        // A numeric criterion also matches numeric TEXT (captured, E-0157:
        // COUNTIF over 10, "20", TRUE, ..., criterion "20", is 1).
        if (is_float($this->operand) && is_string($cell)) {
            $n = Values::parseNumber($cell);

            return $n !== null && Values::compareNumbers($n, $this->operand) === 0;
        }

        return Values::same($cell, $this->operand);
    }

    /** @return array<string, mixed> the trace's `{criteria, parsed}` */
    public function trace(): array
    {
        $parsed = ['op' => $this->op, 'value' => Values::toJson($this->operand)];
        if (is_string($this->operand)) {
            $parsed['wildcard'] = $this->pattern !== null;
        }

        return ['criteria' => $this->source, 'parsed' => $parsed];
    }
}
