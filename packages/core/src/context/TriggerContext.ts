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
} from "@notch/workflow";

/** Options required to construct a `TriggerContext`. */
export interface ITriggerContextOptions {
  /** Compiled trigger node metadata. */
  node: ICompiledNode;
  /** Callback invoked when the trigger emits items. */
  onEmit: (data: INodeExecutionData[][]) => void;
  /** Callback invoked when the trigger encounters an asynchronous error. */
  onError: (error: Error) => void;
  /** Cancellation signal aborted on shutdown or unregister. */
  abortSignal: AbortSignal;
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
