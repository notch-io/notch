/**
 * Deterministic, sandbox-free AST expression evaluator for `={{ ... }}` templates.
 *
 * Replaces `node:vm` and `eval()` with a recursive-descent parser and whitelisted
 * runtime scope so runaway loops and prototype-chain escapes are impossible.
 *
 * @module @notch/workflow/expressions
 */

import type {
  INodeExecutionData,
  JsonObject,
  JsonValue,
} from "../types/index.ts";

/** Context provided to `evaluateExpression()` for a single item. */
export interface IExpressionContext {
  /** Current item's JSON object (`$json`). */
  json: JsonObject;
  /** Current execution item (`$item`). */
  item: INodeExecutionData;
  /** Current execution run ID (`$runId`). */
  runId: string;
  /** ISO timestamp for the current run (`$now`). */
  now: string;
  /** Read-only environment variables (`$env`). */
  env: Record<string, string | undefined>;
  /** Read-only credential map (`$creds`). */
  creds: Record<string, JsonValue>;
  /** Lookup function for upstream node outputs (`$('NodeName')`). */
  getNodeOutput: (nodeName: string) => INodeExecutionData[] | undefined;
  /** Optional paired-item resolver for `$('NodeName').item`. */
  getPairedItem?: (nodeName: string) => INodeExecutionData | undefined;
}

type TokenType =
  "number" | "string" | "boolean" | "null" | "ident" | "op" | "punct" | "eof";

interface Token {
  type: TokenType;
  value: string;
}

type AstNode =
  | { kind: "literal"; value: unknown }
  | { kind: "ident"; name: string }
  | { kind: "array"; elements: AstNode[] }
  | { kind: "object"; entries: Array<{ key: string; value: AstNode }> }
  | {
      kind: "member";
      object: AstNode;
      property: string;
      optional: boolean;
    }
  | {
      kind: "index";
      object: AstNode;
      index: AstNode;
      optional: boolean;
    }
  | { kind: "call"; callee: AstNode; args: AstNode[] }
  | { kind: "unary"; op: "!" | "-" | "+"; argument: AstNode }
  | { kind: "binary"; op: string; left: AstNode; right: AstNode }
  | { kind: "ternary"; test: AstNode; consequent: AstNode; alternate: AstNode };

const blockedPropertyNames = new Set([
  "__proto__",
  "constructor",
  "prototype",
  "__defineGetter__",
  "__defineSetter__",
  "__lookupGetter__",
  "__lookupSetter__",
]);

const maxExpressionLength = 8192;

/**
 * Extracts all upstream node names referenced via `$('NodeName')` or `$("NodeName")`
 * inside a parameter value tree.
 *
 * @param value - Parameter value (string, array, or object).
 * @returns Deduplicated array of referenced node names.
 */
export function extractBackReferences(value: JsonValue): string[] {
  const refs = new Set<string>();
  collectBackRefs(value, refs);
  return [...refs];
}

