/**
 * Cross-platform `notch serve` daemon with split control (`127.0.0.1` ephemeral)
 * and webhook listeners, atomic `daemon.json` + `daemon.lock`, serialized
 * generation hot-reload, graceful drain stop, bounded admission, and `RunJournal`.
 *
 * @module @notch/cli/daemon
 */

import { timingSafeEqual } from "node:crypto";
import { mkdir, open, rm, stat } from "node:fs/promises";
import {
  atomicWrite,
  buildSecretList,
  ExecutionQueue,
  gcUnusedNodeHashes,
  NodeRegistry,
  redactText,
  RunJournal,
  TriggerContext,
  WebhookContext,
  WorkflowExecutor,
} from "@notch/core";
import type {
  HttpResponse,
  Item,
  JsonValue,
  TriggerHandle,
} from "@notch/node-api";
import {
  compileWorkflowFromFile,
  type ICompiledNode,
  type ICompiledWorkflow,
  NotchDiagnosticError,
} from "@notch/workflow";
import { RegistryStore } from "../registry/index.ts";

/** Options configuring `DaemonServer`. */
export interface IDaemonServerOptions {
  /** Override `RegistryStore` (primarily for isolated tests). */
  store?: RegistryStore;
  /** Webhook bind host (defaults to `"127.0.0.1"`). */
  host?: string;
  /** Webhook HTTP port (defaults to `5679` or `NOTCH_PORT`). */
  port?: number;
  /** Maximum concurrent workflow executions (defaults to `10`). */
  concurrency?: number;
  /** Maximum webhook body size in bytes (defaults to `1 MB`). */
  maxBodyBytes?: number;
  /** Graceful drain timeout in ms on stop (defaults to `30000`). */
  drainTimeoutMs?: number;
  /** Optional callback invoked when `/_notch/stop` is requested. */
  onStopRequested?: () => void;
}

interface ActiveTriggerEntry {
  workflowName: string;
  hash: string;
  controller: AbortController;
  close?: () => void | Promise<void>;
}

interface WebhookRouteEntry {
  workflow: ICompiledWorkflow;
  node: ICompiledNode;
  methods: string[];
  failed?: string;
}

interface WorkflowStatusEntry {
  name: string;
  status: "active" | "failed";
  error?: string;
  nodeCount: number;
  triggers: string[];
  webhooks: string[];
  log?: string;
}

function safeBearerEqual(a: string, b: string): boolean {
  const ha = new Bun.CryptoHasher("sha256").update(a).digest();
  const hb = new Bun.CryptoHasher("sha256").update(b).digest();
  return timingSafeEqual(ha, hb);
}

function sanitizeResponseHeaders(
  raw?: Record<string, string>,
): Record<string, string> {
  const clean: Record<string, string> = {};
  if (!raw) return clean;
  for (const [k, v] of Object.entries(raw)) {
    if (/[\r\n]/.test(k) || typeof v !== "string" || /[\r\n]/.test(v)) {
      continue;
    }
    clean[k] = v;
  }
  return clean;
}

function validateHttpStatus(
  status: number | undefined,
  fallback: number,
): number {
  if (
    typeof status === "number" &&
    Number.isInteger(status) &&
    status >= 100 &&
    status <= 599
  ) {
    return status;
  }
  return fallback;
}

async function readRequestBodyWithLimit(
  req: Request,
  maxBytes: number,
): Promise<{ ok: true; bytes: Uint8Array } | { ok: false }> {
  const lenHeader = req.headers.get("content-length");
  if (lenHeader !== null && Number(lenHeader) > maxBytes) {
    return { ok: false };
  }
  if (!req.body) {
    return { ok: true, bytes: new Uint8Array(0) };
  }
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => undefined);
        return { ok: false };
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    bytes.set(c, offset);
    offset += c.byteLength;
  }
  return { ok: true, bytes };
}

/**
 * Long-running HTTP + trigger daemon with isolated control/webhook listeners.
 */
export class DaemonServer {
  private readonly store: RegistryStore;
  private readonly host: string;
  private readonly port: number;
  private readonly maxBodyBytes: number;
  private readonly drainTimeoutMs: number;
  private readonly onStopRequested: (() => void) | undefined;

  private readonly queue: ExecutionQueue;
  private registry = new NodeRegistry();
  private engine: WorkflowExecutor;
  private journal: RunJournal;
  private creds: Record<string, JsonValue> = {};
  private secretList: string[] = [];

