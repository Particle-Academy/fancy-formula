# Contributing to fancy-formula

Notes for anyone, human or agent, working ON this package's code. How to USE the
package is in [AGENTS.md](./AGENTS.md); what it is, is in [README.md](./README.md).
`CLAUDE.md` is a symlink to this file, so Claude Code reads these notes when it
works in this repo.

A deterministic spreadsheet-formula engine with **Google Sheets semantics**:
one specification, one shared conformance table, implemented in PHP and in
TypeScript — the fancy-expr layout. There is no Python leg yet.

This file describes **this repo's code**. Process rules — publishing, kit
versioning, backports — live in the envelope's `RULES.md` and are deliberately
not repeated.

## Read SPEC.md first

`SPEC.md` is the specification. Implementations follow it, not each other. A
disagreement between an implementation and SPEC.md is a bug in the
implementation; a disagreement between SPEC.md and a Google Sheets capture is a
bug in SPEC.md, and the capture wins.

## Where things are

```
SPEC.md                         the specification (spec version 1)
schema/*.schema.json            request, check-report, evaluation, trace: the frozen contract
php/src/FormulaError.php        the stable codes; thrown only for parse codes
php/src/StubEngine.php          P0 stand-in: schema-valid, computes nothing
php/tests/Support/SchemaValidator.php   test-only JSON Schema subset validator
package.json, src/, tests/      the TypeScript leg (npm `@particle-academy/fancy-formula`)
scripts/build-ts-reference.php  runs the PHP leg and writes tests/fixtures/php-reference.json
scripts/capture/cases-v1.php    the capture rows (APPEND ONLY)
scripts/capture/p1-functions.php        the P1 floor: function -> conformance suite
scripts/capture/CaptureBuilder.php      rows -> holy-sheet schema + request.json
scripts/build-capture-workbook.php      writes capture/v1/
capture/v1/                     the workbook to upload, and its request.json
```

`composer.json` and `phpunit.xml` sit at the ROOT (fancy-expr's trap: a
`php/composer.json` is invisible to Packagist). Pest runs from `php/tests`, so
the test command is `vendor/bin/pest --test-directory=php/tests`; plain
`vendor/bin/pest` looks in `tests/`, which holds the TypeScript suite.

## Testing

```bash
vendor/bin/pest --test-directory=php/tests    # PHP
npm test                                      # TypeScript
npm run lint && npm run build                 # typecheck, then dist/
```

Both legs run the same 687 Google Sheets rows from fancy-conformance: 687 pass
with zero skips. tests/conformance-gaps.json is empty and the suites assert
that no captured row is left unimplemented.

## The two legs

**The PHP leg is the reference, and the comparison is a file.**
`scripts/build-ts-reference.php` runs the PHP engine over thousands of inputs:
number text, decimal rounding, dates, criteria, number formats, whole requests,
1500 generated formulas and every conformance row with its full trace. It writes
the answers to `tests/fixtures/php-reference.json`. `tests/reference.test.ts`
holds the TypeScript leg to them byte for byte, and
`php/tests/TsReferenceTest.php` fails when the PHP leg no longer gives them.
**Change behaviour in PHP first, regenerate, then make `npm test` green.** Never
edit the fixture by hand or write an expected value from the TypeScript output.

**`Engine::ENGINE` is one string in both legs** and is not the package version.
It is hashed into the fingerprint, so a different string in one leg makes every
fingerprint differ. Move both together, when an answer can change.

**Where JavaScript would drift from PHP**, and what the port does:

- `toExponential(14)` rounds an exact tie away from zero; `sprintf('%.14e')`
  rounds it to even. `src/decimal.ts` expands the double exactly and rounds the
  way PHP does.
- Canonical ordering and syntax offsets use UTF-8 bytes (`src/bytes.ts`).
  Spreadsheet text lengths and slices use UTF-16 units, including the captured
  replacement of a sliced surrogate half with `?`.
- Case folding is ASCII only where PHP's `strtoupper` is.
- PHP's `$` matches before a trailing newline, and the port keeps that for
  names and addresses because it decides which requests are accepted.
- JSON for fingerprints is written by `src/json.ts` with PHP's float text and
  escapes, not by `JSON.stringify`.
