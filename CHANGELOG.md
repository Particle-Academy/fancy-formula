# Changelog

All notable changes to this project are documented here.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

**Pre-1.0, breaking changes land in MINOR releases.** The version number is not
promising otherwise until 1.0. The JSON Schemas carry their own spec version
(`"spec": "1"`); a change to them is called out here as BREAKING with what a
consumer must do.

## [Unreleased]

## [0.3.1] - 2026-12-30

### Security

- **TypeScript: `TRIM`, `DATEVALUE` and `TEXT` take linear time on long text.** One cell with 50,000
  characters, the most a cell may hold, could keep the engine busy for about four seconds, longer than
  `wallClockMs` allows, because that limit is checked between steps. The answers are the same. Upgrade if
  you evaluate formulas or cell text that other people write. PHP was not affected.

### Changed

- Tests: the fancy-conformance pin moved from 0.71.0 to 0.72.0 (dev-only). No runtime change; nothing to do.

## [0.3.0] - 2026-12-26

### Added

- Both languages implement DAYS, DATEDIF, DATEVALUE, WEEKDAY, NETWORKDAYS
  and WORKDAY. Date text uses explicit calendar formats and the captured
  1930–2029 two-digit year window; working-day and holiday traversal obey the
  configured host work budgets.

- Named arithmetic, comparison and interval operators share the expression
  operators' coercions and error order. HYPERLINK is pure label text: it never
  fetches a URL or creates an active link, and its output obeys the text budget.

- Both languages implement MINIFS, MAXIFS, AVERAGEIFS, COUNTBLANK, MEDIAN,
  LARGE and SMALL. Criteria steps retain their matched-row traces; traversal
  and sorting charge deterministic work before allocating or sorting results.

- The shared fixture floor is fancy-conformance 0.71.0. Its three corrected
  ten-digit tolerances replace the local SQRT/power allowances; DIVIDE keeps
  its full numeric result. Only the two documented tiny-value export cases
  retain local allowances.

- Both languages implement CEILING.MATH, FLOOR.MATH, SIGN, QUOTIENT and XOR,
  including negative rounding modes, finite-result checks and budgeted XOR
  range traversal.

- Both languages implement ISERR, ISLOGICAL, TYPE and ERROR.TYPE. Array
  literals and intermediate element-wise arrays enforce maxArrayCells before
  allocation, including when a scalar information function consumes them.

- Both languages implement the remaining scalar text functions, Unicode
  UTF-16 slicing and date/time TEXT codes. Text growth and wildcard search
  obey the configured host budgets. REPT returns the captured `#VALUE!` for a
  prospective result above its 50,000-unit spreadsheet ceiling before it
  allocates text; smaller host caps still abort the run.

### Changed

- The behaviour identifier is `fancy-formula 0.2.0` in both languages, so cached
  answers and fingerprints distinguish the expanded function set. Consumers
  should let their cache use the returned fingerprint; request shapes stay the
  same.
- Tests: the fancy-conformance pin moved from 0.64.0 to 0.71.0 (dev-only).
  Both suites assert all 687 captured rows pass and no gaps remain in
  `tests/conformance-gaps.json`.
- Tests: `tests/fixtures/php-reference.json` now holds TEXT of numbers too large
  to format (`#NUM!` in both legs), which it skipped while the PHP leg printed a
  wrong number. `CONTRIBUTING.md` lists the four behaviours the two legs now
  share. Test-only; nothing to do.
- **Both legs: `^` and POWER with a whole exponent are the correctly rounded
  double, the same on every platform and runtime.** They used the language's
  own power function, which is not one function: PHP's libm answers `=10^23` as
  `1.0000000000000001E+23` everywhere and `=10^126` or `=10^210` differently on
  Windows and Linux, and Node 22's V8 answers `=10^-5` as
  `0.000009999999999999999` where Node 24 answers `0.00001`. A whole power is
  now computed by one double-double algorithm written out in both legs
  (`WholePower::of()`, `src/power.ts`) and rounded once. **Output changes** in
  the last bit for the whole powers a platform's pow() misrounded, always toward
  the exact answer. A fractional exponent still uses pow() (SPEC.md 6.5).
  Consumer action: none, unless you pinned a misrounded value in your own tests.