  private readonly workflows = new Map<string, ICompiledWorkflow>();
  private readonly workflowHashes = new Map<string, string>();
  private readonly workflowStatuses = new Map<string, WorkflowStatusEntry>();
  private readonly webhookRoutes = new Map<string, WebhookRouteEntry>();
  private readonly activeTriggers: ActiveTriggerEntry[] = [];
  private readonly activeRunControllers = new Set<AbortController>();
  private readonly activeByWorkflow = new Map<string, number>();
  private readonly workflowWaiters = new Map<string, Array<() => void>>();

  private controlServer: ReturnType<typeof Bun.serve> | undefined;
  private webhookServer: ReturnType<typeof Bun.serve> | undefined;
  private controlToken = "";
  private draining = false;
  private daemonLockAcquired = false;
  private reloadChain: Promise<number> = Promise.resolve(0);

  constructor(options: IDaemonServerOptions = {}) {
    this.store = options.store ?? new RegistryStore();
    this.host = options.host ?? "127.0.0.1";
    this.port = options.port ?? Number(process.env.NOTCH_PORT ?? 5679);
    this.maxBodyBytes = options.maxBodyBytes ?? 1024 * 1024;
    this.drainTimeoutMs = options.drainTimeoutMs ?? 30_000;
    this.onStopRequested = options.onStopRequested;
    this.queue = new ExecutionQueue({
      maxConcurrentRuns: options.concurrency ?? 10,
    });
    this.engine = new WorkflowExecutor(this.registry);
    this.journal = new RunJournal(this.store.journalDir);
  }

  /**
   * Acquires `daemon.lock`, binds control + webhook listeners, writes `daemon.json`,
   * marks interrupted journal runs, and loads workflows.
   */
  async start(): Promise<{
    port: number;
    controlPort: number;
    workflowCount: number;
  }> {
    await mkdir(this.store.homeDir, { recursive: true });
    await this.assertNoLiveDaemon();
    await this.acquireDaemonLock();

    this.controlToken = crypto.randomUUID();
    this.draining = false;

    try {
      this.controlServer = Bun.serve({
        hostname: "127.0.0.1",
        port: 0,
        development: false,
        fetch: (req) => this.handleControlRequest(req),
        error: (err) => {
          console.error("[notch] control handler error:", err);
          return Response.json(
            { ok: false, error: "Internal Server Error" },
            { status: 500 },
          );
        },
      });

      this.webhookServer = Bun.serve({
        hostname: this.host,
        port: this.port,
        development: false,
        idleTimeout: 120,
        fetch: (req) => this.handleWebhookRequest(req),
        error: (err) => {
          console.error("[notch] webhook handler error:", err);
          return Response.json(
            { ok: false, error: "Internal Server Error" },
            { status: 500 },
          );
        },
      });
    } catch (err) {
      this.controlServer?.stop(true);
      this.webhookServer?.stop(true);
      this.controlServer = undefined;
      this.webhookServer = undefined;
      await this.releaseDaemonLock();
      throw err;
    }

    const webhookPort = this.webhookServer.port ?? this.port;
    const controlPort = this.controlServer.port!;
    await atomicWrite(
      this.store.daemonJsonPath,
      JSON.stringify({
        port: webhookPort,
        controlPort,
        token: this.controlToken,
        pid: process.pid,
      }),
      { mode: 0o600 },
    );

    await this.journal.markInterruptedOnStartup();
    await this.reloadAll();

    return {
      port: webhookPort,
      controlPort,
      workflowCount: this.workflows.size,
    };
  }

  /**
   * Serialized hot-reload: builds the new generation completely, isolates failing
   * workflows, preserves unchanged triggers, and lets in-flight runs finish.
   */
  reloadAll(): Promise<number> {
    this.reloadChain = this.reloadChain.then(() => this.performReload());
    return this.reloadChain;
  }

