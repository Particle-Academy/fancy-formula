/**
 * Recursive descent over SPEC.md section 3.3, lowest precedence first:
 *
 *   comparison (= <> < > <= >=)  left
 *   &                            left
 *   + -                          left
 *   * /                          left
 *   ^                            RIGHT
 *   postfix %                    once
 *   unary - +
 *   primary, references          (`:` lives inside the reference token)
 *
 * Depth is fancy-expr's definition, enforced on the way down (so `((((...`
 * never recurses past the limit) and on the way up (a binary chain is built in
 * a loop but is a deep tree).
 */
import { asciiUpper } from "../bytes";
import { FormulaError } from "../errors";
import type { AstNode, LambdaNode, LetNode } from "./ast";
import { tokenize, type Token } from "./lexer";

/** The left-associative levels, lowest precedence first. */
const LEVELS = [["=", "<>", "<", ">", "<=", ">="], ["&"], ["+", "-"], ["*", "/"]];

export function parse(source: string, maxDepth: number): AstNode {
  return new Parser(source, maxDepth).parse();
}

class Parser {
  private readonly tokens: Token[];
  private i = 0;
  private nest = 0;
  /** Depth of the node most recently finished. */
  private depth = 0;
  private nextId = 1;
  private inArray = false;

  constructor(
    private readonly source: string,
    private readonly maxDepth: number,
  ) {
    this.tokens = tokenize(source);
  }

  parse(): AstNode {
    if (this.peek().type === "eof") this.fail("Empty formula");
    const node = this.level(0);
    const rest = this.peek();
    if (rest.type !== "eof") this.fail(`Unexpected '${show(rest)}'`);
    return node;
  }

  private peek(): Token {
    return this.tokens[this.i];
  }

  private fail(reason: string, at = this.peek().at): never {
    throw new FormulaError(reason, this.source, at);
  }

  private isOp(...ops: string[]): boolean {
    const t = this.peek();
    return t.type === "op" && ops.includes(t.value);
  }

  /** The operator at the cursor when it is one of `ops`, consumed. */
  private takeOp(ops: string[]): { op: string; at: number } | null {
    const t = this.peek();
    if (t.type !== "op" || !ops.includes(t.value)) return null;
    this.i++;
    return { op: t.value, at: t.at };
  }

  private expectOp(op: string): void {
    if (this.takeOp([op]) !== null) return;
    const t = this.peek();
    this.fail(t.type === "eof" ? `Expected '${op}' before the end` : `Expected '${op}', found '${show(t)}'`);
  }

  private tooDeep(): FormulaError {
    return new FormulaError(
      `Formula nested too deeply: ${this.maxDepth} levels is the limit`,
      this.source,
      this.peek().at,
      "FORMULA_TOO_DEEP",
    );
  }

  private child(parse: () => AstNode): AstNode {
    this.nest++;
    try {
      if (this.nest >= this.maxDepth) throw this.tooDeep();
      return parse();
    } finally {
      this.nest--;
    }
  }

  private expression = (): AstNode => this.child(() => this.level(0));

  private finish(node: AstNode, depth: number): AstNode {
    if (depth > this.maxDepth) throw this.tooDeep();
    this.depth = depth;
    return node;
  }

  private level(k: number): AstNode {
    if (k === LEVELS.length) return this.power();
    let left = this.level(k + 1);
    for (let t = this.takeOp(LEVELS[k]); t !== null; t = this.takeOp(LEVELS[k])) {
      const leftDepth = this.depth;
      const right = this.level(k + 1);
      left = this.finish(
        { type: "binary", op: t.op, left, right, at: t.at },
        1 + Math.max(leftDepth, this.depth),
      );
    }
    return left;
  }

  private power(): AstNode {
    const left = this.percent();
    const t = this.takeOp(["^"]);
    if (t === null) return left;
    const leftDepth = this.depth;
    const right = this.child(() => this.power());
    return this.finish({ type: "binary", op: "^", left, right, at: t.at }, 1 + Math.max(leftDepth, this.depth));
  }

  private percent(): AstNode {
    const operand = this.unary();
    const t = this.takeOp(["%"]);
    if (t === null) return operand;
    if (this.isOp("%")) this.fail("Postfix % may be applied once");
    return this.finish({ type: "percent", operand, at: t.at }, 1 + this.depth);
  }

  private unary(): AstNode {
    const t = this.takeOp(["-", "+"]);
    if (t === null) return this.primary();
    const operand = this.child(() => this.unary());
    return this.finish({ type: "unary", op: t.op, operand, at: t.at }, 1 + this.depth);
  }