- Tests: `scripts/build-ts-reference.php` records the sign of `strcmp()`, not
  its value, which is `memcmp()`'s and differs by platform (-1/1 on Windows,
  the byte difference on Linux). The committed reference is unchanged, and now
  regenerates byte for byte on Linux too. Test-only; nothing to do.

### Fixed

- **PHP: a reference to a row past 2^63 no longer runs out of memory.**
  `=A!A99999999999999999999` reads one cell, but the read loop compared rows, and
  at `PHP_INT_MAX` the row counter turned into a float that never passed the end,
  so the evaluation looped until memory ran out. Cells are now read by count, as
  the TypeScript leg does: that formula reads one empty cell. **Output changes**
  only for such a reference, which never returned before. Consumer action: none.
- **PHP: a range whose cell count overflows 64 bits is a `FORMULA_LIMIT_RANGE`
  abort**, not an uncaught `TypeError`. `=A!A1:B99999999999999999999` now aborts
  with "covers 18446744073709551616 cells", the same message as the TypeScript
  leg. Consumer action: none; a host that caught `TypeError` around `evaluate()`
  for this now gets an ordinary abort result instead.
- **PHP: a table cell with a huge `rowSpan` or `colSpan` is a check problem, not
  an out-of-memory crash.** A span of two billion marked every covered slot
  before anything looked at the size, even in `check()`. A table that lays out
  to more than 5,000,000 cells (the `maxInputCells` ceiling) is now
  `FORMULA_INPUT_INVALID` "lays out to more than 5000000 cells", and a row span
  is measured only one row past the table's end, which is enough to report "a
  span reaching below its last row". Both messages match the TypeScript leg.
  Consumer action: none.
- **PHP: YEAR, MONTH, DAY, EDATE and EOMONTH of a serial past the 64-bit
  calendar are `#NUM!` "The date is out of range."**, not an uncaught
  `TypeError`. `=YEAR(9223372036854774784)` overflowed the calendar arithmetic
  into a float; so did EDATE when its result passed 2^63. Both now answer as the
  TypeScript leg does. Every serial that worked before gives the same answer.
  Consumer action: none.
- **PHP: TEXT of a number too large to format is `#NUM!` "The number is too
  large to format."** `=TEXT(1.5E+308,"0%")` printed `1%`: the percent scaling
  overflowed to infinity and its "digits" were read as a 1. The same holds when
  rounding the largest double reaches infinity (`=TEXT(1.7976931348623157E+308,"0")`).
  **Output changes** from a wrong string to `#NUM!`, as in the TypeScript leg.
  Consumer action: none.
- **PHP: ROUND, ROUNDUP, ROUNDDOWN, TRUNC, INT, CEILING, FLOOR and MROUND never
  return infinity.** `=ROUND(1.7976931348623157E+308,0)` rounds up past the
  largest double at 15 digits and returned `INF`, which `json_encode()` refuses,
  so a host encoding the evaluation got `false`. CEILING did the same, and
  `=MROUND(1E+308,1E-10)` answered `1E-10`. Each is now `#NUM!` "The result is
  too large.", as operators and the TypeScript leg already were (SPEC.md 6.2).
  **Output changes** only for results that overflow. Consumer action: none.
- **PHP: TEXT with a format of more than 53 decimals no longer raises a PHP
  notice.** `sprintf()` prints at most 53 decimals and said so with an
  `E_NOTICE`, which a host converting notices to exceptions saw as a crash. The
  engine now asks for at most 53; the text is unchanged. Consumer action: none.