  private async performReload(): Promise<number> {
    const nextRegistry = new NodeRegistry();
    const lock = await this.store.loadNodesLock();
    await gcUnusedNodeHashes(this.store.nodesDir, lock.official);
    await gcUnusedNodeHashes(this.store.customNodesDir, lock.custom);

    for (const [dir, entries] of [
      [this.store.nodesDir, lock.official],
      [this.store.customNodesDir, lock.custom],
    ] as const) {
      try {
        const info = await stat(dir);
        if (info.isDirectory()) {
          await nextRegistry.loadSchemasDirectory(dir, entries);
        }
      } catch {
        // Directory does not exist yet
      }
    }

    const nextCreds = (await this.store.loadSecrets()) as Record<
      string,
      JsonValue
    >;
    const nextSecrets = buildSecretList(process.env, nextCreds);
    const data = await this.store.load();

    const nextWorkflows = new Map<string, ICompiledWorkflow>();
    const nextHashes = new Map<string, string>();
    const nextStatuses = new Map<string, WorkflowStatusEntry>();
    const nextWebhooks = new Map<string, WebhookRouteEntry>();

    for (const [entryName, entry] of Object.entries(data.workflows)) {
      try {
        const yamlBytes = await Bun.file(entry.path).bytes();
        const hash = new Bun.CryptoHasher("sha256")
          .update(yamlBytes)
          .digest("hex");
        const compiled = await compileWorkflowFromFile(entry.path, (type) =>
          nextRegistry.getSchema(type),
        );

        const triggers: string[] = [];
        const webhooks: string[] = [];

        for (const node of compiled.nodes.values()) {
          if (node.schema.kind === "trigger") {
            triggers.push(node.definition.name);
          } else if (
            node.schema.kind === "webhook" &&
            typeof node.definition.params?.path === "string"
          ) {
            const rawPath = node.definition.params.path;
            const norm = rawPath.startsWith("/") ? rawPath : `/${rawPath}`;
            if (nextWebhooks.has(norm)) {
              throw new NotchDiagnosticError({
                code: "WF_DUPLICATE_WEBHOOK",
                message: `Cross-workflow webhook route collision on "${norm}"`,
                location: `${compiled.name}.nodes.${node.definition.name}.params.path`,
                hint: `Route "${norm}" is already registered by another workflow.`,
              });
            }
            const rawMethods = node.definition.params.methods;
            const methods =
              Array.isArray(rawMethods) && rawMethods.length > 0
                ? rawMethods.map((m) => String(m).toUpperCase())
                : ["POST"];
            nextWebhooks.set(norm, { workflow: compiled, node, methods });
            webhooks.push(norm);
          }
        }

        nextWorkflows.set(compiled.name, compiled);
        nextHashes.set(compiled.name, hash);
        nextStatuses.set(compiled.name, {
          name: compiled.name,
          status: "active",
          nodeCount: compiled.nodes.size,
          triggers,
          webhooks,
          ...(compiled.log ? { log: compiled.log } : {}),
        });
      } catch (err) {
        const prev = this.workflows.get(entryName);
        const msg = redactText(
          err instanceof Error ? err.message : String(err),
          nextSecrets,
        );
        console.error(`[notch] failed to load workflow "${entryName}": ${msg}`);
        if (prev) {
          // Keep old working version active when a reload edit is invalid
          nextWorkflows.set(prev.name, prev);
          const prevHash = this.workflowHashes.get(prev.name);
          if (prevHash) nextHashes.set(prev.name, prevHash);
          const prevStatus = this.workflowStatuses.get(prev.name);
          if (prevStatus) {
            nextStatuses.set(prev.name, { ...prevStatus, error: msg });
          }
          for (const [routePath, route] of this.webhookRoutes.entries()) {
            if (
              route.workflow.name === prev.name &&
              !nextWebhooks.has(routePath)
            ) {
              nextWebhooks.set(routePath, route);
            }
          }
        } else {
          nextStatuses.set(entryName, {
            name: entryName,
            status: "failed",
            error: msg,
            nodeCount: 0,
            triggers: [],
            webhooks: [],
          });
        }
      }
    }

    // Stop triggers for removed or changed workflows; preserve unchanged triggers
    for (let i = this.activeTriggers.length - 1; i >= 0; i--) {
      const active = this.activeTriggers[i]!;
      const newHash = nextHashes.get(active.workflowName);
      if (!newHash || newHash !== active.hash) {
        this.activeTriggers.splice(i, 1);
        active.controller.abort();
        await active.close?.();
      }
    }

    this.registry = nextRegistry;
    this.engine = new WorkflowExecutor(this.registry);
    this.creds = nextCreds;
    this.secretList = nextSecrets;
    this.journal = new RunJournal(this.store.journalDir, this.secretList);

    this.workflows.clear();
    for (const [k, v] of nextWorkflows) this.workflows.set(k, v);
    this.workflowHashes.clear();
    for (const [k, v] of nextHashes) this.workflowHashes.set(k, v);
    this.workflowStatuses.clear();
    for (const [k, v] of nextStatuses) this.workflowStatuses.set(k, v);
    this.webhookRoutes.clear();
    for (const [k, v] of nextWebhooks) this.webhookRoutes.set(k, v);

    // Start triggers for new/changed workflows
    const activeNames = new Set(this.activeTriggers.map((t) => t.workflowName));
    for (const wf of this.workflows.values()) {
      if (activeNames.has(wf.name)) continue;
      await this.startTriggersForWorkflow(wf, nextHashes.get(wf.name) ?? "");
    }

    return this.workflows.size;
  }