- `**` is not one function: Node 22 and Node 24 answer `10 ** -5` differently,
  and PHP's libm answers `10 ** 126` differently on Windows and Linux. A WHOLE
  power goes through `WholePower::of()` / `src/power.ts` in both legs, the same
  IEEE operations line for line, so it is one double everywhere. CI runs Node 22
  and this machine may not: run `tests/reference.test.ts` under the oldest Node
  `engines` allows before you trust a numeric change.
- The reference file must not hold a value that depends on the platform. It
  records `strcmp()`'s sign, because the magnitude is whatever the C library's
  `memcmp()` returns: -1/1 on Windows, the byte difference on Linux.

**Where the port differs on purpose.** In each the PHP leg stops, throws or
returns something the specification forbids, and `tests/host.test.ts` pins the
TypeScript answer:

- `NaN` and infinite numbers in a request are refused.

These used to differ too and now answer the same in both legs, pinned on the PHP
side by `php/tests/BoundsTest.php`: a result that overflows to infinity is
`#NUM!` (SPEC.md 6.2); a date serial past the calendar is `#NUM!`; a read of rows
past 2^63 is bounded by its cell count; a table cannot be laid out past 5,000,000
cells by a large span; wildcards match in linear time with one two-pointer
algorithm (`Criteria::wildcard()` and `src/eval/criteria.ts`), so neither leg
can hit a backtracking limit. Change one, change the other.

**Known differences that remain:** JavaScript puts integer-like object keys
first, so diagnostics about digit-named columns can come in another order; the
two runtimes lower-case 28 recent Unicode code points differently; `^` with a
FRACTIONAL exponent can differ in the last bit (SPEC.md 6.5); `5e3` in a request's `limits` is an integer
in JavaScript and a float, so ignored, in PHP. `StubEngine` has no TypeScript
version.

`src/eval/args.ts` exists to keep the function library from importing the
evaluator at run time; an import back creates a cycle that fails at load.

## Invariants

**Three outcomes, never collapsed.** Malformed input throws `FormulaError`; a
spreadsheet error is a value; a broken limit aborts with no partial results. A
parse failure must never become a `#ERROR!` value.

**Codes live in three places and a test holds them equal**: `FormulaError`'s
constants, the schemas' enums, and SPEC.md. Adding a code means all three. The
SPEC.md check is a token scan for `FORMULA_` words, so do not write a code name
in SPEC.md that is not a code.

**Inputs are data.** No input value ever reaches the lexer. Text that looks like
a formula stays text — in the engine, in the capture workbook (written as
explicit string cells, never bare `=` strings that holy-sheet would promote),
and in anything a host writes back out.

**The schema validator refuses keywords it does not know.** A validator that
skipped one would pass every document that keyword exists to refuse. Adding a
keyword to a schema means teaching `SchemaValidator`.

## The capture workbook

Google Sheets is the only golden source. `cases-v1.php` is **append only**: ids
(`P-0001`, `E-0123`, ...) are assigned in declaration order per prefix and are
cited by SPEC.md, the schemas, and later fancy-conformance. `CaptureWorkbookTest`
compares the builder's output with the committed `request.json`, so a reorder
fails the build instead of silently renumbering.

- Every formula must return a scalar. An array result would spill over the
  TYPE / ERROR.TYPE / LEN probe columns beside it.
- Formulas reach inputs by address (`Inputs!C2:D5`). The builder binds the same
  addresses as cell-bound inputs in each row's engine request, merging
  overlapping references into one rectangle and sizing an open range (`B:B`) to
  its populated rows.
- holy-sheet writes input floats through `number_format(.., 14)`: keep input
  numbers to 14 decimal places or the workbook holds a different value from the
  request.
- holy-sheet writes real zip mtimes, so the xlsx is not byte-reproducible.
  Rebuild only when cases change, and commit the xlsx and `request.json`
  together; a test checks the digest pairs them.
- Changing a hypothesis or its rows means regenerating SPEC.md section 13's
  table: a test holds it to `request.json`.

## Why not a library

PhpSpreadsheet targets Excel, with no Google Sheets mode; it has no static check
step, no trace of which row matched, no function allowlist with provider
injection, and no step or array budgets; it gives the TypeScript leg no shared
semantics; and its dependency footprint is large for a sandboxed engine. So no
approval request was filed (plan D14), and the grammar is ours.