- **PHP: wildcards match in linear time, and a long text can no longer turn a
  match into "no match".** COUNTIF, COUNTIFS, SUMIF, SUMIFS, AVERAGEIF(S),
  MATCH, VLOOKUP, HLOOKUP and XLOOKUP matched `* ? ~` with a PCRE regex. On long
  text PCRE gives up at its backtrack limit, and `preg_match()`'s `false` read as
  "no match": `=COUNTIF(t,"*a*a*a*a*a*a*a*a*a*a*a*a*b*")` answered 0 for a text
  that matches, and a lookup answered `#N/A`. The PHP leg now uses the TypeScript
  leg's two-pointer matcher (same `~` escapes, same case folding, `?` is one code
  point, `*` any run, the same final-newline rule), and its work is checked
  against `wallClockMs`. Every answer in the reference corpus is unchanged.
  **Output changes** only where PCRE used to give up; those now get the right
  answer, or a `FORMULA_LIMIT_TIME` abort for work past the clock. Consumer
  action: none.

## [0.2.0] - 2026-12-21

**The TypeScript leg: `@particle-academy/fancy-formula` on npm.** Nothing in the
PHP API or its answers changed. If you use the PHP package, there is nothing to
do.

### Added

- `@particle-academy/fancy-formula`, for Node 22 or newer, with zero runtime
  dependencies: `Engine` (`check()`, `evaluate()`, `Engine.functions()`),
  `Formula.parse()`, `Limits`, `FixedClock`, `Seed`, `FunctionPolicy`, providers,
  `violationRefusal()` and types for every shape in `schema/`. The schemas ship
  in the package as `@particle-academy/fancy-formula/schema/*`.
- It runs the same 687 Google Sheets rows as the PHP leg (482 pass, 205 are
  skipped with the same reasons) and is also held to
  `tests/fixtures/php-reference.json`, thousands of answers printed by the PHP
  leg. Fingerprints are equal across the two languages.
- `Engine::ENGINE` stays `fancy-formula 0.1.0` in both languages: it names the
  behaviour, which did not change, and it is part of every fingerprint.
- CI runs the TypeScript suite as a second required job, `node`. A version tag
  now publishes the npm package behind the lab-certificate gate; Packagist still
  syncs from the tag.

### Changed

- fancy-conformance range moved to ^0.64.0 (dev-only; was 0.62.0). Test-only; no runtime change, nothing to do.
- **Docs:** `AGENTS.md` is now the guide to using this package (install, its entries on the Fancy MCP catalog server, API essentials, traps). The contributor notes it held moved to `CONTRIBUTING.md`, and `CLAUDE.md` is now a symlink to it. The README points to the MCP server and to `AGENTS.md`. No code changed; nothing to do.
- CI: re-pin org third-party allowlist to 2614224
- Conformance fixtures 0.62.0: the `formula/*` rows are now pinned at fancy-conformance 0.62.0 (was 0.39.0). Test-only; no runtime change, nothing to do.

### Fixed

- **SPEC.md 6.3** said JavaScript's `toExponential(14)` agrees with PHP's
  `sprintf('%.14e')` bit for bit. It does not on exact ties, and the text now
  says so. The rule itself did not change.
- **Docs:** the README Status no longer says P1 slice 1 is unreleased. It shipped as 0.1.0 and is on Packagist.

## [0.1.0] - 2026-10-29

**The first real evaluator: P1 slice 1, the pricing set.** Verified against
fancy-conformance 0.39.0's Google Sheets goldens: all 482 rows in scope pass,
and 205 rows for slice-2 functions are skipped, each with a stated reason.
Coming from 0.0.1: `StubEngine` is unchanged; construct `Engine` instead for
real results (`new Engine()` works with defaults). A function outside the slice
reports `FORMULA_UNKNOWN_FUNCTION` at check; it is never silently wrong.

### Added

- `Formula::parse($source, $maxBytes = 8192, $maxDepth = 64)` with
  `->normalized()`, `->ast()`, `->references()` and `->spans()`. The full
  grammar of SPEC.md section 3: references with and without sheets, quoted
  sheets, open ranges (`B:B`, `1:1`), array literals (references allowed
  inside, H-21), empty arguments (`INDEX(r,,1)`), postfix `%` once, and LET,
  LAMBDA and an immediate LAMBDA invocation as syntax nodes. Malformed input
  throws `FormulaError` with `FORMULA_SYNTAX`, `FORMULA_TOO_LONG` (UTF-8 bytes,
  before lexing) or `FORMULA_TOO_DEEP` (fancy-expr's depth definition, checked
  on the way down and up) and a byte offset.