  private async startTriggersForWorkflow(
    workflow: ICompiledWorkflow,
    hash: string,
  ): Promise<void> {
    for (const compiledNode of workflow.nodes.values()) {
      if (compiledNode.schema.kind !== "trigger") continue;
      const registered = await this.registry.resolve(
        compiledNode.definition.type,
      );
      if (!registered?.implementation?.start) continue;

      const controller = new AbortController();
      const ctx = new TriggerContext({
        node: compiledNode,
        mode: "daemon",
        signal: controller.signal,
        creds: this.creds,
        expressionCache: workflow.parsedExpressions,
        pathContext: {
          workflowName: workflow.name,
          ...(workflow.sourcePath
            ? { workflowSourcePath: workflow.sourcePath }
            : {}),
          homeDir: this.store.homeDir,
        },
        onEmit: async (items: Item[]) => {
          const runId = crypto.randomUUID();
          const admission = this.tryAdmitRun(workflow, runId, () =>
            this.executeTrackedRun(workflow, runId, {
              startNode: compiledNode.definition.name,
              initialData: [items],
            }),
          );
          if (!admission.accepted) {
            await this.journal.record({
              event: "skipped",
              runId,
              workflow: workflow.name,
              status: "skipped",
              reason: admission.reason,
            });
            return { accepted: false };
          }
          void admission.promise.catch(() => undefined);
          return { accepted: true };
        },
        onFail: (err) => {
          console.error(
            `[notch] trigger error in "${workflow.name}/${compiledNode.definition.name}":`,
            redactText(err.message, this.secretList),
          );
        },
      });

      const handle: TriggerHandle = await registered.implementation.start(ctx);
      this.activeTriggers.push({
        workflowName: workflow.name,
        hash,
        controller,
        ...(handle.stop ? { close: handle.stop } : {}),
      });
    }
  }

  /**
   * Stops accepting new events, closes triggers, drains in-flight runs up to
   * `drainTimeoutMs`, cancels any remaining runs, flushes the journal, and exits listeners.
   */
  async stop(): Promise<void> {
    this.draining = true;
    await this.stopTriggers();

    const drainResult = await Promise.race([
      this.queue.drain().then(() => "drained" as const),
      Bun.sleep(this.drainTimeoutMs).then(() => "timeout" as const),
    ]);

    if (drainResult === "timeout") {
      for (const controller of this.activeRunControllers) {
        controller.abort();
      }
      await Promise.race([this.queue.drain(), Bun.sleep(2000)]);
    }

    await this.journal.flush();

    this.webhookServer?.stop(true);
    this.controlServer?.stop(true);
    this.webhookServer = undefined;
    this.controlServer = undefined;

    await rm(this.store.daemonJsonPath, { force: true }).catch(() => undefined);
    await this.releaseDaemonLock();
  }

  private async stopTriggers(): Promise<void> {
    while (this.activeTriggers.length > 0) {
      const active = this.activeTriggers.pop()!;
      active.controller.abort();
      await active.close?.();
    }
  }

  private tryAdmitRun<T>(
    workflow: ICompiledWorkflow,
    runId: string,
    task: () => Promise<T>,
  ):
    | { accepted: true; promise: Promise<T> }
    | { accepted: false; reason: "draining" | "full" } {
    if (this.draining) {
      return { accepted: false, reason: "draining" };
    }

    const admission = this.queue.tryEnqueue(async () => {
      await this.acquireWorkflowSlot(workflow.name, workflow.maxConcurrency);
      try {
        return await task();
      } finally {
        this.releaseWorkflowSlot(workflow.name);
      }
    });
    if (!admission.accepted) {
      return admission;
    }

    void this.journal.record({
      event: "accepted",
      runId,
      workflow: workflow.name,
      status: "accepted",
    });

    return { accepted: true, promise: admission.promise };
  }

