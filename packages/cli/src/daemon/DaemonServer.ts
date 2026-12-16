/**
 * Cross-platform `notch serve` daemon running `Bun.serve` on `127.0.0.1`,
 * managing in-memory compiled workflows, active triggers, webhook routes,
 * bounded concurrency, and loopback control IPC.
 *
 * @module @notch/cli/daemon
 */

import { mkdir, stat } from "node:fs/promises";
import {
  ExecutionQueue,
  NodeRegistry,
  TriggerContext,
  WebhookContext,
  WorkflowExecute,
} from "@notch/core";
import {
  compileWorkflowFromFile,
  type ICompiledNode,
  type ICompiledWorkflow,
  type INodeExecutionData,
  type ITriggerResponse,
  type JsonValue,
  NotchDiagnosticError,
} from "@notch/workflow";
import { RegistryStore } from "../registry/index.ts";

/** Options configuring `DaemonServer`. */
export interface IDaemonServerOptions {
  /** Loopback port to bind (`0` for ephemeral test port, default `5679`). */
  port?: number;
  /** Maximum concurrent workflow runs (default `10`). */
  concurrency?: number;
  /** Custom `RegistryStore` (defaults to `NOTCH_HOME` or `~/.notch`). */
  store?: RegistryStore;
}

interface WebhookRoute {
  workflow: ICompiledWorkflow;
  node: ICompiledNode;
}

/**
 * In-memory workflow daemon serving webhooks, triggers, and local control IPC.
 */
export class DaemonServer {
  readonly store: RegistryStore;
  readonly registry = new NodeRegistry();
  readonly queue: ExecutionQueue;
  private readonly engine: WorkflowExecute;
  private readonly workflows = new Map<string, ICompiledWorkflow>();
  private readonly webhookRoutes = new Map<string, WebhookRoute>();
  private creds: Record<string, JsonValue> = {};
  private readonly activeTriggers: Array<{
    close?: () => Promise<void> | void;
    controller: AbortController;
  }> = [];
  private server: ReturnType<typeof Bun.serve> | undefined;
  private controlToken = "";
  private readonly port: number;

  constructor(options: IDaemonServerOptions = {}) {
    this.store = options.store ?? new RegistryStore();
    this.port = options.port ?? Number(process.env.NOTCH_PORT ?? 5679);
    this.queue = new ExecutionQueue({
      maxConcurrentRuns: options.concurrency ?? 10,
    });
    this.engine = new WorkflowExecute(this.registry);
  }

  /**
   * Loads nodes and registered workflows into RAM and starts `Bun.serve` on `127.0.0.1`.
   */
  async start(): Promise<{ port: number; workflowCount: number }> {
    await mkdir(this.store.homeDir, { recursive: true });
    this.controlToken = crypto.randomUUID();
    await Bun.write(
      this.store.tokenPath,
      JSON.stringify({ port: this.port, token: this.controlToken }),
    );

    await this.reloadAll();

    this.server = Bun.serve({
      hostname: "127.0.0.1",
      port: this.port,
      fetch: (req) => this.handleRequest(req),
    });

    // Update token file with actual bound port (helpful when port=0)
    await Bun.write(
      this.store.tokenPath,
      JSON.stringify({
        port: this.server.port ?? this.port,
        token: this.controlToken,
      }),
    );

    return {
      port: this.server.port ?? this.port,
      workflowCount: this.workflows.size,
    };
  }

  /**
   * Reloads all registered custom nodes and workflows from `registry.json` into RAM.
   */
  async reloadAll(): Promise<number> {
    await this.stopTriggers();
    this.workflows.clear();
    this.webhookRoutes.clear();
    this.registry.clear();

    for (const dir of [this.store.nodesDir, this.store.customNodesDir]) {
      try {
        const info = await stat(dir);
        if (info.isDirectory()) {
          await this.registry.loadNodesDirectory(dir);
        }
      } catch {
        // Directory does not exist yet
      }
    }

    this.creds = await this.store.loadSecrets();
    const data = await this.store.load();

    for (const entry of Object.values(data.workflows)) {
      const compiled = await compileWorkflowFromFile(entry.path, (type) =>
        this.registry.getSchema(type),
      );
      this.workflows.set(compiled.name, compiled);
      await this.activateWorkflow(compiled);
    }

    return this.workflows.size;
  }

  /**
   * Stops active triggers, drains in-flight runs, and closes the HTTP server.
   */
  async stop(): Promise<void> {
    await this.stopTriggers();
    await this.queue.drain();
    this.server?.stop(true);
    this.server = undefined;
  }

  private async activateWorkflow(workflow: ICompiledWorkflow): Promise<void> {
    for (const compiledNode of workflow.nodes.values()) {
      if (compiledNode.schema.kind === "webhook") {
        const routePath = String(
          compiledNode.definition.params?.path ?? `/${workflow.name}`,
        );
        const normalized = routePath.startsWith("/")
          ? routePath
          : `/${routePath}`;
        const existingRoute = this.webhookRoutes.get(normalized);
        if (existingRoute) {
          throw new NotchDiagnosticError({
            message: `Cross-workflow webhook route collision on "${normalized}"`,
            location: `${workflow.name}.nodes.${compiledNode.definition.name}.params.path`,
            hint: `Route "${normalized}" is already registered by workflow "${existingRoute.workflow.name}". Use distinct webhook paths.`,
          });
        }
        this.webhookRoutes.set(normalized, { workflow, node: compiledNode });
      } else if (compiledNode.schema.kind === "trigger") {
        const registered = this.registry.get(compiledNode.definition.type);
        if (!registered?.implementation.trigger) {
          continue;
        }
        const controller = new AbortController();
        const ctx = new TriggerContext({
          node: compiledNode,
          abortSignal: controller.signal,
          onEmit: (data: INodeExecutionData[][]) => {
            void this.queue
              .enqueue(() =>
                this.engine.run(workflow, {
                  startNode: compiledNode.definition.name,
                  initialData: data,
                  creds: this.creds,
                }),
              )
              .catch((err) => {
                console.error(
                  `[notch] trigger run failed for "${workflow.name}":`,
                  err,
                );
              });
          },
          onError: (err) => {
            console.error(
              `[notch] trigger error in "${workflow.name}/${compiledNode.definition.name}":`,
              err,
            );
          },
        });

        const res: ITriggerResponse =
          await registered.implementation.trigger.call(ctx);
        this.activeTriggers.push({
          ...(res.closeFunction ? { close: res.closeFunction } : {}),
          controller,
        });
      }
    }
  }

