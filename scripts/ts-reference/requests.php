<?php

declare(strict_types=1);

/*
 * Whole requests whose check() and evaluate() answers build-ts-reference.php
 * records in full: values, traces, diagnostics, violations, aborts and the
 * fingerprint. name => ['request' => ..., 'options' => host policy].
 */

$f = static fn (string|array $formulas, array $inputs = [], array $more = []): array => [
    'request' => ['version' => 1, 'formulas' => is_string($formulas) ? ['x' => $formulas] : $formulas] + ($inputs === [] ? [] : ['inputs' => $inputs]) + $more,
];
$with = static fn (array $options, array $case): array => ['options' => $options] + $case;

$breaks = ['type' => 'range', 'header' => true, 'rows' => [['min_qty', 'unit_price'], [1, 12.5], [50, 11], [100, 9.75], [500, 8.4]]];
$cases = [];

$schema = json_decode((string) file_get_contents(dirname(__DIR__, 2).'/schema/request.schema.json'), true);
foreach ($schema['examples'] as $i => $example) {
    $cases["schema example {$i}"] = ['request' => $example];
    $cases["schema example {$i}, full trace"] = ['request' => ['trace' => 'full'] + $example];
}

$cases['a real pricing request'] = [
    'request' => ['trace' => 'full'] + json_decode((string) file_get_contents(dirname(__DIR__, 2).'/php/tests/fixtures/pricing-880.json'), true),
];