  private async acquireWorkflowSlot(
    workflowName: string,
    limit: number,
  ): Promise<void> {
    const max = Math.max(1, limit);
    while ((this.activeByWorkflow.get(workflowName) ?? 0) >= max) {
      await new Promise<void>((resolve) => {
        const list = this.workflowWaiters.get(workflowName) ?? [];
        list.push(resolve);
        this.workflowWaiters.set(workflowName, list);
      });
    }
    this.activeByWorkflow.set(
      workflowName,
      (this.activeByWorkflow.get(workflowName) ?? 0) + 1,
    );
  }

  private releaseWorkflowSlot(workflowName: string): void {
    const curr = this.activeByWorkflow.get(workflowName) ?? 1;
    if (curr <= 1) {
      this.activeByWorkflow.delete(workflowName);
    } else {
      this.activeByWorkflow.set(workflowName, curr - 1);
    }
    const waiters = this.workflowWaiters.get(workflowName);
    if (waiters && waiters.length > 0) {
      const next = waiters.shift()!;
      if (waiters.length === 0) {
        this.workflowWaiters.delete(workflowName);
      }
      next();
    }
  }

  private async executeTrackedRun(
    workflow: ICompiledWorkflow,
    runId: string,
    options: {
      startNode: string;
      initialData: Item[][];
      onSendResponse?: (res: HttpResponse) => void;
    },
  ) {
    const controller = new AbortController();
    this.activeRunControllers.add(controller);
    const startMs = Date.now();
    await this.journal.record({
      event: "started",
      runId,
      workflow: workflow.name,
      status: "started",
    });

    try {
      const res = await this.engine.run(workflow, {
        startNode: options.startNode,
        initialData: options.initialData,
        creds: this.creds,
        homeDir: this.store.homeDir,
        abortSignal: controller.signal,
        ...(options.onSendResponse
          ? { onSendResponse: options.onSendResponse }
          : {}),
      });
      await this.journal.record({
        event: "finished",
        runId,
        workflow: workflow.name,
        status: res.status,
        ms: Date.now() - startMs,
        ...(res.error?.message ? { error: res.error.message } : {}),
      });
      if (!res.ok) {
        console.error(
          `[notch] run failed for "${workflow.name}" (runId=${res.runId}):`,
          redactText(
            res.error?.message ?? "Workflow execution failed",
            this.secretList,
          ),
        );
      }
      return res;
    } finally {
      this.activeRunControllers.delete(controller);
    }
  }

  private async handleControlRequest(req: Request): Promise<Response> {
    const url = new URL(req.url);
    const authHeader = req.headers.get("authorization") ?? "";
    if (!safeBearerEqual(authHeader, `Bearer ${this.controlToken}`)) {
      return Response.json(
        { ok: false, error: "Unauthorized" },
        { status: 401 },
      );
    }

    if (url.pathname === "/_notch/status" && req.method === "GET") {
      return Response.json({
        ok: true,
        workflows: [...this.workflowStatuses.values()],
        webhooks: [...this.webhookRoutes.keys()],
        queue: this.queue.getStats(),
      });
    }

    if (url.pathname === "/_notch/reload" && req.method === "POST") {
      const count = await this.reloadAll();
      return Response.json({ ok: true, workflowCount: count });
    }

    if (url.pathname === "/_notch/stop" && req.method === "POST") {
      if (this.onStopRequested) {
        queueMicrotask(() => this.onStopRequested!());
      } else {
        queueMicrotask(() => void this.stop());
      }
      return Response.json({ ok: true, stopping: true });
    }

    return Response.json({ ok: false, error: "Not found" }, { status: 404 });
  }

