/**
 * The canonical text of an AST: a leading `=`, upper-case function names, `, `
 * between arguments, a space either side of a binary operator, the source's own
 * parentheses kept. While printing it records each call's [start, end) BYTE
 * span, which is what a trace step's `span` points into.
 */
import { byteLength } from "../bytes";
import type { AstNode, RefShape } from "./ast";

export type Span = [start: number, end: number];

export interface Printed {
  text: string;
  /** Call id => span. */
  spans: Map<number, Span>;
}

export function print(ast: AstNode): Printed {
  const parts: string[] = ["="];
  const spans = new Map<number, Span>();
  let at = 1;

  const put = (text: string): void => {
    parts.push(text);
    at += byteLength(text);
  };
  const list = (nodes: AstNode[]): void => {
    nodes.forEach((n, k) => {
      if (k > 0) put(", ");
      node(n);
    });
  };
  const spanned = (id: number, write: () => void): void => {
    const start = at;
    write();
    spans.set(id, [start, at]);
  };
  const node = (n: AstNode): void => {
    switch (n.type) {
      case "number":
        return put(n.raw);
      case "string":
        return put(`"${n.value.replaceAll('"', '""')}"`);
      case "bool":
        return put(n.value ? "TRUE" : "FALSE");
      case "error":
        return put(n.value);
      case "ref":
        return put(sheetPrefix(n.sheet) + n.text);
      case "name":
        return put(n.name);
      case "empty":
        return;
      case "unary":
        put(n.op);
        return node(n.operand);
      case "percent":
        node(n.operand);
        return put("%");
      case "binary":
        node(n.left);
        put(` ${n.op} `);
        return node(n.right);
      case "paren":
        put("(");
        node(n.expr);
        return put(")");
      case "array":
        put("{");
        n.rows.forEach((row, r) => {
          if (r > 0) put("; ");
          list(row);
        });
        return put("}");
      case "call":
        return spanned(n.id, () => {
          put(`${n.name}(`);
          list(n.args);
          put(")");
        });
      case "let":
        put("LET(");
        for (const b of n.bindings) {
          put(`${b.name}, `);
          node(b.value);
          put(", ");
        }
        node(n.body);
        return put(")");
      case "lambda":
        put(`LAMBDA(${n.params.map((p) => `${p}, `).join("")}`);
        node(n.body);
        return put(")");
      case "invoke":
        return spanned(n.id, () => {
          node(n.callee);
          put("(");
          list(n.args);
          put(")");
        });
    }
  };

  node(ast);
  return { text: parts.join(""), spans };
}

/** The reference without `$` markers: what `references()` lists and a trace names. */
export function canonicalRef(ref: Pick<RefShape, "sheet" | "text">): string {
  return sheetPrefix(ref.sheet) + ref.text.replaceAll("$", "");
}

function sheetPrefix(sheet: string | null): string {
  return sheet === null ? "" : `${quoteSheet(sheet)}!`;
}

export function quoteSheet(sheet: string): string {
  // `\n?`: PHP's `$` matches before a final newline, so such a name prints bare there.
  return /^[A-Za-z_][A-Za-z0-9_]*\n?$/.test(sheet) ? sheet : `'${sheet.replaceAll("'", "''")}'`;
}
