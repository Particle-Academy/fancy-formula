/** `at` is always a UTF-8 byte offset into the source. Calls carry an `id` the printer maps to a span. */

/** Coordinates of a reference: 1-based, an open side is null. `text` is as written, upper-cased. */
export interface RefShape {
  kind: "cell" | "range" | "cols" | "rows";
  text: string;
  r1: number | null;
  c1: number | null;
  r2: number | null;
  c2: number | null;
  sheet: string | null;
}

export interface NameNode {
  type: "name";
  name: string;
  at: number;
}
export type RefNode = { type: "ref" } & RefShape & { at: number };
export interface BinaryNode {
  type: "binary";
  op: string;
  left: AstNode;
  right: AstNode;
  at: number;
}
export interface ArrayNode {
  type: "array";
  rows: AstNode[][];
  at: number;
}
export interface CallNode {
  type: "call";
  /** Upper-case. */
  name: string;
  args: AstNode[];
  at: number;
  id: number;
}
export interface LetNode {
  type: "let";
  bindings: { name: string; value: AstNode; at: number }[];
  body: AstNode;
  at: number;
}
export interface LambdaNode {
  type: "lambda";
  params: string[];
  body: AstNode;
  at: number;
}
export interface InvokeNode {
  type: "invoke";
  callee: AstNode;
  args: AstNode[];
  at: number;
  id: number;
}

export type AstNode =
  | { type: "number"; value: number; raw: string; at: number }
  | { type: "string"; value: string; at: number }
  | { type: "bool"; value: boolean; at: number }
  | { type: "error"; value: string; at: number }
  | NameNode
  | RefNode
  /** An argument left empty (`INDEX(r,,1)`), distinct from an omitted one. */
  | { type: "empty"; at: number }
  | { type: "unary"; op: string; operand: AstNode; at: number }
  | { type: "percent"; operand: AstNode; at: number }
  | BinaryNode
  | { type: "paren"; expr: AstNode; at: number }
  | ArrayNode
  | CallNode
  | LetNode
  | LambdaNode
  | InvokeNode;
