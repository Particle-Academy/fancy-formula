/**
 * Static analysis: everything `check()` reports, and what `evaluate()` needs
 * before it runs. Function policy, names, arity, coercion warnings and
 * dependencies are read over EVERY branch, because a static question has no run.
 */
import { asciiUpper, compareBytes } from "./bytes";
import { FormulaError } from "./errors";
import { declaredProblems } from "./eval/constraints";
import { Address } from "./eval/address";
import { Input } from "./eval/input";
import { blockOf, Workbook } from "./eval/workbook";
import { Formula } from "./formula";
import { CLOCK, DYNAMIC, EXTERNAL, LATER, REGISTRY, SEED } from "./functions";
import { entries, isContainer, member } from "./json";
import type { Limits } from "./limits";
import type { ResolvedOptions } from "./policy";
import type { AstNode, BinaryNode, CallNode } from "./syntax/ast";
import type { Diagnostic } from "./types";

export interface Analysis {
  diagnostics: Diagnostic[];
  limits: Limits;
  workbook: Workbook;
  /** Formula binding => the formulas it reads, in reading order. */
  dependencies: ReadonlyMap<string, readonly string[]>;
  /** Output binding => its declaration, as the request wrote it. */
  outputs: ReadonlyMap<string, unknown>;
}

const byName = (a: [string, unknown], b: [string, unknown]): number => compareBytes(a[0], b[0]);

export function hasErrors(diagnostics: readonly Diagnostic[]): boolean {
  return diagnostics.some((d) => d.severity === "error");
}

export function analyse(request: unknown, options: ResolvedOptions): Analysis {
  const diagnostics: Diagnostic[] = [];
  const invalid = (target: string, message: string): void => {
    diagnostics.push({ code: "FORMULA_INPUT_INVALID", severity: "error", target, message });
  };

  const requested = member(request, "limits");
  const limits = isContainer(requested) ? options.limits.tighten(requested) : options.limits;

  const sources = entries(member(request, "formulas")).sort(byName);
  if (sources.length === 0) invalid("formulas", "A request needs at least one formula.");
  if (sources.length > limits.get("maxFormulas")) {
    invalid("formulas", `${sources.length} formulas; the limit is ${limits.get("maxFormulas")}.`);
  }
  const formulas = new Map<string, Formula>();
  for (const [binding, source] of sources) {
    if (typeof source !== "string") {
      invalid(binding, `${binding}'s formula must be a string.`);
    } else if (!isBinding(binding)) {
      invalid(binding, `${binding} is neither a name nor a sheet-qualified cell.`);
    } else {
      try {
        formulas.set(binding, Formula.parse(source, limits.get("maxFormulaBytes"), limits.get("maxDepth")));
      } catch (e) {
        if (!(e instanceof FormulaError)) throw e;
        const { errorCode: code, at: offset } = e;
        diagnostics.push({ code, severity: "error", target: binding, offset, message: bareMessage(e) });
      }
    }
  }

  const inputs = new Map<string, Input>();
  for (const [binding, declaration] of entries(member(request, "inputs")).sort(byName)) {
    if (!isBinding(binding) || !isContainer(declaration)) {
      invalid(binding, `${binding} is not a valid input binding and declaration.`);
      continue;
    }
    const input = new Input(binding, declaration);
    for (const problem of input.problems) invalid(binding, problem);
    for (const message of input.suspicious) {
      diagnostics.push({ code: "FORMULA_PERCENT_SUSPICIOUS", severity: "warning", target: binding, message });
    }
    inputs.set(binding, input);
  }
  for (const { target, message } of declaredProblems(inputs)) invalid(target, message);

  const workbook = new Workbook(inputs, formulas, entries(member(request, "names")));
  for (const { target, message } of workbook.problems) invalid(target, message);

  const dependencies = new Map<string, string[]>();
  for (const [binding, formula] of formulas) {
    dependencies.set(binding, new Walker(binding, workbook, options, diagnostics).walk(formula.ast()));
  }
  for (const cycle of cycles(dependencies)) {
    diagnostics.push({
      code: "FORMULA_CIRCULAR",
      severity: "error",
      target: cycle[0],
      message: `${cycle[0]} depends on itself through ${cycle.slice(1).join(" -> ")}.`,
      related: cycle,
    });
  }

  const outputs = new Map<string, unknown>();
  const declared = entries(member(request, "outputs"));
  const names = new Set(sources.map(([binding]) => binding));
  for (const [binding, raw] of declared.length > 0 ? declared : sources.map(([b]): [string, unknown] => [b, {}])) {
    const declaration = isContainer(raw) ? raw : {};
    if (member(declaration, "type") === "array") {
      diagnostics.push({
        code: "FORMULA_TYPE",
        severity: "error",
        target: binding,
        message: `${binding} is declared as an array output; array outputs arrive in P2.`,
      });
    } else if (!names.has(binding)) {
      invalid(binding, `The output ${binding} names no formula.`);
    } else {
      outputs.set(binding, declaration);
    }
  }

  return { diagnostics, limits, workbook, dependencies, outputs };
}

