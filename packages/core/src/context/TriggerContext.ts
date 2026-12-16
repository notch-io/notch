/**
 * Runtime v1 `TriggerContext` implementation passed to `trigger` nodes (`Node.start(ctx)`).
 *
 * @module @notch/core/context
 */

import type {
  Item,
  JsonValue,
  TimerHandle,
  TriggerContext as ITriggerContext,
} from "@notch/node-api";
import type { ICompiledNode, JsonValue as WfJsonValue } from "@notch/workflow";
import {
  createHttpCapability,
  createTimerCapabilities,
} from "../engine/Capabilities.ts";
import {
  type IPathResolutionContext,
  resolveAndValidateParam,
} from "../engine/ParamResolver.ts";
import { StateStore } from "../storage/index.ts";
import { createStaticExpressionContext } from "./ParameterResolver.ts";

/** Options required to construct a v1 `TriggerContext`. */
export interface ITriggerContextOptions {
  node: ICompiledNode;
  mode?: "manual" | "daemon";
  signal: AbortSignal;
  onEmit: (items: Item[]) => Promise<{ accepted: boolean }>;
  onFail: (error: Error) => void;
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
 * Concrete v1 `TriggerContext` for `trigger` nodes.
 */
export class TriggerContext implements ITriggerContext {
  readonly signal: AbortSignal;
  readonly mode: "manual" | "daemon";
  readonly state: ITriggerContext["state"];
  readonly http: ITriggerContext["http"];

  private readonly timers: ReturnType<typeof createTimerCapabilities>;
  private readonly store: StateStore;

  constructor(private readonly options: ITriggerContextOptions) {
    this.signal = options.signal;
    this.mode = options.mode ?? "daemon";
    this.store =
      options.stateStore ??
      new StateStore(
        options.pathContext?.workflowName ?? "trigger",
        options.pathContext?.homeDir,
        true,
      );
    this.state = {
      get: (key: string) => this.store.get(options.node.definition.name, key),
      set: (key: string, value: JsonValue) =>
        this.store.set(options.node.definition.name, key, value),
    };
    this.http = createHttpCapability(options.signal);
    this.timers = createTimerCapabilities(options.signal, options.onFail);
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
  async emit(items: Item[]): Promise<{ accepted: boolean }> {
    return this.options.onEmit(items);
  }

  /** @inheritdoc */
  fail(error: Error): void {
    this.options.onFail(error);
  }

  /** @inheritdoc */
  at(when: Date, fn: () => void | Promise<void>): TimerHandle {
    return this.timers.at(when, fn);
  }

  /** @inheritdoc */
  every(ms: number, fn: () => void | Promise<void>): TimerHandle {
    return this.timers.every(ms, fn);
  }
}
