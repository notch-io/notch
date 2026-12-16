/**
 * Runtime `IWebhookFunctions` implementation passed to `webhook` nodes.
 *
 * @module @notch/core/context
 */

import { timingSafeEqual } from "node:crypto";
import type {
  ICompiledNode,
  IWebhookFunctions,
  JsonValue,
} from "@notch/workflow";
import {
  createStaticExpressionContext,
  evaluateParameterTree,
} from "./ParameterResolver.ts";

function constantTimeEqual(a: string, b: string): boolean {
  const hashA = new Bun.CryptoHasher("sha256").update(a).digest();
  const hashB = new Bun.CryptoHasher("sha256").update(b).digest();
  return timingSafeEqual(hashA, hashB);
}

/** Options required to construct a `WebhookContext`. */
export interface IWebhookContextOptions {
  /** Compiled webhook node metadata. */
  node: ICompiledNode;
  /** Parsed request body. */
  body: JsonValue;
  /** Raw unmodified request body bytes. */
  rawBody?: Uint8Array;
  /** Lowercased HTTP request headers. */
  headers: Record<string, string>;
  /** Parsed URL query parameters. */
  query: Record<string, string>;
  /** Cancellation signal for the incoming request. */
  abortSignal: AbortSignal;
  /** Credentials/secrets map for static parameter expressions. */
  creds?: Record<string, JsonValue>;
  /** Environment variables map for static parameter expressions. */
  env?: Record<string, string | undefined>;
}

/**
 * Concrete webhook context for HTTP-triggered `webhook` nodes.
 */
export class WebhookContext implements IWebhookFunctions {
  constructor(private readonly options: IWebhookContextOptions) {}

  /** @inheritdoc */
  getBodyData(): JsonValue {
    return this.options.body;
  }

  /** @inheritdoc */
  getRawBody(): Uint8Array {
    if (this.options.rawBody) {
      return this.options.rawBody;
    }
    const text =
      typeof this.options.body === "string"
        ? this.options.body
        : JSON.stringify(this.options.body ?? "");
    return new TextEncoder().encode(text);
  }

  /** @inheritdoc */
  getHeaderData(): Record<string, string> {
    return this.options.headers;
  }

  /** @inheritdoc */
  getQueryData(): Record<string, string> {
    return this.options.query;
  }

  /** @inheritdoc */
  verifyHmac(
    rawBody: string | Uint8Array,
    signature: string,
    secret: string,
    algorithm: "sha256" | "sha512" = "sha256",
  ): boolean {
    if (!secret) {
      return false;
    }
    const hasher = new Bun.CryptoHasher(algorithm, secret);
    hasher.update(rawBody);
    const expectedHex = hasher.digest("hex");
    const normalizedSig = signature
      .replace(/^sha(?:256|512)=/i, "")
      .trim()
      .toLowerCase();
    return constantTimeEqual(expectedHex, normalizedSig);
  }

  /** @inheritdoc */
  getNodeParameter<T extends JsonValue = JsonValue>(
    parameterName: string,
    fallbackValue?: T,
  ): T {
    const raw = this.options.node.definition.params?.[parameterName];
    if (raw === undefined) {
      return fallbackValue as T;
    }
    const evaluated = evaluateParameterTree(
      raw,
      createStaticExpressionContext(this.options.creds, this.options.env),
    );
    return (evaluated === undefined ? fallbackValue : evaluated) as T;
  }

  /** @inheritdoc */
  getAbortSignal(): AbortSignal {
    return this.options.abortSignal;
  }
}