  private async handleWebhookRequest(req: Request): Promise<Response> {
    if (this.draining) {
      return Response.json(
        { ok: false, error: "Server is draining" },
        { status: 503 },
      );
    }

    const url = new URL(req.url);
    const route = this.webhookRoutes.get(url.pathname);
    if (!route) {
      return Response.json({ ok: false, error: "Not Found" }, { status: 404 });
    }

    if (route.failed) {
      return Response.json(
        { ok: false, error: "Workflow is currently in failed state" },
        { status: 503 },
      );
    }

    if (!route.methods.includes(req.method.toUpperCase())) {
      return Response.json(
        { ok: false, error: `Method ${req.method} not allowed` },
        { status: 405, headers: { allow: route.methods.join(", ") } },
      );
    }

    const registered = await this.registry.resolve(route.node.definition.type);
    if (!registered?.implementation?.handle) {
      return Response.json(
        { ok: false, error: "Webhook implementation missing" },
        { status: 500 },
      );
    }

    const bodyRead = await readRequestBodyWithLimit(req, this.maxBodyBytes);
    if (!bodyRead.ok) {
      return Response.json(
        { ok: false, error: "Payload Too Large" },
        { status: 413 },
      );
    }

    const headers: Record<string, string> = {};
    req.headers.forEach((value, key) => {
      headers[key.toLowerCase()] = value;
    });

    const query: Record<string, string> = {};
    url.searchParams.forEach((value, key) => {
      query[key] = value;
    });

    const rawBytes = bodyRead.bytes;
    const rawText = new TextDecoder().decode(rawBytes);
    let body: JsonValue = rawText;
    if (headers["content-type"]?.includes("application/json") && rawText) {
      try {
        body = JSON.parse(rawText) as JsonValue;
      } catch {
        return Response.json(
          { ok: false, error: "Invalid JSON body" },
          { status: 400 },
        );
      }
    }

    const ctx = new WebhookContext({
      node: route.node,
      method: req.method,
      body,
      rawBody: rawBytes,
      headers,
      query,
      signal: req.signal,
      creds: this.creds,
      expressionCache: route.workflow.parsedExpressions,
      pathContext: {
        workflowName: route.workflow.name,
        ...(route.workflow.sourcePath
          ? { workflowSourcePath: route.workflow.sourcePath }
          : {}),
        homeDir: this.store.homeDir,
      },
    });

    const hookResult = await registered.implementation.handle(ctx);
    if (!hookResult.items || hookResult.items.length === 0) {
      const status = validateHttpStatus(hookResult.response?.status, 200);
      return Response.json(hookResult.response?.body ?? { ok: true }, {
        status,
        headers: sanitizeResponseHeaders(hookResult.response?.headers),
      });
    }

    const responseMode = String(
      route.node.definition.params?.responseMode ?? "immediate",
    );
    const responseTimeoutMs = Number(
      route.node.definition.params?.responseTimeoutMs ?? 30_000,
    );
    const runId = crypto.randomUUID();

    if (responseMode === "responseNode") {
      let resolveDeferred!: (res: HttpResponse) => void;
      const deferredPromise = new Promise<HttpResponse>((resolve) => {
        resolveDeferred = resolve;
      });

      const admission = this.tryAdmitRun(route.workflow, runId, () =>
        this.executeTrackedRun(route.workflow, runId, {
          startNode: route.node.definition.name,
          initialData: [hookResult.items!],
          onSendResponse: (res) => resolveDeferred(res),
        }),
      );

      if (!admission.accepted) {
        return Response.json(
          {
            ok: false,
            error:
              admission.reason === "draining"
                ? "Server is draining"
                : "Queue capacity exceeded",
          },
          {
            status: admission.reason === "draining" ? 503 : 429,
            ...(admission.reason === "full"
              ? { headers: { "retry-after": "1" } }
              : {}),
          },
        );
      }

      const raceResult = await Promise.race([
        deferredPromise.then((res) => ({ kind: "responded" as const, res })),
        admission.promise.then((runResult) => ({
          kind: "finished" as const,
          runResult,
        })),
        Bun.sleep(responseTimeoutMs).then(() => ({ kind: "timeout" as const })),
      ]);

      if (raceResult.kind === "responded") {
        // Keep run running in background; respond immediately
        void admission.promise.catch(() => undefined);
        const status = validateHttpStatus(raceResult.res.status, 200);
        return Response.json(raceResult.res.body ?? { ok: true }, {
          status,
          headers: sanitizeResponseHeaders(raceResult.res.headers),
        });
      }

      if (raceResult.kind === "timeout") {
        void admission.promise.catch(() => undefined);
        return Response.json(
          { ok: false, error: "Response timeout", runId },
          { status: 504 },
        );
      }

      // Run finished before respond() was called
      if (!raceResult.runResult.ok) {
        return Response.json(
          {
            ok: false,
            error: redactText(
              raceResult.runResult.error?.message ??
                "Workflow execution failed",
              this.secretList,
            ),
          },
          { status: 500 },
        );
      }

      const status = validateHttpStatus(hookResult.response?.status, 200);
      return Response.json(hookResult.response?.body ?? { ok: true }, {
        status,
        headers: sanitizeResponseHeaders(hookResult.response?.headers),
      });
    }

    if (responseMode === "lastNode") {
      const admission = this.tryAdmitRun(route.workflow, runId, () =>
        this.executeTrackedRun(route.workflow, runId, {
          startNode: route.node.definition.name,
          initialData: [hookResult.items!],
        }),
      );

      if (!admission.accepted) {
        return Response.json(
          {
            ok: false,
            error:
              admission.reason === "draining"
                ? "Server is draining"
                : "Queue capacity exceeded",
          },
          {
            status: admission.reason === "draining" ? 503 : 429,
            ...(admission.reason === "full"
              ? { headers: { "retry-after": "1" } }
              : {}),
          },
        );
      }

      const runResult = await admission.promise;
      if (!runResult.ok) {
        return Response.json(
          {
            ok: false,
            error: redactText(
              runResult.error?.message ?? "Workflow execution failed",
              this.secretList,
            ),
          },
          { status: 500 },
        );
      }

      return Response.json(
        { ok: true, runId, outputs: runResult.outputs[0] ?? [] },
        { status: 200 },
      );
    }

    // immediate mode (202 Accepted)
    const admission = this.tryAdmitRun(route.workflow, runId, () =>
      this.executeTrackedRun(route.workflow, runId, {
        startNode: route.node.definition.name,
        initialData: [hookResult.items!],
      }),
    );

    if (!admission.accepted) {
      return Response.json(
        {
          ok: false,
          error:
            admission.reason === "draining"
              ? "Server is draining"
              : "Queue capacity exceeded",
        },
        {
          status: admission.reason === "draining" ? 503 : 429,
          ...(admission.reason === "full"
            ? { headers: { "retry-after": "1" } }
            : {}),
        },
      );
    }

    void admission.promise.catch(() => undefined);
    const status = validateHttpStatus(hookResult.response?.status, 202);
    return Response.json(hookResult.response?.body ?? { ok: true, runId }, {
      status,
      headers: sanitizeResponseHeaders(hookResult.response?.headers),
    });
  }