  private async stopTriggers(): Promise<void> {
    while (this.activeTriggers.length > 0) {
      const active = this.activeTriggers.pop()!;
      active.controller.abort();
      await active.close?.();
    }
  }

  private async handleRequest(req: Request): Promise<Response> {
    const url = new URL(req.url);

    // Local control IPC routes
    if (url.pathname.startsWith("/_notch/")) {
      const auth = req.headers.get("authorization");
      if (auth !== `Bearer ${this.controlToken}`) {
        return Response.json(
          { ok: false, error: "Unauthorized" },
          { status: 401 },
        );
      }
      if (url.pathname === "/_notch/status") {
        const workflows = [...this.workflows.values()].map((wf) => {
          const triggers: string[] = [];
          const webhooks: string[] = [];
          for (const n of wf.nodes.values()) {
            if (n.schema.kind === "trigger") {
              triggers.push(`${n.definition.name} (${n.definition.type})`);
            } else if (n.schema.kind === "webhook") {
              const p = String(n.definition.params?.path ?? `/${wf.name}`);
              webhooks.push(p.startsWith("/") ? p : `/${p}`);
            }
          }
          return {
            name: wf.name,
            nodeCount: wf.nodes.size,
            triggers,
            webhooks,
            ...(wf.log ? { log: wf.log } : {}),
          };
        });
        return Response.json({
          ok: true,
          workflows,
          webhooks: [...this.webhookRoutes.keys()],
          queue: this.queue.getStats(),
        });
      }
      if (url.pathname === "/_notch/reload" && req.method === "POST") {
        const count = await this.reloadAll();
        return Response.json({ ok: true, workflowCount: count });
      }
      return Response.json({ ok: false, error: "Not found" }, { status: 404 });
    }

    const route = this.webhookRoutes.get(url.pathname);
    if (!route) {
      return new Response("Not Found", { status: 404 });
    }

    const registered = this.registry.get(route.node.definition.type);
    if (!registered?.implementation.webhook) {
      return new Response("Webhook implementation missing", { status: 500 });
    }

    const headers: Record<string, string> = {};
    req.headers.forEach((value, key) => {
      headers[key.toLowerCase()] = value;
    });

    const query: Record<string, string> = {};
    url.searchParams.forEach((value, key) => {
      query[key] = value;
    });

    const rawText = await req.text();
    let body: JsonValue = rawText;
    if (headers["content-type"]?.includes("application/json") && rawText) {
      try {
        body = JSON.parse(rawText) as JsonValue;
      } catch {
        return new Response("Invalid JSON body", { status: 400 });
      }
    }

    const ctx = new WebhookContext({
      node: route.node,
      body,
      headers,
      query,
      abortSignal: req.signal,
    });

    const hookResult = await registered.implementation.webhook.call(ctx);
    const responseMode = String(
      route.node.definition.params?.responseMode ?? "immediate",
    );

    if (
      responseMode === "responseNode" &&
      hookResult.workflowData &&
      hookResult.workflowData.length > 0
    ) {
      let deferredResponse:
        | {
            status?: number;
            headers?: Record<string, string>;
            body?: JsonValue;
          }
        | undefined;

      await this.queue.enqueue(() =>
        this.engine.run(route.workflow, {
          startNode: route.node.definition.name,
          initialData: hookResult.workflowData!,
          creds: this.creds,
          onSendResponse: (res) => {
            deferredResponse = res;
          },
        }),
      );

      const status =
        deferredResponse?.status ?? hookResult.webhookResponse?.status ?? 200;
      const resBody = deferredResponse?.body ??
        hookResult.webhookResponse?.body ?? { ok: true };
      const resHeaders =
        deferredResponse?.headers ?? hookResult.webhookResponse?.headers;
      return Response.json(resBody, {
        status,
        ...(resHeaders ? { headers: resHeaders } : {}),
      });
    }

    if (hookResult.workflowData && hookResult.workflowData.length > 0) {
      void this.queue
        .enqueue(() =>
          this.engine.run(route.workflow, {
            startNode: route.node.definition.name,
            initialData: hookResult.workflowData!,
            creds: this.creds,
          }),
        )
        .catch((err) => {
          console.error(
            `[notch] webhook run failed for "${route.workflow.name}":`,
            err,
          );
        });
    }

    const status = hookResult.webhookResponse?.status ?? 200;
    const resBody = hookResult.webhookResponse?.body ?? { ok: true };
    return Response.json(resBody, {
      status,
      ...(hookResult.webhookResponse?.headers
        ? { headers: hookResult.webhookResponse.headers }
        : {}),
    });
  }
}