$cases += [
    'TYPE parentheses are transparent' => $f(['a' => '=TYPE({1})', 'b' => '=TYPE(({1}))'], [], ['trace' => 'full']),
    // ------------------------------------------------------------- outcomes
    'no formulas' => ['request' => ['version' => 1]],
    'empty formulas' => ['request' => ['version' => 1, 'formulas' => new stdClass]],
    'a formula that is not a string' => $f(['x' => 5, 'y' => '=1']),
    'bad bindings' => $f(['A1' => '=1', 'a b' => '=2', '5' => '=3', '' => '=4', "ok\n" => '=5', 'é' => '=6', "S!A1\n" => '=7', 'S!A0' => '=8', 'ok' => '=9']),
    'names a prototype walk would find' => $f(['__proto__' => '=constructor+1', 'constructor' => '=2', 'toString' => '=__proto__*2', 'hasOwnProperty' => '=valueOf'], ['valueOf' => ['type' => 'number', 'value' => 3]]),
    'an unknown name that is an Object member' => $f('=toString+1'),
    'syntax' => $f(['a' => '=1|2', 'b' => '="é"+|', 'c' => '=((((', 'd' => '=1']),
    'byte offsets past multibyte text' => $f('="日本語"+ZZTOP(1)+unknown'),
    'limits: bytes, depth, formulas' => $f(['a' => '=1+1+1+1', 'b' => '=((((1))))', 'c' => '=1'], [], ['limits' => ['maxFormulaBytes' => 9, 'maxDepth' => 3, 'maxFormulas' => 2]]),
    'a request cannot loosen a limit' => $f('=1', [], ['limits' => ['maxFormulaBytes' => 60000, 'nope' => 1, 'maxDepth' => 0, 'maxSteps' => '5']]),
    'limit: steps' => $f('=SUM(r)+SUM(r)', ['r' => ['type' => 'range', 'rows' => array_fill(0, 40, [1, 2])]], ['limits' => ['maxSteps' => 100]]),
    'limit: range cells' => $f('=SUM(S!A1:J20)', [], ['limits' => ['maxRangeCells' => 199]]),
    'limit: range cells, exactly at it' => $f('=SUM(S!A1:J20)', [], ['limits' => ['maxRangeCells' => 200]]),
    'limit: input cells' => $f('=1', ['r' => ['type' => 'range', 'rows' => [[1, 2], [3, 4]]], 'n' => ['type' => 'number', 'value' => 1]], ['limits' => ['maxInputCells' => 4]]),
    'limit: text' => $f('=t&t', ['t' => ['type' => 'text', 'value' => str_repeat("\u{1F600}", 30)]], ['limits' => ['maxTextLength' => 100]]),
    'limit: trace steps' => $f('=SUM(1)+SUM(2)+SUM(3)', [], ['trace' => 'full', 'limits' => ['maxTraceSteps' => 2]]),
    'an abort names the binding it reached' => $f(['a' => '=1', 'b' => '=a&S!A1:Z99', 'c' => '=b'], [], ['limits' => ['maxRangeCells' => 10]]),
    'a column of a quadrillion rows' => $f('=SUM(S!A1:A999999999999999)'),

    // ------------------------------------------------------------- analysis
    'arity' => $f(['a' => '=ROUND(1,2,3)', 'b' => '=SUM()', 'c' => '=IFS(1,2,3)', 'd' => '=SUMIFS(1,2)', 'e' => '=NOW(1)', 'f' => '=ABS()', 'g' => '=COUNTIFS(1,2,3)']),
    'functions refused, later, external, dynamic, made up' => $f(['a' => '=TEXTJOIN(",",TRUE,"a")', 'b' => '=IMPORTXML("u","x")', 'c' => '=OFFSET(A1,1,1)', 'd' => '=FROB(1)', 'e' => '=RAND()', 'f' => '=NOW()', 'g' => '=LAMBDA(a,a)(1)', 'h' => '=LAMBDA(a,a)', 'i' => '=RANDARRAY(1)', 'j' => '=toString()']),
    'with a seed the random functions are a later slice' => $with(['seed' => 'quote-8812'], $f(['a' => '=RAND()', 'b' => '=RANDARRAY(2)'])),
    'a seed changes the fingerprint' => $with(['seed' => "quote-é\u{1F600}"], $f('=1')),
    'a deny list' => $with(['deny' => ['now', 'Sum']], $f(['a' => '=SUM(1)', 'b' => '=NOW()', 'c' => '=MAX(1)'])),
    'an only list' => $with(['only' => ['sum', 'IMPORTXML']], $f(['a' => '=SUM(1)', 'b' => '=MAX(1)', 'c' => '=IMPORTXML("u","x")', 'd' => '=LET(x,1,SUM(x))'])),
    'circular' => $f(['a' => '=b+1', 'b' => '=c+1', 'c' => '=a+1', 'd' => '=d', 'e' => '=a', 'S!A1' => '=SUM(S!A1:B2)', 'f' => '=g', 'g' => '=f+h', 'h' => '=g']),
    'sheetless cells' => $f(['x' => '=A1', 'S!B1' => '=A1+1'], ['S!A1' => ['type' => 'number', 'value' => 4]]),
    'coercion and currency warnings' => $f(['a' => '=t*2+(m)-n', 'b' => '=m*n', 'c' => '=m+m'], ['t' => ['type' => 'text', 'value' => '5'], 'm' => ['type' => 'money', 'value' => 1, 'currency' => 'USD'], 'n' => ['type' => 'money', 'value' => '2.50', 'currency' => 'EUR']]),
    'outputs: chosen, unknown, array, typed' => $f(['a' => '=1', 'b' => '=a+1'], [], ['outputs' => ['b' => ['type' => 'percent'], 'nope' => [], 'arr' => ['type' => 'array', 'columns' => ['number']]]]),
    'only what the outputs need runs' => $f(['a' => '=1', 'b' => '=a+1', 'boom' => '=S!A1:Z99&""'], [], ['outputs' => ['b' => new stdClass], 'limits' => ['maxRangeCells' => 5]]),

    // --------------------------------------------------------------- inputs
    'every scalar type' => $f(['a' => '=n', 'b' => '=p', 'c' => '=(m)', 'd' => '=t', 'e' => '=bo', 'f' => '=da', 'g' => '=dt', 'h' => '=nothing', 'i' => '=da+1'], [
        'n' => ['type' => 'number', 'value' => '-12.50'], 'p' => ['type' => 'percent', 'value' => '5.5%'], 'm' => ['type' => 'money', 'value' => '950', 'currency' => 'USD'], 't' => ['type' => 'text', 'value' => '=1+1'],
        'bo' => ['type' => 'boolean', 'value' => false], 'da' => ['type' => 'date', 'value' => '2024-02-29'], 'dt' => ['type' => 'datetime', 'value' => '2026-10-27T09:30:15'], 'nothing' => ['type' => 'number'],
    ]),
    'values that do not fit' => $f('=1', [
        'a' => ['type' => 'number', 'value' => '=1+1'], 'b' => ['type' => 'percent', 'value' => '5'], 'c' => ['type' => 'boolean', 'value' => 'TRUE'], 'd' => ['type' => 'date', 'value' => '2026-02-30'], 'e' => ['type' => 'text', 'value' => 5], 'f' => ['type' => 'number', 'value' => null],
        'g' => ['type' => 'number', 'value' => ['a/b' => "é\u{2028}"]], 'h' => ['type' => 'nope', 'value' => 1], 'i' => ['value' => 1], 'j' => 5, 'k' => ['type' => 'number', 'value' => "12\n"], 'l' => ['type' => 'number', 'value' => ' 12'], 'S!A1:B2' => ['type' => 'number', 'value' => 1], 'm' => ['type' => 'number', 'value' => new stdClass],
    ]),
    'suspicious percents' => $f('=a', ['a' => ['type' => 'percent', 'value' => 5], 'b' => ['type' => 'percent', 'value' => 7.25], 'c' => ['type' => 'percent', 'value' => 123.4567890123456], 'd' => ['type' => 'percent', 'value' => 1.00000000000001], 'e' => ['type' => 'percent', 'value' => 200]]),
    'ranges that are not rectangular lists' => $f('=1', ['a' => ['type' => 'range', 'rows' => []], 'b' => ['type' => 'range', 'rows' => [[1, 2], [3]]], 'c' => ['type' => 'range', 'rows' => [[]]], 'd' => ['type' => 'range', 'rows' => 'x'], 'e' => ['type' => 'range', 'rows' => [1]], 'S!A1:B2' => ['type' => 'range', 'rows' => [[1]]], 'g' => ['type' => 'range', 'columns' => ['number'], 'constraints' => ['columns' => ['text']], 'rows' => [[1]]]]),
    'range cells of every spelling' => $f(['a' => '=r', 's' => '=SUM(r)', 'c' => '=COUNTA(r)', 't' => '=INDEX(r,2,2)'], ['r' => ['type' => 'range', 'rows' => [
        [1, 'a', true, null], [['type' => 'number', 'value' => '2.5'], ['type' => 'date', 'value' => '2026-10-27'], ['t' => 'number', 'v' => 3], ['t' => 'empty']], [['t' => 'error', 'v' => '#N/A'], ['t' => 'datetime', 'v' => '2026-10-27T12:00:00'], ['t' => 'bool', 'v' => false], ['t' => 'string', 'v' => '']],
    ]]]),
    'cells that do not fit their columns' => $f('=1', ['r' => ['type' => 'range', 'header' => true, 'columns' => ['number', 'date', 'text', 'percent', 'any', 'boolean'], 'rows' => [['n', 'd', 't', 'p', 'x', 'b'], ['x', '2026-02-30', 5, '5', 'ok', 'TRUE'], ['7', '2026-02-28', 'fine', '5%', null, true], [['t' => 'string', 'v' => '1'], ['t' => 'number', 'v' => 46322], ['type' => 'text', 'value' => 'a'], ['type' => 'nope'], ['t' => 'bogus'], ['t' => 'bool', 'v' => 1]]]]]),
    'an exchange table with spans and formula metadata' => $f(['a' => '=SUM(t)', 'b' => '=INDEX(t,3,2)', 'c' => '=VLOOKUP("k",t,2,FALSE)'], ['t' => ['type' => 'table', 'table' => ['kind' => 'table', 'headerRows' => 1, 'rows' => [
        ['cells' => [['t' => 'string', 'v' => 'h1', 'colSpan' => 2], ['t' => 'string', 'v' => 'h3']]],
        ['cells' => [['t' => 'string', 'v' => 'k', 'rowSpan' => 2], ['t' => 'number', 'v' => 2, 'formula' => '=1+1'], ['t' => 'number', 'v' => 3]]],
        ['cells' => [['t' => 'number', 'v' => 4], ['t' => 'number', 'v' => 5, 'style' => 'x']]],
    ]]]]),
    'tables that do not lay out' => $f('=1', [
        'a' => ['type' => 'table', 'table' => ['rows' => [['cells' => [['t' => 'number', 'v' => 1, 'rowSpan' => 3]]], ['cells' => [['t' => 'number', 'v' => 1]]]]]], 'b' => ['type' => 'table', 'table' => ['rows' => [['cells' => [['t' => 'empty'], ['t' => 'empty']]], ['cells' => [['t' => 'empty']]]]]],
        'c' => ['type' => 'table', 'table' => ['rows' => []]], 'd' => ['type' => 'table', 'table' => ['rows' => [['cells' => []]]]], 'e' => ['type' => 'table', 'table' => ['rows' => [['cells' => [5]]]]], 'f' => ['type' => 'table'], 'g' => ['type' => 'table', 'table' => ['rows' => [['cells' => [['t' => 'number', 'v' => 1, 'rowSpan' => 2]]]]]],
    ]),
    'cell-bound inputs, overlaps and names' => $f(['S!D1' => '=A1+B2', 'x' => '=total*2+S!D1', 'y' => '=SUM(block)', 'z' => "=SUM('My Sheet'!A1:B1)"], [
        'S!A1:B2' => ['type' => 'range', 'rows' => [[1, 2], [3, 4]]], 's!B2' => ['type' => 'number', 'value' => 4], "'My Sheet'!A1:B1" => ['type' => 'range', 'header' => true, 'rows' => [['a', 'b']]], 'S!C1' => ['type' => 'number'],
    ], ['names' => ['total' => 'S!$D$1', 'block' => 'S!A1:B2']]),
    'overlaps that disagree, and what is bound twice' => $f(['S!A1' => '=1', 'n' => '=1', 'S!A1:B1' => '=2', 'S!F1' => '=3'], [
        'S!A1:B2' => ['type' => 'range', 'rows' => [[1, 2], [3, ['t' => 'error', 'v' => '#N/A']]]], 'S!B2' => ['type' => 'range', 'rows' => [[['t' => 'error', 'v' => '#N/A']]]], 'S!B1' => ['type' => 'text', 'value' => '2'], 'n' => ['type' => 'number', 'value' => 1],
    ], ['names' => ['n' => 'S!A1', 'bad' => 'A1', 'w' => 5, 'ok' => 'S!A1:B9']]),
    'names resolve case-insensitively unless two fold together' => $f(['a' => '=QTY', 'b' => '=Rate', 'c' => '=rate'], ['qty' => ['type' => 'number', 'value' => 2], 'RATE' => ['type' => 'number', 'value' => 3], 'rate' => ['type' => 'number', 'value' => 4]]),
    'open ranges span the grid' => $f(['a' => '=ROWS(S!B:B)', 'b' => '=COLUMNS(S!1:1)', 'c' => '=SUM(S!A:B)', 'd' => '=COUNT(S!2:3)'], ['S!A1:B3' => ['type' => 'range', 'rows' => [[1, 2], [3, 4], [5, 6]]], 'S!A1200' => ['type' => 'number', 'value' => 7], 'S!AC2' => ['type' => 'number', 'value' => 9]]),

    // ---------------------------------------------------------- constraints
    'declared constraints that contradict themselves' => $f('=1', [
        'a' => ['type' => 'number', 'constraints' => ['min' => 5, 'max' => 1, 'oneOf' => [1, 5, 9.5]]], 'b' => ['type' => 'date', 'constraints' => ['min' => '2026-02-30', 'max' => '2026-01-01', 'oneOf' => ['2027-01-01', '2025/01/01']]],
        'c' => ['type' => 'number', 'constraints' => ['indexInto' => 'a', 'oneOfRange' => 'none']], 'd' => ['type' => 'text', 'constraints' => ['requiredWhen' => ['input' => 'nope', 'oneOf' => ['x']]]], 'e' => ['type' => 'text', 'constraints' => ['requiredWhen' => ['input' => 'e', 'oneOf' => ['x']]]],
        'f' => ['type' => 'text', 'constraints' => ['requiredWhen' => ['input' => 'r', 'oneOf' => ['x']]]], 'g' => ['type' => 'text', 'constraints' => ['requiredWhen' => ['input' => 'mode', 'oneOf' => ['x/é', 5, 'A', 'z']]]], 'mode' => ['type' => 'text', 'constraints' => ['oneOf' => ['a', 'b']]],
        'r' => ['type' => 'range', 'columns' => ['text', 'number'], 'rows' => [['a', 1]], 'constraints' => ['columnConstraints' => ['name' => ['required' => true], 'k2' => ['integer' => true]]]],
        's' => ['type' => 'range', 'header' => true, 'columns' => ['text', 'number', 'date'], 'constraints' => ['columnConstraints' => ['1' => ['integer' => true, 'min' => 1, 'oneOfColumn' => ['column' => 1]], '2' => ['min' => '2026-01-01', 'max' => 5, 'oneOfColumn' => ['input' => 'mode', 'column' => 1]], '3' => ['min' => '2026-01-02', 'max' => '2026-01-01', 'integer' => true], '4' => ['required' => true]]]],
        'u' => ['type' => 'range', 'header' => true, 'rows' => [['q'], [1]], 'constraints' => ['columnConstraints' => ['q' => ['min' => 0]]]],
    ]),
    'every scalar constraint, broken' => $f('=1', [
        'a' => ['type' => 'number', 'value' => 4.5, 'constraints' => ['integer' => true, 'min' => 5, 'oneOf' => [5, 6]]], 'aa' => ['type' => 'number', 'value' => 4.5, 'constraints' => ['max' => 4]], 'b' => ['type' => 'date', 'value' => '2026-10-27', 'constraints' => ['min' => '2026-11-01', 'oneOf' => ['2026-11-02']]], 'c' => ['type' => 'datetime', 'value' => '2026-10-27T09:00:00', 'constraints' => ['max' => '2026-10-27T08:59:59']],
        'd' => ['type' => 'text', 'value' => 'É', 'constraints' => ['oneOf' => ['a', 'b']]], 'e' => ['type' => 'number', 'value' => 9, 'constraints' => ['indexInto' => 'r']], 'f' => ['type' => 'text', 'value' => 'name', 'constraints' => ['oneOfRange' => 'r']], 'g' => ['type' => 'text', 'constraints' => ['required' => true]],
        'h' => ['type' => 'money', 'currency' => 'USD', 'constraints' => ['requiredWhen' => ['input' => 'p', 'oneOf' => ['5%']]]], 'p' => ['type' => 'percent', 'value' => 0.05, 'constraints' => ['oneOf' => ['5%', '6%']]], 'r' => ['type' => 'range', 'header' => true, 'rows' => [['name'], ['x'], ['y']]],
    ]),
    'constraints that hold' => $f('=a', ['a' => ['type' => 'number', 'value' => 0.30000000000000004, 'constraints' => ['min' => 0.3, 'max' => 0.3, 'oneOf' => [0.3]]], 'd' => ['type' => 'text', 'value' => 'É', 'constraints' => ['oneOf' => ['é']]], 'e' => ['type' => 'number', 'value' => 2, 'constraints' => ['indexInto' => 'r']], 'r' => ['type' => 'range', 'rows' => [[1], [2]]]]),
    'range constraints, broken' => $f('=1', ['modules' => ['type' => 'range', 'header' => true, 'columns' => ['text', 'text', 'text', 'number', 'money'], 'currency' => 'USD', 'rows' => [
        ['name', 'kind', 'core_module', 'qty', 'price'], ['Billing', 'Core', null, 1, '10.00'], ['Analytics', 'Advanced', 'Billing', 2.5, 5], ['billing', 'Other', 'Analytics', -1, 7], [null, null, 'Nope', 3, 'x'],
    ], 'constraints' => ['key' => ['column' => 1, 'sorted' => 'ascending', 'unique' => true], 'columnConstraints' => [
        'kind' => ['required' => true, 'oneOf' => ['Core', 'Advanced']], 'core_module' => ['oneOfColumn' => ['column' => 'name', 'where' => ['column' => 'kind', 'oneOf' => ['Core']]]], '4' => ['required' => true, 'integer' => true, 'min' => 0, 'max' => 2], 'ghost' => ['required' => true], 'price' => ['oneOfColumn' => ['column' => 'missing']],
    ]]]]),
    'a rule past the declared width' => $f('=1', ['r' => ['type' => 'range', 'columns' => ['number'], 'rows' => [[1]], 'constraints' => ['columnConstraints' => ['9' => ['required' => true]]]], 's' => ['type' => 'range', 'rows' => [[1]], 'constraints' => ['columnConstraints' => ['9' => ['required' => true]]]]]),
    'a rule past the supplied width' => $f('=1', ['s' => ['type' => 'range', 'rows' => [[1]], 'constraints' => ['columnConstraints' => ['9' => ['required' => true]]]]]),
    'constraints.columns, widths and descending keys' => $f('=1', ['r' => ['type' => 'range', 'rows' => [[3, 'a'], [5, 'b'], [5, 1], [null, 'c'], [1, 'd']], 'constraints' => ['columns' => ['number', 'text', 'text'], 'key' => ['column' => 1, 'sorted' => 'descending', 'unique' => true]]], 's' => ['type' => 'range', 'rows' => [[1]], 'constraints' => ['key' => ['column' => 4]]]]),
    'a date column' => $f('=1', ['r' => ['type' => 'range', 'columns' => ['date'], 'rows' => [['2026-01-01'], ['2026-06-01'], ['2026-12-31']], 'constraints' => ['columnConstraints' => ['1' => ['min' => '2026-02-01', 'max' => '2026-11-30', 'oneOf' => ['2026-06-01']]]]]]),
    'more violations than the caps' => $f('=1', array_combine(array_map(static fn (int $k): string => "input{$k}", range(0, 6)), array_fill(0, 7, ['type' => 'range', 'rows' => array_fill(0, 120, [null]), 'constraints' => ['columnConstraints' => ['1' => ['required' => true]]]]))),
    'the hash of a violation list is not discovery order' => $f('=1', ["'S'!A10" => ['type' => 'number', 'constraints' => ['required' => true]], "'S'!A9" => ['type' => 'number', 'constraints' => ['required' => true]], 'Z' => ['type' => 'number', 'constraints' => ['required' => true]], 'a' => ['type' => 'number', 'constraints' => ['required' => true]]]),

    // --------------------------------------------------------------- traces
    'a lookup trace over a cell-bound range' => $f(['price' => "=VLOOKUP(qty,'Price Book'!A1:B5,2,TRUE)", 'total' => '=price*qty'], ['qty' => ['type' => 'number', 'value' => 120], "'Price Book'!A1:B5" => $breaks], ['trace' => 'full']),
    'lookups that miss' => $f(['a' => '=VLOOKUP(0,b,2)', 'bb' => '=VLOOKUP("é",b,2,FALSE)', 'c' => '=XLOOKUP("x",INDEX(b,,1),INDEX(b,,2))', 'd' => '=MATCH(TRUE,INDEX(b,,1),0)', 'e' => '=LOOKUP(0,b)', 'g' => '=XLOOKUP("x",INDEX(b,,1),INDEX(b,,2),"none")', 'h' => '=HLOOKUP("unit*",b,3,FALSE)', 'i' => '=XLOOKUP(60,INDEX(b,,1),INDEX(b,,2),,1)', 'j' => '=INDEX(b,9,9)', 'k' => '=INDEX(b,-1)', 'l' => '=VLOOKUP(1,b,3)', 'm' => '=VLOOKUP(1,b,0)'], ['b' => $breaks]),
    'an unsorted approximate lookup warns' => $f(['z' => '=VLOOKUP(25,u,2)', 'a' => '=MATCH(25,INDEX(u,,1),-1)', 'm' => '=VLOOKUP(25,u,2,FALSE)'], ['u' => ['type' => 'range', 'rows' => [[30, 'x'], [10, 'y'], [50, 'z'], [20, 'w'], [40, 'v']]]]),
    'criteria traces' => $f(['a' => '=SUMIFS(p,k,"a*",q,">=2")', 'b' => '=COUNTIF(k,c)', 'cc' => '=AVERAGEIF(q,"<>2",p)', 'd' => '=SUMIF(k,"~*",p)', 'e' => '=COUNTIFS(k,"a",q,1)', 'f' => '=SUMIF(k,"a",S!A1)'], ['k' => ['type' => 'range', 'rows' => [['a'], ['ab'], ['*'], ['b']]], 'q' => ['type' => 'range', 'rows' => [[1], [2], [3], [4]]], 'p' => ['type' => 'range', 'rows' => [[10], [20.5], [30], [40]]], 'c' => ['type' => 'text', 'value' => '=SUM(A1)']]),
    'more matched rows than a trace holds' => $f('=COUNTIF(r,">0")', ['r' => ['type' => 'range', 'rows' => array_fill(0, 1100, [1])]]),
    'trace none' => $f('=VLOOKUP(120,b,2)', ['b' => $breaks], ['trace' => 'none']),
    'an array reaching a scalar output' => $f(['a' => '=b', 'c' => '={1}', 'd' => '={1,2}', 'e' => '=INDEX(b,2,)'], ['b' => $breaks]),
    'text inputs are data' => $f(['a' => '=t&"!"', 'b' => '=LEN(t)', 'c' => '=COUNTIF(r,t)', 'd' => '=t=r', 'e' => '=TEXT(1.5,tf)'], ['t' => ['type' => 'text', 'value' => "=cmd|' /C calc'!A0\t\r\n\u{0}\u{2028}</script>"], 'r' => ['type' => 'range', 'rows' => [["=cmd|' /C calc'!A0\t\r\n\u{0}\u{2028}</script>"], ['x']]], 'tf' => ['type' => 'text', 'value' => '=0.00']]),
    'digests of awkward numbers and text' => $f('=ROWS(r)', ['r' => ['type' => 'range', 'rows' => [[1e15, 1e16, 1.5e16, 1e17], [1e21, 1.5e300, 1.0e-5, 1.5e-7], [0.1, -0.0, 9007199254740993, 123456789.125], ["a/b\u{2028}\u{2029}", "\u{1F600}\"\\", "\x01\x7F\n", 'é']]]]),
    'formats and displays' => $f(['a' => '=DATE(2026,10,27)', 'b' => '=NOW()', 'c' => '=TODAY()', 'd' => '=EDATE(DATE(2024,1,31),1)', 'e' => '=1/3', 'f' => '=-0.5', 'g' => '=46322.5', 'h' => '=0.25', 'i' => '=5', 'j' => '=5', 'k' => '="x"', 'l' => '=-5', 'm' => '=1E+21'], [], ['outputs' => ['a' => new stdClass, 'b' => new stdClass, 'c' => new stdClass, 'd' => new stdClass, 'e' => ['type' => 'number'], 'f' => ['type' => 'date'], 'g' => ['type' => 'datetime'], 'h' => ['type' => 'percent'], 'i' => ['type' => 'money', 'currency' => 'EUR'], 'j' => ['type' => 'money'], 'k' => ['type' => 'date'], 'l' => ['type' => 'datetime'], 'm' => ['type' => 'date']]]),
    'external providers' => $with(['providers' => [['IMPORTXML', ['t' => 'number', 'v' => 1.25]], ['googlefinance', null], ['IMAGE', ['t' => 'array', 'rows' => []]], ['IMPORTDATA', ['t' => 'nope']], ['IMPORTFEED', ['t' => 'error', 'v' => '#N/A', 'detail' => 'dropped']]]], $f(['a' => '=IMPORTXML("https://example.com/é","//x")*2', 'b' => '=GOOGLEFINANCE(day)', 'c' => '=GOOGLEFINANCE()', 'd' => '=IMAGE("x")', 'e' => '=IMPORTDATA(1)', 'f' => '=IMPORTFEED(,TRUE)', 'g' => '=IMPORTXML(1/0)'], ['day' => ['type' => 'date', 'value' => '2026-10-27']], ['outputs' => ['a' => new stdClass, 'b' => new stdClass, 'c' => new stdClass, 'd' => new stdClass, 'e' => new stdClass, 'f' => new stdClass, 'g' => new stdClass], 'trace' => 'none'])),
    'external providers, traced' => $with(['providers' => [['IMPORTXML', ['t' => 'number', 'v' => 1.25]], ['GOOGLEFINANCE', null]]], $f(['a' => '=IMPORTXML("https://example.com/é","//x")*2', 'b' => '=GOOGLEFINANCE(day)+a', 'c' => '=GOOGLEFINANCE()'], ['day' => ['type' => 'date', 'value' => '2026-10-27']], ['trace' => 'full'])),
    'huge dates' => $f(['a' => '=YEAR(1E+15)', 'b' => '=YEAR(1E+17)', 'c' => '=MONTH(1E+18)', 'd' => '=DAY(9E+18)', 'e' => '=EDATE(1E+17,13)', 'f' => '=EOMONTH(1E+15,-100000)', 'g' => '=YEAR(1E+300)', 'h' => '=YEAR(1E+19)', 'i' => '=EDATE(1E+18,1E+15)', 'j' => '=DATE(9999,1E+15,1)', 'k' => '=EOMONTH(1,-5)']),
    'a wildcard over long text' => $f(['a' => '=COUNTIF(t,"*a*a*a*a*b")', 'b' => '=COUNTIF(t,"<>*a*b?")'], ['t' => ['type' => 'range', 'rows' => [[str_repeat('a', 2000)], [str_repeat('a', 2000).'b'], ['b']]]]),
];