- Confirmed by the partial first capture and pinned: unary minus binds before
  `^` (`=-2^0.5` is `#NUM!`), and `=10%%` is `FORMULA_SYNTAX`.
- `#NULL!` and `#ERROR!` are error literals (the capture decided H-16).
- **`FancyFormula\Engine`: the first real evaluator** (SPEC.md section 15 lists
  slice 1). `check()` returns a `CheckReport`, `evaluate()` an `Evaluation`;
  both have `toArray()`, and `json_encode()` of either is the schema-valid JSON.
  `Engine::ENGINE` is `fancy-formula 0.1.0`.
  - Typed, value-only inputs bound to names or cells; constraint validation of
    the supplied values BEFORE any formula runs, in the canonical order with
    the caps; topological evaluation with lazy IF, IFS, SWITCH, IFERROR, IFNA,
    LET and CHOOSE; the step, range, text, cell and wall-clock budgets with
    typed aborts; the float policy (one comparator, 15-digit decimal rounding,
    half away from zero); date serials; traces at `none`, `lookups` and `full`
    with the lookup `bracket` and `probes`; the fingerprint;
    `Engine::functions()`.
  - check() diagnostics: unknown function (naming a later slice when it is
    one) or name, circular references with the cycle path, arity, type,
    refused, needs clock, needs seed, input invalid, dynamic reference, and
    the declared shape of every constraint.
- **Host construction, the contract Prism codes against** (SPEC.md 1.1):
  `new Engine(new Options(limits:, clock:, random:, providers:, functions:))`,
  every argument optional. New `Clock` interface with `FixedClock`, `Seed`,
  `FunctionPolicy` (`all()`, `only()`, `->deny()`), `ExternalProvider` with
  `ProviderContext`, `CheckReport`, `Evaluation`. Provider calls are recorded in
  the trace's `external` list and folded into the fingerprint.
- `StubEngine` is kept, unchanged, for hosts built against 0.0.1.
- **The Google Sheets goldens run in CI.** Dev dependency
  `particle-academy/fancy-conformance` pinned EXACTLY at `0.39.0` (first party),
  asserted by a test as in fancy-expr. All 13 `formula/*` suites run: 482 rows
  in slice 1 pass; 205 are skipped, each with a reason naming slice 2, decided
  from the formula text and never from the engine's output. Four rows whose
  golden is lossier than its declared tolerance (two 10-digit values, two tiny
  values exported as 0) are still asserted, at the precision the export kept.

### Changed