  private primary(): AstNode {
    const t = this.peek();
    const { at } = t;
    switch (t.type) {
      case "number":
        this.i++;
        return this.finish({ type: "number", value: Number(t.value), raw: asciiUpper(t.value), at }, 1);
      case "string":
      case "error":
        this.i++;
        return this.finish({ type: t.type, value: t.value, at }, 1);
      case "ref":
        this.i++;
        return this.finish({ type: "ref", ...t.value, at }, 1);
      case "ident": {
        this.i++;
        const upper = asciiUpper(t.value);
        if (this.isOp("(")) return this.call(upper, at);
        if (upper === "TRUE" || upper === "FALSE") {
          return this.finish({ type: "bool", value: upper === "TRUE", at }, 1);
        }
        return this.finish({ type: "name", name: t.value, at }, 1);
      }
      case "op":
        if (t.value === "(") {
          this.i++;
          const expr = this.expression();
          this.expectOp(")");
          return this.finish({ type: "paren", expr, at }, 1 + this.depth);
        }
        if (t.value === "{") return this.arrayLiteral();
        break;
      case "eof":
        return this.fail("Unexpected end of formula");
    }
    return this.fail(`Unexpected '${show(t)}'`);
  }

  private call(name: string, at: number): AstNode {
    const [args, depth] = this.arguments();
    let node: AstNode;
    if (name === "LET") node = this.letNode(args, at);
    else if (name === "LAMBDA") node = this.lambdaNode(args, at);
    else node = { type: "call", name, args, at, id: this.nextId++ };
    node = this.finish(node, depth);

    // LAMBDA(x, x + 1)(3): an immediate invocation.
    while (node.type === "lambda" && this.isOp("(")) {
      const calleeDepth = this.depth;
      const [invokeArgs, argDepth] = this.arguments();
      node = this.finish(
        { type: "invoke", callee: node, args: invokeArgs, at, id: this.nextId++ },
        Math.max(calleeDepth + 1, argDepth),
      );
    }
    return node;
  }

  /** `(` arguments `)`, with the depth of the call that holds them. */
  private arguments(): [AstNode[], number] {
    this.expectOp("(");
    if (this.takeOp([")"]) !== null) return [[], 1];
    const args: AstNode[] = [];
    let deepest = 0;
    do {
      if (this.isOp(",", ")")) {
        args.push({ type: "empty", at: this.peek().at });
        deepest = Math.max(deepest, 1);
      } else {
        args.push(this.expression());
        deepest = Math.max(deepest, this.depth);
      }
    } while (this.takeOp([","]) !== null);
    this.expectOp(")");
    return [args, 1 + deepest];
  }

  private letNode(args: AstNode[], at: number): LetNode {
    if (args.length < 3 || args.length % 2 === 0) {
      this.fail("LET takes name, value pairs and then a body", at);
    }
    const bindings: LetNode["bindings"] = [];
    for (let k = 0; k < args.length - 1; k += 2) {
      const name = args[k];
      if (name.type !== "name") return this.fail("LET names must be identifiers", name.at);
      bindings.push({ name: name.name, value: args[k + 1], at: name.at });
    }
    return { type: "let", bindings, body: args[args.length - 1], at };
  }

  private lambdaNode(args: AstNode[], at: number): LambdaNode {
    if (args.length === 0) this.fail("LAMBDA needs a body", at);
    const params = args
      .slice(0, -1)
      .map((p) => (p.type === "name" ? p.name : this.fail("LAMBDA parameters must be identifiers", p.at)));
    return { type: "lambda", params, body: args[args.length - 1], at };
  }

  /** `{1,2;3,4}`: `,` separates columns, `;` rows. Elements are expressions, never another array. */
  private arrayLiteral(): AstNode {
    const { at } = this.peek();
    if (this.inArray) this.fail("Unexpected '{' inside an array literal");
    this.i++;
    this.inArray = true;
    const rows: AstNode[][] = [[]];
    let deepest = 0;
    try {
      for (;;) {
        if (this.isOp(",", ";", "}")) this.fail("An array literal element is missing");
        rows[rows.length - 1].push(this.expression());
        deepest = Math.max(deepest, this.depth);
        const separator = this.takeOp([",", ";"]);
        if (separator === null) break;
        if (separator.op === ";") rows.push([]);
      }
      this.expectOp("}");
    } finally {
      this.inArray = false;
    }
    if (rows.some((row) => row.length !== rows[0].length)) {
      this.fail("Array literal rows must be the same length", at);
    }
    return this.finish({ type: "array", rows, at }, 1 + deepest);
  }
}

function show(t: Token): string {
  switch (t.type) {
    case "ref":
      return t.value.text;
    case "string":
      return `"${t.value}"`;
    case "eof":
      return "end";
    default:
      return t.value;
  }
}
