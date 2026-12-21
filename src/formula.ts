import { asciiUpper, byteLength, compareBytes } from "./bytes";
import { FormulaError } from "./errors";
import { DYNAMIC, EXTERNAL, VOLATILE } from "./functions";
import type { AstNode } from "./syntax/ast";
import { parse } from "./syntax/parser";
import { canonicalRef, print, type Printed, type Span } from "./syntax/printer";
import type { FormulaReferences } from "./types";

export const DEFAULT_MAX_BYTES = 8192;
export const DEFAULT_MAX_DEPTH = 64;

/**
 * A parsed formula. Parsing needs no data and either succeeds or THROWS a
 * `FormulaError` with a stable code: a malformed formula never becomes a value.
 *
 * ```ts
 * const f = Formula.parse("=vlookup(qty,price_breaks,2,TRUE)");
 * f.normalized();   // "=VLOOKUP(qty, price_breaks, 2, TRUE)"
 * f.references();   // { names: ["price_breaks", "qty"], functions: ["VLOOKUP"], ... }
 * ```
 */
export class Formula {
  #printed: Printed | null = null;
  #references: FormulaReferences | null = null;

  private constructor(
    readonly source: string,
    private readonly tree: AstNode,
  ) {}

  /** @throws FormulaError FORMULA_SYNTAX, FORMULA_TOO_LONG or FORMULA_TOO_DEEP */
  static parse(source: string, maxBytes = DEFAULT_MAX_BYTES, maxDepth = DEFAULT_MAX_DEPTH): Formula {
    // Length FIRST, in UTF-8 bytes, before a token is read.
    if (byteLength(source) > maxBytes) {
      throw new FormulaError(
        `Formula too long: the limit is ${maxBytes} UTF-8 bytes`,
        source,
        0,
        "FORMULA_TOO_LONG",
      );
    }
    return new Formula(source, parse(source, maxDepth));
  }

  /** Canonical text: leading `=`, upper-case function names, `, ` between arguments. */
  normalized(): string {
    return this.printed().text;
  }

  /** Call id => [start, end) byte span in `normalized()`. */
  spans(): ReadonlyMap<number, Span> {
    return this.printed().spans;
  }

  private printed(): Printed {
    return (this.#printed ??= print(this.tree));
  }

  /** The JSON-able AST: each node with `type` and `at`, a byte offset into the source. */
  ast(): AstNode {
    return this.tree;
  }

  /**
   * What the formula reads, as a static question with no data and no run. Every
   * list is sorted and unique; every branch is read; LET and LAMBDA names are
   * not references.
   */
  references(): FormulaReferences {
    return (this.#references ??= collect(this.tree));
  }
}

function collect(tree: AstNode): FormulaReferences {
  const names = new Set<string>();
  const cells = new Set<string>();
  const ranges = new Set<string>();
  const functions = new Set<string>();

  const visit = (node: AstNode, scope: ReadonlySet<string>): void => {
    const all = (nodes: AstNode[]): void => nodes.forEach((n) => visit(n, scope));
    switch (node.type) {
      case "name":
        if (!scope.has(asciiUpper(node.name))) names.add(node.name);
        return;
      case "ref":
        (node.kind === "cell" ? cells : ranges).add(canonicalRef(node));
        return;
      case "unary":
      case "percent":
        return visit(node.operand, scope);
      case "binary":
        visit(node.left, scope);
        return visit(node.right, scope);
      case "paren":
        return visit(node.expr, scope);
      case "array":
        return node.rows.forEach(all);
      case "call":
        functions.add(node.name);
        return all(node.args);
      case "let": {
        functions.add("LET");
        const inner = new Set(scope);
        for (const b of node.bindings) {
          visit(b.value, inner);
          inner.add(asciiUpper(b.name));
        }
        return visit(node.body, inner);
      }
      case "lambda":
        functions.add("LAMBDA");
        return visit(node.body, new Set([...scope, ...node.params.map(asciiUpper)]));
      case "invoke":
        visit(node.callee, scope);
        return all(node.args);
    }
  };
  visit(tree, new Set());

  const sorted = (keys: Iterable<string>): string[] => [...keys].sort(compareBytes);
  const calls = sorted(functions);
  return {
    names: sorted(names),
    cells: sorted(cells),
    ranges: sorted(ranges),
    functions: calls,
    volatile: calls.filter((f) => VOLATILE.has(f)),
    external: calls.filter((f) => EXTERNAL.has(f)),
    dynamic: calls.some((f) => DYNAMIC.has(f)),
  };
}