- **SPEC.md section 13 records the capture's verdict on every hypothesis**:
  CONFIRMED, REFUTED, or OPEN (only where its rows need a slice-2 function).
  Refuted, and the engine now follows Sheets: `^` is right-associative
  (`=2^3^2` is 512); there is no near-zero snap in `+` and `-`; INDEX and
  CHOOSE out of range are `#NUM!` (MOIC's case F is `#NUM!`, not `#REF!`); an
  omitted IFERROR fallback is EMPTY; open ranges span the 1000 x 26 grid;
  numbers from 1E+15 convert to text in full decimal, truncated past the 15th
  digit; approximate lookups order raw doubles. SPEC.md section 2 names the two
  deliberate divergences: a Sheets `#ERROR!` parse error is our
  `FORMULA_SYNTAX`, a Sheets `#N/A` wrong argument count our `FORMULA_ARITY`.

### Fixed

- The trace schema's VLOOKUP and SUMIF examples had a `span` ending one byte
  past the end of their own formula (`[1, 37]` on a 36-byte formula). They are
  now `[1, 36]` and `[1, 29]`, and a test holds every example's spans inside
  its formula. Examples only; no shape changed.

## [0.0.1] - 2026-10-29

**A PREVIEW, NOT AN ENGINE. It computes nothing.** Published so a tool layer
(Prism's doMath) can depend on the frozen contract from Packagist while the
real evaluator is built. `StubEngine` returns schema-valid output in which every
result is `#N/A` with a "stub" detail and the engine string is
`fancy-formula 0.0.0-stub`. **Never price, total or report anything with this
version.** The first real evaluator is 0.1.0.

This is phase P0: the contract and the oracle, with no evaluator.

### Fixed

- **The capture workbook is rebuilt with holy-sheet 2.11.3**, and the dev
  requirement is now `^2.11.3`. The first build wrote each row's cells in
  column-letter order (A, AA, ..., B), and Google Sheets silently dropped 184
  of its input cells on import, so the first capture computed over blanks and
  was refused. Same cases and ids; only the workbook bytes and its digest in
  `request.json` changed.

### Added

- `SPEC.md`, spec version 1: grammar, value model, coercion, floating-point
  policy, dates, input types and constraints, results, stable codes, trace,
  security and limits. Every Google Sheets behaviour not yet verified is marked
  as a hypothesis (H-01 to H-35) and names the capture rows that decide it.
- `schema/request.schema.json`, `check-report.schema.json`,
  `evaluation.schema.json` and `trace.schema.json`, each with examples that the
  test suite validates. These are the contract Prism's doMath builds against.
  The request schema refuses a clock, seed or provider, and any limit above its
  hard ceiling.
- `FancyFormula\FormulaError` with the stable codes, held by a test to the same
  sets as the schemas and SPEC.md.
- `FancyFormula\StubEngine`: schema-valid `check()` / `evaluate()` output that
  computes nothing (every result is `#N/A` with a "stub" detail, engine
  `fancy-formula 0.0.0-stub`), plus `StubEngine::example()` for the schemas'
  refusal and abort shapes.
- The capture workbook v1 (`capture/v1/capture-v1.xlsx`, 689 rows, every
  formula written with no cached value) and its `request.json`, built by
  `scripts/build-capture-workbook.php` with holy-sheet. Not yet captured.
- Dev dependency `particle-academy/holy-sheet` (first party) for the capture
  generator. No runtime dependencies.
- Three ADDITIVE request-schema rules from MOIC's real pricing model
  (2026-10-28). Every document the schemas accepted before still validates, and
  no stable code was added. **A host needs to do nothing** unless it wants the
  new rules.
  - `constraints.requiredWhen: {input, oneOf}` on every input type: required
    only when another input's supplied value is one of `oneOf`. An absent
    controller never triggers it. No `equals` sugar; the schema refuses it.
    Violations carry `rule: "requiredWhen"` and `when: {input, value}`.
  - `constraints.columnConstraints` on range and table inputs: per-column
    `required`, `integer`, `min`, `max`, `oneOf` and
    `oneOfColumn: {input?, column, where?: {column, oneOf}}`, keyed by a
    1-based index or a header text. Types stay in `columns`, ordering and
    uniqueness in `key`. Violations carry `rule: "column.*"`, `row`, `column`
    and `header`.
  - Array outputs: `outputs.<binding> = {type: "array", columns, maxRows?, currency?}`.
    The result is a `{t: "array"}` value with no `display`. P1 refuses an array
    output at `check()` with `FORMULA_TYPE`; P2 produces it. A scalar output
    that receives a multi-cell array gets a `#REF!` value (SPEC.md 9.3).
  - `StubEngine` returns one row of stub `#N/A` cells, one per declared
    column, for an array output.
- Violation order and caps for `FORMULA_INPUT_CONSTRAINT` refusals (SPEC.md
  8.2.3, agreed with MOIC and Prism). One total order on values: input binding
  by UTF-8 bytes (not declaration order, which JSON does not carry), then row,
  column, a fixed rule rank, header and canonical JSON. At most 100 violations
  per input and 500 per request. New refusal members `truncatedViolations`
  (input -> how many of its violations were not reported) and
  `truncatedByRequestCap` (how many the 500 cap cut); `violations` now has
  `maxItems: 500`. `FancyFormula\Violations::refusal()` is the reference
  implementation. **A host needs to do nothing** unless it relied on the order
  of `violations`, which was unspecified until now. The evaluation schema's
  own example was reordered to the canonical order.
