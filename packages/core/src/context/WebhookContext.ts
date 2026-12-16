/**
 * Runtime v1 `WebhookContext` implementation passed to `webhook` nodes (`Node.handle(ctx)`).
 *
 * @module @notch/core/context
 */

import { timingSafeEqual } from "node:crypto";
import type {
  JsonValue,
  WebhookContext as IWebhookContext,
} from "@notch/node-api";
import type { ICompiledNode, JsonValue as WfJsonValue } from "@notch/workflow";
import { createHttpCapability } from "../engine/Capabilities.ts";
import {
  type IPathResolutionContext,
  resolveAndValidateParam,
} from "../engine/ParamResolver.ts";
import { StateStore } from "../storage/index.ts";
import { createStaticExpressionContext } from "./ParameterResolver.ts";

/** Options required to construct a v1 `WebhookContext`. */
export interface IWebhookContextOptions {
  node: ICompiledNode;
  method: string;
  headers: Record<string, string>;
  query: Record<string, string>;
  rawBody: Uint8Array;
  body: JsonValue;
  signal: AbortSignal;
  onLog?: (
    level: "info" | "warn" | "error",
    message: string,
    data?: JsonValue,
  ) => void;
  creds?: Record<string, JsonValue>;
  env?: Record<string, string | undefined>;
  expressionCache?: Map<string, unknown>;
  pathContext?: IPathResolutionContext;
  stateStore?: StateStore;
}

/**
 * Concrete v1 `WebhookContext` for HTTP-triggered `webhook` nodes.
 */
export class WebhookContext implements IWebhookContext {
  readonly signal: AbortSignal;
  readonly state: IWebhookContext["state"];
  readonly http: IWebhookContext["http"];
  readonly request: IWebhookContext["request"];

  private readonly store: StateStore;

  constructor(private readonly options: IWebhookContextOptions) {
    this.signal = options.signal;
    this.store =
      options.stateStore ??
      new StateStore(
        options.pathContext?.workflowName ?? "webhook",
        options.pathContext?.homeDir,
        true,
      );
    this.state = {
      get: (key: string) => this.store.get(options.node.definition.name, key),
      set: (key: string, value: JsonValue) =>
        this.store.set(options.node.definition.name, key, value),
    };
    this.http = createHttpCapability(options.signal);
    this.request = {
      method: options.method,
      headers: options.headers,
      query: options.query,
      rawBody: options.rawBody,
      json: () => options.body,
    };
  }

  /** @inheritdoc */
  async param<T extends JsonValue = JsonValue>(name: string): Promise<T> {
    const exprCtx = createStaticExpressionContext(
      (this.options.creds ?? {}) as Record<string, WfJsonValue>,
      this.options.env ?? {},
    );
    return resolveAndValidateParam<T>(this.options.node, name, exprCtx, {
      ...(this.options.expressionCache
        ? { expressionCache: this.options.expressionCache }
        : {}),
      ...(this.options.pathContext
        ? { pathContext: this.options.pathContext }
        : {}),
    });
  }

  /** @inheritdoc */
  log(
    level: "info" | "warn" | "error",
    message: string,
    data?: JsonValue,
  ): void {
    this.options.onLog?.(level, message, data);
  }

  /** @inheritdoc */
  safeEqual(a: string, b: string): boolean {
    const hashA = new Bun.CryptoHasher("sha256").update(a).digest();
    const hashB = new Bun.CryptoHasher("sha256").update(b).digest();
    return timingSafeEqual(hashA, hashB);
  }

  /** @inheritdoc */
  hmac(
    algorithm: "sha1" | "sha256" | "sha512",
    key: string,
    data: Uint8Array,
  ): Uint8Array {
    if (!key) {
      return new Uint8Array(0);
    }
    const hasher = new Bun.CryptoHasher(algorithm, key);
    hasher.update(data);
    return hasher.digest();
  }
}
