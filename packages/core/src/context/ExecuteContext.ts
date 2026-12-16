/**
 * Runtime `IExecuteFunctions` implementation passed to `action` and `router` nodes.
 *
 * @module @notch/core/context
 */

import {
  evaluateExpression,
  type IBinaryJson,
  type ICompiledNode,
  type IExecuteData,
  type IExecuteFunctions,
  type INodeExecutionData,
  type ISourceData,
  type JsonValue,
  resolvePairedItem,
} from "@notch/workflow";
import { fromBinaryJson, toBinaryJson } from "./BinaryHelpers.ts";

/** Options required to construct an `ExecuteContext`. */
export interface IExecuteContextOptions {
  /** Compiled node metadata. */
  node: ICompiledNode;
  /** Execution input ports and sources for this node invocation. */
  executeData: IExecuteData;
  /** Current workflow run ID. */
  runId: string;
  /** ISO timestamp for the current run. */
  now: string;
  /** Maximum inline binary size in bytes. */
  maxBinaryBytes: number;
  /** Cooperative cancellation signal. */
  abortSignal: AbortSignal;
  /** Environment variables exposed as `$env`. */
  env: Record<string, string | undefined>;
  /** Credential map exposed as `$creds`. */
  creds: Record<string, JsonValue>;
  /** Lookup for retained upstream node outputs. */
  getNodeOutput: (nodeName: string) => INodeExecutionData[] | undefined;
  /** Lookup for upstream source metadata used by `pairedItem` resolution. */
  getNodeSource: (nodeName: string) => (ISourceData | null)[] | undefined;
  /** Optional callback to send an HTTP response to a waiting webhook caller. */
  onSendResponse?: (response: {
    status?: number;
    headers?: Record<string, string>;
    body?: JsonValue;
  }) => void;
  /** Optional callback to execute a child sub-workflow with recursion guards. */
  onExecuteSubWorkflow?: (
    workflowPath: string,
    inputItems: INodeExecutionData[],
  ) => Promise<INodeExecutionData[]>;
}

/**
 * Concrete execution context for `action` and `router` nodes.
 */
export class ExecuteContext implements IExecuteFunctions {
  private readonly closeFunctions: Array<() => Promise<void> | void> = [];

  constructor(private readonly options: IExecuteContextOptions) {}

  /** @inheritdoc */
  getInputData(inputIndex = 0): INodeExecutionData[] {
    return this.options.executeData.main[inputIndex] ?? [];
  }

  /** @inheritdoc */
  getNodeParameter<T extends JsonValue = JsonValue>(
    parameterName: string,
    itemIndex: number,
    fallbackValue?: T,
  ): T {
    const raw = this.options.node.definition.params?.[parameterName];
    if (raw === undefined) {
      return fallbackValue as T;
    }

    const inputItems = this.getInputData(0);
    const currentItem: INodeExecutionData = inputItems[itemIndex] ?? {
      json: {},
    };

    const exprContext = {
      json: currentItem.json,
      item: currentItem,
      runId: this.options.runId,
      now: this.options.now,
      env: this.options.env,
      creds: this.options.creds,
      getNodeOutput: this.options.getNodeOutput,
      getPairedItem: (targetNodeName: string) =>
        resolvePairedItem(
          this.options.node.definition.name,
          itemIndex,
          targetNodeName,
          {
            getNodeData: (nodeName: string) => {
              if (nodeName === this.options.node.definition.name) {
                return {
                  items: inputItems,
                  source: this.options.executeData.source,
                };
              }
              const items = this.options.getNodeOutput(nodeName);
              const source = this.options.getNodeSource(nodeName);
              if (!items || !source) {
                return undefined;
              }
              return { items, source };
            },
          },
        ),
    };

    const resolveValue = (val: unknown): unknown => {
      if (typeof val === "string") {
        return evaluateExpression(val, exprContext);
      }
      if (Array.isArray(val)) {
        return val.map((entry) => resolveValue(entry));
      }
      if (typeof val === "object" && val !== null) {
        const out: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(val)) {
          out[k] = resolveValue(v);
        }
        return out;
      }
      return val;
    };

    const evaluated = resolveValue(raw);
    return (evaluated === undefined ? fallbackValue : evaluated) as T;
  }

  /** @inheritdoc */
  toBinaryJson(
    bytes: Uint8Array,
    mimeType: string,
    fileName?: string,
  ): IBinaryJson {
    return toBinaryJson(bytes, mimeType, fileName, this.options.maxBinaryBytes);
  }

  /** @inheritdoc */
  fromBinaryJson(binary: IBinaryJson): Uint8Array {
    return fromBinaryJson(binary);
  }

  /** @inheritdoc */
  getIdempotencyKey(itemIndex: number): string {
    const hasher = new Bun.CryptoHasher("sha256");
    hasher.update(
      `${this.options.runId}:${this.options.node.definition.name}:${itemIndex}`,
    );
    return hasher.digest("hex");
  }

  /** @inheritdoc */
  getAbortSignal(): AbortSignal {
    return this.options.abortSignal;
  }

  /** @inheritdoc */
  registerCloseFunction(fn: () => Promise<void> | void): void {
    this.closeFunctions.push(fn);
  }

  /** @inheritdoc */
  getRunId(): string {
    return this.options.runId;
  }

  /** @inheritdoc */
  getNodeName(): string {
    return this.options.node.definition.name;
  }

  /** @inheritdoc */
  sendResponse(response: {
    status?: number;
    headers?: Record<string, string>;
    body?: JsonValue;
  }): void {
    this.options.onSendResponse?.(response);
  }

  /** @inheritdoc */
  async executeSubWorkflow(
    workflowPath: string,
    inputItems: INodeExecutionData[] = this.getInputData(0),
  ): Promise<INodeExecutionData[]> {
    if (!this.options.onExecuteSubWorkflow) {
      throw new Error(
        "Sub-workflow execution is not supported in this context",
      );
    }
    return this.options.onExecuteSubWorkflow(workflowPath, inputItems);
  }

  /**
   * Executes all registered cleanup callbacks in reverse registration order.
   */
  async runCloseFunctions(): Promise<void> {
    for (let i = this.closeFunctions.length - 1; i >= 0; i--) {
      await this.closeFunctions[i]?.();
    }
  }
}
