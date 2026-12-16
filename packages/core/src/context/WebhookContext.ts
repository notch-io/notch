/**
 * Runtime `IWebhookFunctions` implementation passed to `webhook` nodes.
 *
 * @module @notch/core/context
 */

import type {
  ICompiledNode,
  IWebhookFunctions,
  JsonValue,
} from "@notch/workflow";

/** Options required to construct a `WebhookContext`. */
export interface IWebhookContextOptions {
  /** Compiled webhook node metadata. */
  node: ICompiledNode;
  /** Parsed request body. */
  body: JsonValue;
  /** Lowercased HTTP request headers. */
  headers: Record<string, string>;
  /** Parsed URL query parameters. */
  query: Record<string, string>;
  /** Cancellation signal for the incoming request. */
  abortSignal: AbortSignal;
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
    const hasher = new Bun.CryptoHasher(algorithm, secret);
    hasher.update(rawBody);
    const expectedHex = hasher.digest("hex");
    const normalizedSig = signature.replace(/^sha(?:256|512)=/i, "").trim();

    if (expectedHex.length !== normalizedSig.length) {
      return false;
    }

    let diff = 0;
    for (let i = 0; i < expectedHex.length; i++) {
      diff |= expectedHex.charCodeAt(i) ^ normalizedSig.charCodeAt(i);
    }
    return diff === 0;
  }

  /** @inheritdoc */
  getNodeParameter<T extends JsonValue = JsonValue>(
    parameterName: string,
    fallbackValue?: T,
  ): T {
    const raw = this.options.node.definition.params?.[parameterName];
    return (raw === undefined ? fallbackValue : raw) as T;
  }

  /** @inheritdoc */
  getAbortSignal(): AbortSignal {
    return this.options.abortSignal;
  }
}