  private async assertNoLiveDaemon(): Promise<void> {
    const file = Bun.file(this.store.daemonJsonPath);
    if (!(await file.exists())) return;
    try {
      const existing = (await file.json()) as {
        controlPort?: number;
        port?: number;
        token?: string;
      };
      const probePort = existing.controlPort ?? existing.port;
      if (typeof probePort !== "number" || !existing.token) return;
      const res = await fetch(`http://127.0.0.1:${probePort}/_notch/status`, {
        headers: { authorization: `Bearer ${existing.token}` },
        signal: AbortSignal.timeout(1000),
      });
      if (res.ok) {
        throw new Error(
          `Notch daemon is already running on 127.0.0.1:${probePort}`,
        );
      }
    } catch (err) {
      if (
        err instanceof Error &&
        err.message.startsWith("Notch daemon is already running")
      ) {
        throw err;
      }
    }
  }

  private async acquireDaemonLock(): Promise<void> {
    try {
      const handle = await open(this.store.daemonLockPath, "wx", 0o600);
      try {
        await handle.writeFile(
          JSON.stringify({ pid: process.pid, ts: Date.now() }),
        );
      } finally {
        await handle.close();
      }
      this.daemonLockAcquired = true;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code !== "EEXIST") throw err;

      let stale = false;
      try {
        const parsed = (await Bun.file(this.store.daemonLockPath).json()) as {
          pid?: number;
        };
        if (typeof parsed.pid === "number") {
          try {
            process.kill(parsed.pid, 0);
          } catch (killErr) {
            if ((killErr as NodeJS.ErrnoException).code !== "EPERM") {
              stale = true;
            }
          }
        }
      } catch {
        stale = true;
      }

      if (!stale) {
        throw new Error("Another Notch daemon is starting or running");
      }
      await rm(this.store.daemonLockPath, { force: true });
      await this.acquireDaemonLock();
    }
  }

  private async releaseDaemonLock(): Promise<void> {
    if (!this.daemonLockAcquired) return;
    this.daemonLockAcquired = false;
    await rm(this.store.daemonLockPath, { force: true }).catch(() => undefined);
  }
}