$cases += [
    'calendar parsing and invalid dates' => $f(['a' => '=DATEVALUE("1/1/29")', 'b' => '=DATEVALUE("1/1/30")', 'c' => '=DATEVALUE("Oct 27, 2026")', 'd' => '=DATEVALUE("2025-02-29")', 'e' => '=DATEVALUE("=1+1")', 'f' => '=WEEKDAY(46322,10)', 'g' => '=DATEDIF(1,2,"bad")', 'h' => '=DAYS("2026-01-02","2026-01-01")'], [], ['trace' => 'full']),
    'working calendars and duplicate holidays' => $f(['a' => '=NETWORKDAYS(DATE(2026,10,9),DATE(2026,10,12),{46307,46307,46305})', 'b' => '=WORKDAY(DATE(2026,10,9),1,{46307,46307,46305})', 'c' => '=WORKDAY(DATE(2026,10,10),0)', 'd' => '=NETWORKDAYS(1,5,{#N/A})'], [], ['trace' => 'full']),
    'prospective NETWORKDAYS work' => $with(['limits' => ['maxSteps' => 50]], $f('=NETWORKDAYS(1,1E12)', [], ['trace' => 'full'])),
    'prospective WORKDAY work' => $with(['limits' => ['maxSteps' => 50]], $f('=WORKDAY(46322,1E12)', [], ['trace' => 'full'])),
    'WORKDAY minimum and per-calendar-day work' => $with(['limits' => ['maxSteps' => 5]], $f('=WORKDAY(46322,1)', [], ['trace' => 'full'])),
    'holiday traversal work' => $with(['limits' => ['maxSteps' => 10]], $f('=WORKDAY(46322,1,holidays)', ['holidays' => ['type' => 'range', 'rows' => array_fill(0, 20, [46307])]], ['trace' => 'full'])),
    'named operators and error order' => $f(['a' => '=DIVIDE(1,3)', 'b' => '=ADD(NA(),1/0)', 'c' => '=EQ(NA(),1)', 'd' => '=UPLUS("abc")', 'e' => '=UPLUS(TRUE)', 'f' => '=UMINUS("3")', 'g' => '=UNARY_PERCENT("50")', 'h' => '=ISBETWEEN(5,1,10,NA())'], [], ['trace' => 'full']),
    'HYPERLINK only returns label data' => $f(['a' => '=HYPERLINK("javascript:throw 1","=1+1")', 'b' => '=HYPERLINK("https://example.com/no-request")', 'c' => '=HYPERLINK(NA(),"label")'], [], ['trace' => 'full']),
    'HYPERLINK text budget' => $with(['limits' => ['maxTextLength' => 4]], $f('=HYPERLINK("https://example.com","label")', [], ['trace' => 'full'])),
    'statistical criteria and ordering' => $f(['a' => '=MINIFS(v,k,"a")', 'b' => '=MAXIFS(v,k,"a")', 'c' => '=AVERAGEIFS(v,k,"a")', 'd' => '=COUNTBLANK({"",0,FALSE,#N/A})', 'e' => '=MEDIAN(v)', 'f' => '=LARGE(v,2)', 'g' => '=SMALL(v,2)'], ['v' => ['type' => 'range', 'rows' => [[10], [20], [40]]], 'k' => ['type' => 'range', 'rows' => [['a'], ['b'], ['a']]]], ['trace' => 'full']),
    'statistical shape and rank errors' => $f(['a' => '=MINIFS({1,2},{1},1)', 'b' => '=MAXIFS({1},{1,2},1)', 'c' => '=AVERAGEIFS({1,2},{1},1)', 'd' => '=MINIFS({1,1/0},{1,0},1)', 'e' => '=LARGE({1,2},0)', 'f' => '=SMALL({1,2},1E300)', 'g' => '=MEDIAN(1E308,1E308)'], [], ['trace' => 'lookups']),
    'order statistic work budget' => $with(['limits' => ['maxSteps' => 30]], $f('=MEDIAN(r)', ['r' => ['type' => 'range', 'rows' => array_map(static fn (int $x): array => [$x], range(16, 1))]], ['trace' => 'full'])),
    'scalar math modes and finite errors' => $f(['a' => '=CEILING.MATH(-5.5,2,1)', 'b' => '=FLOOR.MATH(-5.5,2,1)', 'c' => '=SIGN(-0.0001)', 'd' => '=QUOTIENT(-5,2)', 'e' => '=CEILING.MATH(1E300,1E-300)', 'f' => '=FLOOR.MATH(1E300,1E-300)', 'g' => '=QUOTIENT(1E300,1E-300)', 'h' => '=SIGN(NA())'], [], ['trace' => 'full']),
    'XOR parity and coercion' => $f(['a' => '=XOR(TRUE,TRUE)', 'b' => '=XOR(TRUE,FALSE,TRUE)', 'c' => '=XOR(TRUE,1/0)', 'd' => '=XOR({TRUE,"x",FALSE})', 'e' => '=XOR("x")'], [], ['trace' => 'full']),
    'XOR work budget' => $with(['limits' => ['maxSteps' => 50]], $f('=XOR(r)', ['r' => ['type' => 'range', 'rows' => array_fill(0, 100, [true])]], ['trace' => 'full'])),
    'information kinds and error numbers' => $f(['a' => '=TYPE({1,2})', 'b' => '=TYPE(NA())', 'c' => '=ISERR(NA())', 'd' => '=ISLOGICAL("TRUE")', 'e' => '=ERROR.TYPE(1/0)', 'f' => '=ERROR.TYPE(1)'], [], ['trace' => 'full']),
    'array literal budget inside a scalar function' => $with(['limits' => ['maxArrayCells' => 2]], $f('=TYPE({1,2,3})', [], ['trace' => 'full'])),
    'broadcast array budget' => $with(['limits' => ['maxArrayCells' => 2]], $f('=TYPE(SUMPRODUCT({1;2}*{1,2}))', [], ['trace' => 'full'])),
    'unary array budget' => $with(['limits' => ['maxArrayCells' => 2]], $f('=TYPE(SUMPRODUCT(-S!A1:A3))', ['S!A1:A3' => ['type' => 'range', 'rows' => [[1], [2], [3]]]], ['trace' => 'full'])),
    'literal text replacements' => $f(['a' => '=SUBSTITUTE("aa","a","$&")', 'b' => '=SUBSTITUTE("aa","a","$$")', 'c' => '=SUBSTITUTE("ab","b","$`")'], [], ['trace' => 'full']),
    'text slicing preserves the UTF-16 contract' => $f(['a' => '=LEFT("😀x",1)', 'b' => '=LEFT("😀x",2)', 'c' => '=MID("a😀b",3,1)', 'd' => '=SEARCH("S","aſ")', 'e' => '=UPPER("straße")'], [], ['trace' => 'full']),
    'REPT at its spreadsheet ceiling' => $f('=LEN(REPT("😀",25000))', [], ['trace' => 'none']),
    'REPT host budget' => $with(['limits' => ['maxTextLength' => 100]], $f('=LEN(REPT("a",101))', [], ['trace' => 'full'])),
    'REPT semantic ceiling precedes the host budget' => $with(['limits' => ['maxTextLength' => 100]], $f('=LEN(REPT("a",50001))', [], ['trace' => 'full'])),
    'huge REPT counts' => $with(['limits' => ['maxSteps' => 30]], $f(['a' => '=REPT("ab",1E300)', 'b' => '=REPT("",1E300)'], [], ['trace' => 'full'])),
    'a prospective text size before allocation' => $with(['limits' => ['maxTextLength' => 100]], $f('=LEN(FIXED(1,1E300))', [], ['trace' => 'full'])),
    'text search work is bounded' => $with(['limits' => ['maxSteps' => 50]], $f('=SEARCH("*aaaaaaaaab",hay)', ['hay' => ['type' => 'text', 'value' => str_repeat('a', 200)]], ['trace' => 'full'])),
];

return array_map(static fn (array $case): array => ['options' => ($case['options'] ?? []) + (str_contains(json_encode($case['request']['formulas'] ?? []) ?: '', 'NOW()') && ! isset($case['options']) && isset($case['request']['outputs']) ? ['clock' => ['2026-10-27T09:30:15', 'Europe/London']] : [])] + $case, $cases);