/** A FormulaError's message without the position and the quoted formula: a diagnostic carries the offset. */
function bareMessage(e: FormulaError): string {
  return `${e.message.slice(0, e.message.indexOf(" (at offset "))}.`;
}

/** A name, or a sheet-qualified cell or range. A name that reads as a cell (`A1`) is neither. */
function isBinding(binding: string): boolean {
  if (Address.parse(binding) !== null) return true;
  return /^[A-Za-z_][A-Za-z0-9_.]{0,254}\n?$/.test(binding) && !/^[A-Za-z]{1,3}[0-9]+\n?$/.test(binding);
}

const ARITHMETIC = ["+", "-", "*", "/", "^"];

/** Walks one formula, adding its diagnostics and collecting the formulas it reads. */
class Walker {
  private readonly reads = new Set<string>();

  constructor(
    private readonly binding: string,
    private readonly workbook: Workbook,
    private readonly options: ResolvedOptions,
    private readonly diagnostics: Diagnostic[],
  ) {}

  walk(ast: AstNode): string[] {
    this.visit(ast, new Set());
    return [...this.reads];
  }

  private error(code: Diagnostic["code"], message: string, offset: number): void {
    this.diagnostics.push({ code, severity: "error", target: this.binding, offset, message });
  }

  private warn(code: Diagnostic["code"], message: string): void {
    this.diagnostics.push({ code, severity: "warning", target: this.binding, message });
  }

  /** `scope`: LET names, upper-cased. */
  private visit(n: AstNode, scope: ReadonlySet<string>): void {
    switch (n.type) {
      case "name": {
        if (scope.has(asciiUpper(n.name))) return;
        const resolved = this.workbook.resolve(n.name);
        if (resolved === null) {
          return this.error(
            "FORMULA_UNKNOWN_NAME",
            `${n.name} is neither an input, a formula nor a declared name.`,
            n.at,
          );
        }
        if (resolved.kind === "formula") this.reads.add(resolved.binding);
        else if (resolved.kind === "name") {
          const block = blockOf(this.workbook.names.get(resolved.binding)!);
          for (const dependency of this.workbook.formulasIn(block)) this.reads.add(dependency);
        }
        return;
      }
      case "ref": {
        const sheet = n.sheet ?? this.workbook.formulaAt.get(this.binding)?.sheet;
        if (sheet === undefined) {
          return this.error(
            "FORMULA_UNKNOWN_NAME",
            `${n.text} has no sheet, and ${this.binding} is not bound to a cell whose sheet it could use.`,
            n.at,
          );
        }
        const block = this.workbook.corners(n, sheet);
        for (const dependency of this.workbook.formulasIn(block)) this.reads.add(dependency);
        return;
      }
      case "unary":
      case "percent":
        return this.visit(n.operand, scope);
      case "paren":
        return this.visit(n.expr, scope);
      case "binary":
        if (ARITHMETIC.includes(n.op)) this.coercionWarnings(n);
        this.visit(n.left, scope);
        return this.visit(n.right, scope);
      case "array":
        for (const row of n.rows) for (const cell of row) this.visit(cell, scope);
        return;
      case "let": {
        const inner = new Set(scope);
        for (const b of n.bindings) {
          this.visit(b.value, inner);
          inner.add(asciiUpper(b.name));
        }
        return this.visit(n.body, inner);
      }
      case "lambda":
      case "invoke":
        return this.error(
          "FORMULA_UNKNOWN_FUNCTION",
          "LAMBDA is parsed, and evaluating it arrives in P2.",
          n.at,
        );
      case "call":
        this.checkCall(n);
        for (const arg of n.args) this.visit(arg, scope);
        return;
      default:
        return;
    }
  }

  private checkCall({ name, args, at }: CallNode): void {
    const { functions, providers, clock, random } = this.options;
    if (DYNAMIC.has(name)) {
      return this.error(
        "FORMULA_DYNAMIC_REFERENCE",
        `${name} is a dynamic reference, refused by default.`,
        at,
      );
    }
    if (!functions.allows(name)) {
      return this.error("FORMULA_REFUSED_FUNCTION", `${name} is refused by the host's function policy.`, at);
    }
    if (EXTERNAL.has(name)) {
      if (providers.has(name)) return;
      return this.error("FORMULA_REFUSED_FUNCTION", `${name} needs a provider, and none is registered.`, at);
    }
    if (CLOCK.has(name) && clock === null) {
      return this.error("FORMULA_NEEDS_CLOCK", `${name}() needs a host clock, and none is configured.`, at);
    }
    if (SEED.has(name) && random === null) {
      return this.error("FORMULA_NEEDS_SEED", `${name}() needs a host seed, and none is configured.`, at);
    }
    const spec = REGISTRY.get(name);
    if (spec === undefined) {
      const why =
        LATER.has(name) || SEED.has(name)
          ? "is a P1 function that arrives in a later slice; this engine does not evaluate it yet."
          : "is not a function this engine knows.";
      return this.error("FORMULA_UNKNOWN_FUNCTION", `${name} ${why}`, at);
    }
    const { min, max, parity } = spec;
    const count = args.length;
    const wrongParity = parity !== null && count % 2 !== (parity === "odd" ? 1 : 0);
    if (count >= min && (max === null || count <= max) && !wrongParity) return;
    const range = max === null ? `at least ${min}` : min === max ? `${min}` : `${min} to ${max}`;
    const pairs = parity === null ? "" : ` (${parity} count)`;
    this.error("FORMULA_ARITY", `${name} takes ${range} arguments${pairs}; it was given ${count}.`, at);
  }

