# Using fancy-formula — guide for agents

How an agent installs and uses this package in a consumer app. What the package
is, is in [README.md](./README.md). Notes for working ON this repo's code are in
[CONTRIBUTING.md](./CONTRIBUTING.md).

## Install

| Runtime | Command |
|---|---|
| PHP | `composer require particle-academy/fancy-formula` (PHP 8.4 or newer) |
| TypeScript | `npm i @particle-academy/fancy-formula` (Node 22 or newer, from 0.2.0) |

No runtime dependencies in either. Both give the same answers, so pick the one
your server runs.

## Find it on the Fancy MCP server

The catalog server is `https://ui.particle.academy/mcp` (streamable HTTP, no API
key; MCP id `fancy-ui`). It is listed as the registry entry `fancy-formula` (a
package entry, not vendorable source). Find it with `search-backend-packages`
(stack `php`).

## API essentials

Use it when an agent needs spreadsheet maths (a quote, a price break) done
deterministically instead of in the model. Hand it formulas and typed inputs; get
back values and a trace of what each output read and which lookup row matched.

PHP:

```php
use FancyFormula\{Engine, Options, Limits, FixedClock, Seed, FunctionPolicy};

$engine = new Engine;                   // defaults; or pass Options:
$engine = new Engine(new Options(
    limits:    Limits::defaults()->with(wallClockMs: 500),
    clock:     new FixedClock('2026-10-27T09:00:00', 'Europe/London'),
    random:    Seed::fromString('quote-8812'),
    providers: [],                      // ExternalProvider[]
    functions: FunctionPolicy::all(),   // or ::only([...]), ->deny([...])
));

$report = $engine->check($request);     // CheckReport: static analysis, no values needed
$result = $engine->evaluate($request);  // Evaluation: results + one trace per output
json_encode($result);                   // schema-valid JSON
```

TypeScript. Options are one plain object, and reports and evaluations are plain
JSON-ready objects, typed as unions on `ok` and `code`:

```ts
import {
  Engine, FixedClock, Formula, FormulaError, FunctionPolicy, Limits, Seed,
} from "@particle-academy/fancy-formula";

const engine = new Engine({
  limits: Limits.defaults().with({ wallClockMs: 500 }),
  clock: new FixedClock("2026-10-27T09:00:00", "Europe/London"),
  random: Seed.fromString("quote-8812"),
  providers: [],                       // ExternalProvider[]
  functions: FunctionPolicy.all(),     // or FunctionPolicy.only([...]), .deny([...])
});

const report = engine.check(request);
const result = engine.evaluate(request);
if (result.ok) result.results.unit_price.value; // { t: "number", v: 9.75 }
else result.code;                               // "FORMULA_CHECK_FAILED", a limit code, ...
```

A request (`schema/request.schema.json`):

```json
{
  "version": 1,
  "formulas": { "unit_price": "=VLOOKUP(qty, price_breaks, 2, TRUE)" },
  "inputs": {
    "qty": { "type": "number", "value": 120, "constraints": { "integer": true, "min": 1 } },
    "price_breaks": { "type": "range", "header": true,
                      "rows": [["min_qty","unit_price"],[1,12.5],[50,11],[100,9.75],[500,8.4]] }
  },
  "trace": "lookups"
}
```

- `Engine::functions()` (`Engine.functions()`) lists the supported functions.
- `Formula::parse($source)` (`Formula.parse(source)`) parses one formula on its
  own, with `references()`, `ast()`, `normalized()` and `spans()`.
- TypeScript's `FormulaError` carries `errorCode`, `at` and `reason`.
- Exact signatures are in `SPEC.md` section 1.1; the JSON Schemas in `schema/`
  are frozen at spec version 1. npm serves them as
  `@particle-academy/fancy-formula/schema/request.schema.json` and so on.

## Traps

- **Three outcomes, never one.** A malformed formula throws `FormulaError` with a
  stable `FORMULA_*` code; a spreadsheet error such as `#N/A` is a value in the
  result; a broken limit aborts the whole run with no partial results. Handle
  all three.
- **Inputs are data.** An input value that looks like a formula stays text; it
  is never evaluated.
- **Policy belongs to the host.** Limits, clock, seed, providers and the
  function allowlist are set when the engine is built; a request can only
  tighten limits.
- A function outside the implemented set reports `FORMULA_UNKNOWN_FUNCTION` at
  `check()`. Run `check()` before trusting `evaluate()`.
- `StubEngine` (PHP, from 0.0.1) computes nothing; construct `Engine`.
- **Positions are UTF-8 byte offsets**, in both runtimes: `at` and every `span`.
  In TypeScript, slice `new TextEncoder().encode(formula)`, not the string.
- **Providers are synchronous.** A TypeScript provider that returns a promise
  gives `#VALUE!`. Fetch first, then evaluate.
- **The engine string is not the package version.** Both runtimes report
  `fancy-formula 0.1.0` because it is hashed into the fingerprint; it moves when
  answers can change.
- **Raw numbers must be finite.** TypeScript refuses `NaN` and `Infinity` inputs
  with `FORMULA_INPUT_INVALID`.
- Semantics follow Google Sheets, not Excel.
