/**
 * Runtime `ITriggerFunctions` implementation passed to `trigger` nodes.
 *
 * @module @notch/core/context
 */

import type {
  ICompiledNode,
  INodeExecutionData,
  ITriggerFunctions,
  JsonValue,
  TriggerMode,
} from "@notch/workflow";
import {
  createStaticExpressionContext,
  evaluateParameterTree,
} from "./ParameterResolver.ts";

/** Options required to construct a `TriggerContext`. */
export interface ITriggerContextOptions {
  /** Compiled trigger node metadata. */
  node: ICompiledNode;
  /** Activation mode (`"manual"` for one-shot runs, `"trigger"` for daemon). */
  mode?: TriggerMode;
  /** Callback invoked when the trigger emits items. */
  onEmit: (data: INodeExecutionData[][]) => void;
  /** Callback invoked when the trigger encounters an asynchronous error. */
  onError: (error: Error) => void;
  /** Cancellation signal aborted on shutdown or unregister. */
  abortSignal: AbortSignal;
  /** Credentials/secrets map for static parameter expressions. */
  creds?: Record<string, JsonValue>;
  /** Environment variables map for static parameter expressions. */
  env?: Record<string, string | undefined>;
}

/**
 * Concrete trigger context for long-lived `trigger` nodes.
 */
export class TriggerContext implements ITriggerFunctions {
  constructor(private readonly options: ITriggerContextOptions) {}

  /** @inheritdoc */
  emit(data: INodeExecutionData[][]): void {
    this.options.onEmit(data);
  }

  /** @inheritdoc */
  emitError(error: Error): void {
    this.options.onError(error);
  }

  /** @inheritdoc */
  getMode(): TriggerMode {
    return this.options.mode ?? "trigger";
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