  private coercionWarnings({ op, left, right }: BinaryNode): void {
    const currencies = new Set<string>();
    for (let side of [left, right]) {
      while (side.type === "paren") side = side.expr;
      if (side.type !== "name") continue;
      const resolved = this.workbook.resolve(side.name);
      if (resolved?.kind !== "input") continue;
      const input = this.workbook.inputs.get(resolved.binding)!;
      if (input.type === "text") {
        this.warn(
          "FORMULA_TYPE_COERCES",
          `${side.name} is declared text and is used in arithmetic; it will be read as a number.`,
        );
      }
      if (input.type === "money" && input.currency !== null) currencies.add(input.currency);
    }
    if ((op === "+" || op === "-") && currencies.size > 1) {
      this.warn(
        "FORMULA_CURRENCY_MIXED",
        `Money in ${[...currencies].join(" and ")} is added or subtracted without conversion.`,
      );
    }
  }
}

type Graph = ReadonlyMap<string, readonly string[]>;

/**
 * Every cycle, as a path closing on its first binding: the strongly connected
 * components (Tarjan), each path starting at its component's smallest binding.
 *
 * An explicit stack, not recursion: a request may chain thousands of formulas.
 */
function cycles(graph: Graph): string[][] {
  const index = new Map<string, number>();
  const low = new Map<string, number>();
  const open = new Set<string>();
  const stack: string[] = [];
  const out: string[][] = [];

  const enter = (node: string): { node: string; next: number } => {
    index.set(node, index.size);
    low.set(node, index.get(node)!);
    stack.push(node);
    open.add(node);
    return { node, next: 0 };
  };
  const lower = (node: string, to: number): void => void low.set(node, Math.min(low.get(node)!, to));

  for (const root of [...graph.keys()].sort(compareBytes)) {
    if (index.has(root)) continue;
    const frames = [enter(root)];
    while (frames.length > 0) {
      const frame = frames[frames.length - 1];
      const { node } = frame;
      const reads = graph.get(node)!;
      if (frame.next < reads.length) {
        const to = reads[frame.next++];
        if (!graph.has(to)) continue;
        if (!index.has(to)) frames.push(enter(to));
        else if (open.has(to)) lower(node, index.get(to)!);
        continue;
      }
      frames.pop();
      if (frames.length > 0) lower(frames[frames.length - 1].node, low.get(node)!);
      if (low.get(node) !== index.get(node)) continue;
      const component = stack.splice(stack.indexOf(node));
      for (const member of component) open.delete(member);
      component.sort(compareBytes);
      if (component.length > 1 || reads.includes(node)) out.push(cyclePath(component, graph));
    }
  }
  return out.sort((a, b) => compareBytes(a[0], b[0]));
}

function cyclePath(component: string[], graph: Graph): string[] {
  const [start] = component;
  const members = new Set(component);
  const path = [start];
  const seen = new Set(path);
  for (let current: string | undefined = start; current !== undefined; ) {
    const reads: readonly string[] = graph.get(current)!;
    if (reads.includes(start)) break;
    current = reads.find((to) => members.has(to) && !seen.has(to));
    if (current === undefined) break;
    path.push(current);
    seen.add(current);
  }
  return [...path, start];
}

/** The formulas the outputs need, dependencies first, in the order each formula reads them. */
export function evaluationOrder(outputs: Iterable<string>, graph: Graph): string[] {
  const order: string[] = [];
  const seen = new Set<string>();
  for (const root of [...outputs].sort(compareBytes)) {
    if (seen.has(root)) continue;
    seen.add(root);
    const frames = [{ node: root, next: 0 }];
    while (frames.length > 0) {
      const frame = frames[frames.length - 1];
      const to = graph.get(frame.node)?.[frame.next++];
      if (to === undefined) {
        order.push(frame.node);
        frames.pop();
      } else if (!seen.has(to)) {
        seen.add(to);
        frames.push({ node: to, next: 0 });
      }
    }
  }
  return order;
}