function collectBackRefs(value: JsonValue, refs: Set<string>): void {
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!trimmed.startsWith("={{") || !trimmed.endsWith("}}")) {
      return;
    }
    const expr = trimmed.slice(3, -2);
    const pattern = /\$\(\s*(['"])([^'"]+)\1\s*\)/g;
    let match: RegExpExecArray | null;
    while ((match = pattern.exec(expr)) !== null) {
      const nodeName = match[2];
      if (nodeName) {
        refs.add(nodeName);
      }
    }
    return;
  }

  if (Array.isArray(value)) {
    for (const item of value) {
      collectBackRefs(item, refs);
    }
    return;
  }

  if (typeof value === "object" && value !== null) {
    for (const entry of Object.values(value)) {
      collectBackRefs(entry, refs);
    }
  }
}

/**
 * Validates `={{ ... }}` expression syntax and checks for blocked property accesses
 * at compile time without executing the expression.
 *
 * @param template - Raw string parameter value.
 */
export function validateExpressionSyntax(template: string): void {
  const trimmed = template.trim();
  if (!trimmed.startsWith("={{") || !trimmed.endsWith("}}")) {
    return;
  }

  const source = trimmed.slice(3, -2).trim();
  if (source.length === 0) {
    return;
  }
  if (source.length > maxExpressionLength) {
    throw new Error(
      `Expression exceeds maximum length (${source.length} > ${maxExpressionLength})`,
    );
  }

  const tokens = tokenize(source);
  const ast = new ExpressionParser(tokens).parse();
  assertSafeAst(ast);
}

function assertSafeAst(node: AstNode): void {
  switch (node.kind) {
    case "literal":
    case "ident":
      return;
    case "array":
      for (const el of node.elements) assertSafeAst(el);
      return;
    case "object":
      for (const entry of node.entries) {
        if (blockedPropertyNames.has(entry.key)) {
          throw new Error(`Blocked property name "${entry.key}"`);
        }
        assertSafeAst(entry.value);
      }
      return;
    case "member":
      if (blockedPropertyNames.has(node.property)) {
        throw new Error(`Blocked property access "${node.property}"`);
      }
      assertSafeAst(node.object);
      return;
    case "index":
      assertSafeAst(node.object);
      assertSafeAst(node.index);
      return;
    case "call":
      assertSafeAst(node.callee);
      for (const arg of node.args) assertSafeAst(arg);
      return;
    case "unary":
      assertSafeAst(node.argument);
      return;
    case "binary":
      assertSafeAst(node.left);
      assertSafeAst(node.right);
      return;
    case "ternary":
      assertSafeAst(node.test);
      assertSafeAst(node.consequent);
      assertSafeAst(node.alternate);
      return;
  }
}

/**
 * Evaluates a `={{ ... }}` expression string, or returns non-expression strings unchanged.
 *
 * @param template - Parameter value or `={{ ... }}` expression.
 * @param context - Item-scoped evaluation context.
 * @returns Evaluated result.
 */
export function evaluateExpression(
  template: string,
  context: IExpressionContext,
): unknown {
  const trimmed = template.trim();
  if (!trimmed.startsWith("={{") || !trimmed.endsWith("}}")) {
    return template;
  }

  const source = trimmed.slice(3, -2).trim();
  if (source.length === 0) {
    return "";
  }
  if (source.length > maxExpressionLength) {
    throw new Error(
      `Expression exceeds maximum length (${source.length} > ${maxExpressionLength})`,
    );
  }

  const tokens = tokenize(source);
  const parser = new ExpressionParser(tokens);
  const ast = parser.parse();
  const result = evaluateAst(ast, context);
  if (
    typeof result === "function" ||
    (typeof result === "object" &&
      result !== null &&
      (globalNamespaceTag.has(result) || nodeAccessorBrand.has(result)))
  ) {
    throw new Error("Expression cannot return a function or internal accessor");
  }
  return result;
}

function tokenize(source: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;

  while (i < source.length) {
    const ch = source[i]!;
    if (/\s/.test(ch)) {
      i++;
      continue;
    }

    // String literal
    if (ch === "'" || ch === '"' || ch === "`") {
      const quote = ch;
      i++;
      let str = "";
      let closed = false;
      while (i < source.length) {
        const curr = source[i]!;
        if (curr === "\\") {
          i++;
          const next = source[i];
          if (next === undefined) {
            throw new Error("Unterminated escape sequence in expression");
          }
          str += unescapeChar(next);
          i++;
          continue;
        }
        if (curr === quote) {
          closed = true;
          i++;
          break;
        }
        str += curr;
        i++;
      }
      if (!closed) {
        throw new Error("Unterminated string literal in expression");
      }
      tokens.push({ type: "string", value: str });
      continue;
    }

    // Number literal
    if (/[0-9]/.test(ch)) {
      let num = "";
      while (i < source.length && /[0-9.]/.test(source[i]!)) {
        num += source[i]!;
        i++;
      }
      if (Number.isNaN(Number(num))) {
        throw new Error(`Invalid numeric literal "${num}"`);
      }
      tokens.push({ type: "number", value: num });
      continue;
    }

    // Identifier / keyword
    if (/[a-zA-Z_$]/.test(ch)) {
      let ident = "";
      while (i < source.length && /[a-zA-Z0-9_$]/.test(source[i]!)) {
        ident += source[i]!;
        i++;
      }
      if (ident === "true" || ident === "false") {
        tokens.push({ type: "boolean", value: ident });
      } else if (ident === "null") {
        tokens.push({ type: "null", value: ident });
      } else {
        tokens.push({ type: "ident", value: ident });
      }
      continue;
    }

    // Multi-character operators
    const three = source.slice(i, i + 3);
    if (three === "===" || three === "!==") {
      tokens.push({ type: "op", value: three });
      i += 3;
      continue;
    }

    const two = source.slice(i, i + 2);
    if (
      two === "==" ||
      two === "!=" ||
      two === "<=" ||
      two === ">=" ||
      two === "&&" ||
      two === "||" ||
      two === "??" ||
      two === "?."
    ) {
      tokens.push({
        type: two === "?." ? "punct" : "op",
        value: two,
      });
      i += 2;
      continue;
    }

    // Single-character operators
    if ("+-*/%<>!".includes(ch)) {
      tokens.push({ type: "op", value: ch });
      i++;
      continue;
    }

    // Punctuation
    if ("()[]{}.,?:".includes(ch)) {
      tokens.push({ type: "punct", value: ch });
      i++;
      continue;
    }

    throw new Error(`Unexpected character "${ch}" in expression`);
  }

  tokens.push({ type: "eof", value: "" });
  return tokens;
}

function unescapeChar(ch: string): string {
  switch (ch) {
    case "n":
      return "\n";
    case "r":
      return "\r";
    case "t":
      return "\t";
    case "\\":
      return "\\";
    case "'":
      return "'";
    case '"':
      return '"';
    default:
      return ch;
  }
}

class ExpressionParser {
  private pos = 0;

  constructor(private readonly tokens: Token[]) {}

  parse(): AstNode {
    const expr = this.parseTernary();
    if (this.peek().type !== "eof") {
      throw new Error(`Unexpected token "${this.peek().value}" in expression`);
    }
    return expr;
  }

  private peek(): Token {
    return this.tokens[this.pos] ?? { type: "eof", value: "" };
  }

  private consume(): Token {
    const token = this.peek();
    this.pos++;
    return token;
  }

  private match(type: TokenType, value?: string): boolean {
    const token = this.peek();
    if (token.type !== type) {
      return false;
    }
    if (value !== undefined && token.value !== value) {
      return false;
    }
    this.pos++;
    return true;
  }

  private expect(type: TokenType, value?: string): Token {
    const token = this.peek();
    if (token.type !== type || (value !== undefined && token.value !== value)) {
      throw new Error(
        `Expected ${value ?? type}, got "${token.value || token.type}"`,
      );
    }
    this.pos++;
    return token;
  }

  private parseTernary(): AstNode {
    const test = this.parseNullish();
    if (this.match("punct", "?")) {
      const consequent = this.parseTernary();
      this.expect("punct", ":");
      const alternate = this.parseTernary();
      return { kind: "ternary", test, consequent, alternate };
    }
    return test;
  }

  private parseNullish(): AstNode {
    let left = this.parseOr();
    while (this.match("op", "??")) {
      left = { kind: "binary", op: "??", left, right: this.parseOr() };
    }
    return left;
  }

  private parseOr(): AstNode {
    let left = this.parseAnd();
    while (this.match("op", "||")) {
      left = { kind: "binary", op: "||", left, right: this.parseAnd() };
    }
    return left;
  }

  private parseAnd(): AstNode {
    let left = this.parseEquality();
    while (this.match("op", "&&")) {
      left = { kind: "binary", op: "&&", left, right: this.parseEquality() };
    }
    return left;
  }

  private parseEquality(): AstNode {
    let left = this.parseRelational();
    while (
      this.peek().type === "op" &&
      (this.peek().value === "===" ||
        this.peek().value === "!==" ||
        this.peek().value === "==" ||
        this.peek().value === "!=")
    ) {
      const op = this.consume().value;
      left = { kind: "binary", op, left, right: this.parseRelational() };
    }
    return left;
  }

  private parseRelational(): AstNode {
    let left = this.parseAdditive();
    while (
      this.peek().type === "op" &&
      (this.peek().value === "<" ||
        this.peek().value === "<=" ||
        this.peek().value === ">" ||
        this.peek().value === ">=")
    ) {
      const op = this.consume().value;
      left = { kind: "binary", op, left, right: this.parseAdditive() };
    }
    return left;
  }

  private parseAdditive(): AstNode {
    let left = this.parseMultiplicative();
    while (
      this.peek().type === "op" &&
      (this.peek().value === "+" || this.peek().value === "-")
    ) {
      const op = this.consume().value;
      left = { kind: "binary", op, left, right: this.parseMultiplicative() };
    }
    return left;
  }

  private parseMultiplicative(): AstNode {
    let left = this.parseUnary();
    while (
      this.peek().type === "op" &&
      (this.peek().value === "*" ||
        this.peek().value === "/" ||
        this.peek().value === "%")
    ) {
      const op = this.consume().value;
      left = { kind: "binary", op, left, right: this.parseUnary() };
    }
    return left;
  }

  private parseUnary(): AstNode {
    if (
      this.peek().type === "op" &&
      (this.peek().value === "!" ||
        this.peek().value === "-" ||
        this.peek().value === "+")
    ) {
      const op = this.consume().value as "!" | "-" | "+";
      return { kind: "unary", op, argument: this.parseUnary() };
    }
    return this.parsePostfix();
  }

  private parsePostfix(): AstNode {
    let expr = this.parsePrimary();

    while (true) {
      if (this.match("punct", ".")) {
        const prop = this.expect("ident").value;
        expr = {
          kind: "member",
          object: expr,
          property: prop,
          optional: false,
        };
      } else if (this.match("punct", "?.")) {
        if (this.match("punct", "[")) {
          const index = this.parseTernary();
          this.expect("punct", "]");
          expr = { kind: "index", object: expr, index, optional: true };
        } else {
          const prop = this.expect("ident").value;
          expr = {
            kind: "member",
            object: expr,
            property: prop,
            optional: true,
          };
        }
      } else if (this.match("punct", "[")) {
        const index = this.parseTernary();
        this.expect("punct", "]");
        expr = { kind: "index", object: expr, index, optional: false };
      } else if (this.match("punct", "(")) {
        const args: AstNode[] = [];
        if (!this.match("punct", ")")) {
          do {
            args.push(this.parseTernary());
          } while (this.match("punct", ","));
          this.expect("punct", ")");
        }
        expr = { kind: "call", callee: expr, args };
      } else {
        break;
      }
    }

    return expr;
  }

  private parsePrimary(): AstNode {
    const token = this.peek();

    if (token.type === "number") {
      this.consume();
      return { kind: "literal", value: Number(token.value) };
    }
    if (token.type === "string") {
      this.consume();
      return { kind: "literal", value: token.value };
    }
    if (token.type === "boolean") {
      this.consume();
      return { kind: "literal", value: token.value === "true" };
    }
    if (token.type === "null") {
      this.consume();
      return { kind: "literal", value: null };
    }
    if (token.type === "ident") {
      this.consume();
      return { kind: "ident", name: token.value };
    }

    if (this.match("punct", "(")) {
      const inner = this.parseTernary();
      this.expect("punct", ")");
      return inner;
    }

    if (this.match("punct", "[")) {
      const elements: AstNode[] = [];
      if (!this.match("punct", "]")) {
        do {
          elements.push(this.parseTernary());
        } while (this.match("punct", ","));
        this.expect("punct", "]");
      }
      return { kind: "array", elements };
    }

    if (this.match("punct", "{")) {
      const entries: Array<{ key: string; value: AstNode }> = [];
      if (!this.match("punct", "}")) {
        do {
          const keyToken = this.peek();
          if (keyToken.type !== "ident" && keyToken.type !== "string") {
            throw new Error(`Invalid object key "${keyToken.value}"`);
          }
          this.consume();
          this.expect("punct", ":");
          const value = this.parseTernary();
          entries.push({ key: keyToken.value, value });
        } while (this.match("punct", ","));
        this.expect("punct", "}");
      }
      return { kind: "object", entries };
    }

    throw new Error(`Unexpected token "${token.value || token.type}"`);
  }
}

type GlobalMethodTable = Record<string, (...args: unknown[]) => unknown>;

const safeGlobalNamespaces: Record<string, GlobalMethodTable> = Object.assign(
  Object.create(null) as Record<string, GlobalMethodTable>,
  {
    Math: Object.assign(Object.create(null) as GlobalMethodTable, {
      abs: (x: unknown) => Math.abs(Number(x)),
      ceil: (x: unknown) => Math.ceil(Number(x)),
      floor: (x: unknown) => Math.floor(Number(x)),
      max: (...args: unknown[]) => Math.max(...args.map(Number)),
      min: (...args: unknown[]) => Math.min(...args.map(Number)),
      round: (x: unknown) => Math.round(Number(x)),
    }),
    JSON: Object.assign(Object.create(null) as GlobalMethodTable, {
      stringify: (v: unknown, ...rest: unknown[]) =>
        JSON.stringify(
          v,
          rest[0] as Parameters<typeof JSON.stringify>[1],
          rest[1] as Parameters<typeof JSON.stringify>[2],
        ),
      parse: (v: unknown) => JSON.parse(String(v)),
    }),
    Object: Object.assign(Object.create(null) as GlobalMethodTable, {
      keys: (obj: unknown) =>
        obj !== null && typeof obj === "object" ? Object.keys(obj) : [],
      values: (obj: unknown) =>
        obj !== null && typeof obj === "object" ? Object.values(obj) : [],
    }),
    Date: Object.assign(Object.create(null) as GlobalMethodTable, {
      now: () => Date.now(),
    }),
    Array: Object.assign(Object.create(null) as GlobalMethodTable, {
      isArray: (v: unknown) => Array.isArray(v),
    }),
  },
);

const safeGlobalFunctions: Record<string, (...args: unknown[]) => unknown> =
  Object.assign(
    Object.create(null) as Record<string, (...args: unknown[]) => unknown>,
    {
      Number: (v: unknown) => Number(v),
      String: (v: unknown) => String(v),
      Boolean: (v: unknown) => Boolean(v),
    },
  );

interface INodeAccessor {
  readonly item: unknown;
  readonly first: () => unknown;
  readonly last: () => unknown;
  readonly all: () => unknown[];
}

const nodeAccessorBrand = new WeakSet<object>();
const globalNamespaceTag = new WeakMap<object, GlobalMethodTable>();
const globalNamespaceSentinels: Record<string, object> = Object.create(
  null,
) as Record<string, object>;
for (const [nsName, table] of Object.entries(safeGlobalNamespaces)) {
  const sentinel = Object.freeze(Object.create(null) as object);
  globalNamespaceTag.set(sentinel, table);
  globalNamespaceSentinels[nsName] = sentinel;
}

const safeStringMethods: Record<
  string,
  (receiver: string, ...args: unknown[]) => unknown
> = Object.assign(
  Object.create(null) as Record<
    string,
    (receiver: string, ...args: unknown[]) => unknown
  >,
  {
    trim: (s: string) => s.trim(),
    toLowerCase: (s: string) => s.toLowerCase(),
    toUpperCase: (s: string) => s.toUpperCase(),
    includes: (s: string, search: unknown, pos?: unknown) =>
      s.includes(String(search), pos !== undefined ? Number(pos) : undefined),
    startsWith: (s: string, search: unknown, pos?: unknown) =>
      s.startsWith(String(search), pos !== undefined ? Number(pos) : undefined),
    endsWith: (s: string, search: unknown, len?: unknown) =>
      s.endsWith(String(search), len !== undefined ? Number(len) : undefined),
    slice: (s: string, start?: unknown, end?: unknown) =>
      s.slice(
        start !== undefined ? Number(start) : undefined,
        end !== undefined ? Number(end) : undefined,
      ),
    split: (s: string, sep?: unknown, limit?: unknown) =>
      s.split(
        sep !== undefined ? String(sep) : "",
        limit !== undefined ? Number(limit) : undefined,
      ),
    replace: (s: string, search: unknown, rep: unknown) =>
      s.replace(String(search), String(rep)),
    replaceAll: (s: string, search: unknown, rep: unknown) =>
      s.replaceAll(String(search), String(rep)),
  },
);

const safeArrayMethods: Record<
  string,
  (receiver: unknown[], ...args: unknown[]) => unknown
> = Object.assign(
  Object.create(null) as Record<
    string,
    (receiver: unknown[], ...args: unknown[]) => unknown
  >,
  {
    includes: (arr: unknown[], item: unknown, fromIndex?: unknown) =>
      arr.includes(
        item,
        fromIndex !== undefined ? Number(fromIndex) : undefined,
      ),
    join: (arr: unknown[], sep?: unknown) =>
      arr.join(sep !== undefined ? String(sep) : undefined),
    slice: (arr: unknown[], start?: unknown, end?: unknown) =>
      arr.slice(
        start !== undefined ? Number(start) : undefined,
        end !== undefined ? Number(end) : undefined,
      ),
  },
);

function readOwnProperty(target: unknown, key: string | number): unknown {
  if (typeof key === "string" && blockedPropertyNames.has(key)) {
    throw new Error(`Blocked property access "${key}"`);
  }

  if (typeof target === "string") {
    if (key === "length") return target.length;
    const idx =
      typeof key === "number" ? key : /^\d+$/.test(key) ? Number(key) : -1;
    if (Number.isInteger(idx) && idx >= 0 && idx < target.length) {
      return target[idx];
    }
    return undefined;
  }

  if (Array.isArray(target)) {
    if (key === "length") return target.length;
    const idx =
      typeof key === "number" ? key : /^\d+$/.test(key) ? Number(key) : -1;
    if (
      Number.isInteger(idx) &&
      idx >= 0 &&
      idx < target.length &&
      Object.hasOwn(target, idx)
    ) {
      return target[idx];
    }
    return undefined;
  }

  if (typeof target === "object" && target !== null) {
    if (globalNamespaceTag.has(target)) {
      throw new Error(`Cannot read property "${String(key)}" as a value`);
    }
    const propKey = String(key);
    if (nodeAccessorBrand.has(target)) {
      if (propKey !== "item") {
        throw new Error(
          `Cannot read node accessor property "${propKey}" as a value`,
        );
      }
      return (target as INodeAccessor).item;
    }
    if (!Object.hasOwn(target, propKey)) {
      return undefined;
    }
    return (target as Record<string, unknown>)[propKey];
  }

  return undefined;
}

function evaluateAst(node: AstNode, ctx: IExpressionContext): unknown {
  switch (node.kind) {
    case "literal":
      return node.value;

    case "ident":
      return resolveIdentifier(node.name, ctx);

    case "array":
      return node.elements.map((el) => evaluateAst(el, ctx));

    case "object": {
      const obj: Record<string, unknown> = {};
      for (const entry of node.entries) {
        if (blockedPropertyNames.has(entry.key)) {
          throw new Error(`Blocked property name "${entry.key}"`);
        }
        Object.defineProperty(obj, entry.key, {
          value: evaluateAst(entry.value, ctx),
          enumerable: true,
          writable: true,
          configurable: true,
        });
      }
      return obj;
    }

    case "member": {
      if (blockedPropertyNames.has(node.property)) {
        throw new Error(`Blocked property access "${node.property}"`);
      }
      const target = evaluateAst(node.object, ctx);
      if (target === null || target === undefined) {
        if (node.optional) {
          return undefined;
        }
        throw new Error(
          `Cannot read property "${node.property}" of ${String(target)}`,
        );
      }
      return readOwnProperty(target, node.property);
    }

    case "index": {
      const target = evaluateAst(node.object, ctx);
      const key = evaluateAst(node.index, ctx);
      if (typeof key !== "string" && typeof key !== "number") {
        throw new Error(
          `Index key must be a string or number, got ${typeof key}`,
        );
      }
      if (typeof key === "number" && !Number.isFinite(key)) {
        throw new Error("Index key must be a finite number");
      }
      if (typeof key === "string" && blockedPropertyNames.has(key)) {
        throw new Error(`Blocked property access "${key}"`);
      }
      if (target === null || target === undefined) {
        if (node.optional) {
          return undefined;
        }
        throw new Error(`Cannot index ${String(target)}`);
      }
      return readOwnProperty(target, key);
    }

    case "call":
      return evaluateCall(node.callee, node.args, ctx);

    case "unary": {
      const val = evaluateAst(node.argument, ctx);
      if (node.op === "!") return !val;
      if (node.op === "-") return -Number(val);
      return +Number(val);
    }

    case "binary":
      return evaluateBinary(node.op, node.left, node.right, ctx);

    case "ternary":
      return evaluateAst(node.test, ctx)
        ? evaluateAst(node.consequent, ctx)
        : evaluateAst(node.alternate, ctx);
  }
}

function resolveIdentifier(name: string, ctx: IExpressionContext): unknown {
  switch (name) {
    case "$json":
      return ctx.json;
    case "$item":
      return ctx.item;
    case "$runId":
      return ctx.runId;
    case "$now":
      return ctx.now;
    case "$env":
      return ctx.env;
    case "$creds":
    case "$secrets":
      return ctx.creds;
    default:
      if (Object.hasOwn(globalNamespaceSentinels, name)) {
        return globalNamespaceSentinels[name];
      }
      return undefined;
  }
}

function createNodeAccessor(
  nodeName: string,
  ctx: IExpressionContext,
): INodeAccessor {
  const items = ctx.getNodeOutput(nodeName);
  const paired = ctx.getPairedItem?.(nodeName);
  const accessor: INodeAccessor = {
    item: paired,
    first: () => items?.[0],
    last: () =>
      items && items.length > 0 ? items[items.length - 1] : undefined,
    all: () => items ?? [],
  };
  nodeAccessorBrand.add(accessor);
  return accessor;
}

function evaluateCall(
  callee: AstNode,
  argNodes: AstNode[],
  ctx: IExpressionContext,
): unknown {
  const args = argNodes.map((arg) => evaluateAst(arg, ctx));

  if (callee.kind === "ident") {
    if (callee.name === "$") {
      if (args.length === 0) {
        throw new Error("$() requires a node name argument");
      }
      return createNodeAccessor(String(args[0]), ctx);
    }
    if (Object.hasOwn(safeGlobalFunctions, callee.name)) {
      return safeGlobalFunctions[callee.name]!(...args);
    }
    throw new Error(`"${callee.name}" is not a callable function`);
  }

  if (callee.kind === "member") {
    if (blockedPropertyNames.has(callee.property)) {
      throw new Error(`Blocked method call "${callee.property}"`);
    }
    const receiver = evaluateAst(callee.object, ctx);
    if (receiver === null || receiver === undefined) {
      if (callee.optional) {
        return undefined;
      }
      throw new Error(
        `Cannot call "${callee.property}" on ${String(receiver)}`,
      );
    }

    if (typeof receiver === "string") {
      if (!Object.hasOwn(safeStringMethods, callee.property)) {
        throw new Error(`String method "${callee.property}" is not allowed`);
      }
      return safeStringMethods[callee.property]!(receiver, ...args);
    }

    if (Array.isArray(receiver)) {
      if (!Object.hasOwn(safeArrayMethods, callee.property)) {
        throw new Error(`Array method "${callee.property}" is not allowed`);
      }
      return safeArrayMethods[callee.property]!(receiver, ...args);
    }

    if (typeof receiver === "object") {
      const nsTable = globalNamespaceTag.get(receiver);
      if (nsTable) {
        if (!Object.hasOwn(nsTable, callee.property)) {
          throw new Error(`"${callee.property}" is not a callable function`);
        }
        return nsTable[callee.property]!(...args);
      }

      if (nodeAccessorBrand.has(receiver)) {
        const accessor = receiver as INodeAccessor;
        if (callee.property === "first") return accessor.first();
        if (callee.property === "last") return accessor.last();
        if (callee.property === "all") return accessor.all();
        throw new Error(`"${callee.property}" is not a callable function`);
      }
    }

    throw new Error(`"${callee.property}" is not a callable function`);
  }

  throw new Error("Target is not a callable function");
}

function evaluateBinary(
  op: string,
  leftNode: AstNode,
  rightNode: AstNode,
  ctx: IExpressionContext,
): unknown {
  if (op === "&&") {
    const l = evaluateAst(leftNode, ctx);
    return l ? evaluateAst(rightNode, ctx) : l;
  }
  if (op === "||") {
    const l = evaluateAst(leftNode, ctx);
    return l ? l : evaluateAst(rightNode, ctx);
  }
  if (op === "??") {
    const l = evaluateAst(leftNode, ctx);
    return l !== null && l !== undefined ? l : evaluateAst(rightNode, ctx);
  }

  const left = evaluateAst(leftNode, ctx);
  const right = evaluateAst(rightNode, ctx);

  switch (op) {
    case "+":
      return typeof left === "string" || typeof right === "string"
        ? `${String(left)}${String(right)}`
        : Number(left) + Number(right);
    case "-":
      return Number(left) - Number(right);
    case "*":
      return Number(left) * Number(right);
    case "/":
      return Number(left) / Number(right);
    case "%":
      return Number(left) % Number(right);
    case "===":
      return left === right;
    case "!==":
      return left !== right;
    case "==":
      return left == right;
    case "!=":
      return left != right;
    case "<":
      return (left as number) < (right as number);
    case "<=":
      return (left as number) <= (right as number);
    case ">":
      return (left as number) > (right as number);
    case ">=":
      return (left as number) >= (right as number);
    default:
      throw new Error(`Unsupported binary operator "${op}"`);
  }
}
