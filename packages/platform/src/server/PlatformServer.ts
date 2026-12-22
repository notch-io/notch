/**
 * Plain-HTTP `Bun.serve` editor server for `@notch/platform` (`notch platform`).
 * Zero SSE, zero WebSockets, zero contact with `DaemonServer`.
 *
 * @module @notch/platform/server
 */

import { stat } from "node:fs/promises";
import { NodeRegistry, WorkflowExecutor } from "@notch/core";
import type {
  IBootstrapResponse,
  IExportWorkflowResponse,
  IPlatformRuntimeConfig,
  IPlatformServerOptions,
  IRunSingleNodeRequest,
  IRunSingleNodeResponse,
  IRunWorkflowRequest,
  IRunWorkflowResponse,
  ISaveSecretsRequest,
  IValidateResponse,
} from "../types/index.ts";
import uiHtml from "../../dist/ui/index.html" with { type: "text" };
import { readJournalRuns, readWorkflowLogs } from "./LogsService.ts";
import { RunTracker } from "./RunTracker.ts";
import {
  listMaskedSecrets,
  revealSecretValue,
  saveSecretsMap,
} from "./SecretsService.ts";
import {
  importWorkflowFromPath,
  saveWorkflowToPath,
  serializeWorkflowYaml,
  validateWorkflowInput,
} from "./WorkflowYamlService.ts";

const maxRequestBodyBytes = 4 * 1024 * 1024;

/** Running handle returned by `startPlatformServer()`. */
export interface IPlatformServerHandle {
  readonly host: string;
  readonly port: number;
  readonly url: string;
  stop(): Promise<void>;
}

async function isDir(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isDirectory();
  } catch {
    return false;
  }
}

async function loadRegistry(
  runtime: IPlatformRuntimeConfig,
): Promise<NodeRegistry> {
  const registry = new NodeRegistry();
  const lock = await runtime.loadNodesLock();
  for (const [dir, entries] of [
    [runtime.nodesDir, lock.official],
    [runtime.customNodesDir, lock.custom],
  ] as const) {
    if (await isDir(dir)) {
      await registry.loadSchemasDirectory(dir, entries);
    }
  }
  return registry;
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
    },
  });
}

function isAllowedOrigin(req: Request, host: string, port: number): boolean {
  const origin = req.headers.get("origin");
  if (!origin) return true;
  try {
    const parsed = new URL(origin);
    const allowedHosts = new Set([host, "127.0.0.1", "localhost", "[::1]"]);
    return (
      allowedHosts.has(parsed.hostname) &&
      (parsed.port === String(port) || parsed.port === "")
    );
  } catch {
    return false;
  }
}

async function readJsonBody<T>(
  req: Request,
): Promise<{ ok: true; data: T } | { ok: false; response: Response }> {
  const len = Number(req.headers.get("content-length") ?? "0");
  if (len > maxRequestBodyBytes) {
    return {
      ok: false,
      response: jsonResponse(
        { ok: false, error: "Request body too large" },
        413,
      ),
    };
  }
  try {
    const text = await req.text();
    if (text.length > maxRequestBodyBytes) {
      return {
        ok: false,
        response: jsonResponse(
          { ok: false, error: "Request body too large" },
          413,
        ),
      };
    }
    return { ok: true, data: JSON.parse(text) as T };
  } catch {
    return {
      ok: false,
      response: jsonResponse({ ok: false, error: "Invalid JSON body" }, 400),
    };
  }
}

/**
 * Starts the standalone plain-HTTP Notch Platform server on `host:port`.
 */
export async function startPlatformServer(
  options: IPlatformServerOptions,
): Promise<IPlatformServerHandle> {
  const host = options.host ?? "127.0.0.1";
  const requestedPort = options.port ?? 5680;
  const { runtime } = options;
  const runTracker = new RunTracker();
  let actualPort = requestedPort;

  const server = Bun.serve({
    hostname: host,
    port: requestedPort,
    async fetch(req: Request): Promise<Response> {
      const url = new URL(req.url);
      const { pathname } = url;

      if (pathname.startsWith("/api/")) {
        if (!isAllowedOrigin(req, host, actualPort)) {
          return jsonResponse({ ok: false, error: "Forbidden origin" }, 403);
        }

        if (pathname === "/api/bootstrap" && req.method === "GET") {
          const payload: IBootstrapResponse = {};
          if (options.initialFile) {
            const registry = await loadRegistry(runtime);
            const imported = await importWorkflowFromPath(
              options.initialFile,
              (t) => registry.getSchema(t),
            );
            payload.initialFile = options.initialFile;
            if (imported.workflow) payload.initialWorkflow = imported.workflow;
            if (imported.diagnostics.length > 0) {
              payload.initialDiagnostics = imported.diagnostics;
            }
          }
          return jsonResponse(payload);
        }

        if (pathname === "/api/nodes" && req.method === "GET") {
          const registry = await loadRegistry(runtime);
          const broken = [...registry.getBrokenNodes().entries()].map(
            ([name, error]) => ({ name, error }),
          );
          return jsonResponse({ nodes: registry.listSchemas(), broken });
        }

        if (pathname === "/api/workflow/validate" && req.method === "POST") {
          const parsed = await readJsonBody<{
            yaml?: string;
            workflow?: unknown;
          }>(req);
          if (!parsed.ok) return parsed.response;
          const registry = await loadRegistry(runtime);
          const res = validateWorkflowInput(parsed.data, (t) =>
            registry.getSchema(t),
          );
          const resolvedPorts: Record<
            string,
            { inputs: string[]; outputs: string[] }
          > = {};
          if (res.compiled) {
            for (const [name, compiledNode] of res.compiled.nodes.entries()) {
              resolvedPorts[name] = {
                inputs: compiledNode.resolvedInputs ?? ["main"],
                outputs: compiledNode.resolvedOutputs ?? ["main"],
              };
            }
          }
          const body: IValidateResponse = {
            ok: res.ok,
            diagnostics: res.diagnostics,
            ...(res.compiled ? { startNodes: res.compiled.startNodes } : {}),
            ...(res.compiled ? { resolvedPorts } : {}),
          };
          return jsonResponse(body);
        }

        if (pathname === "/api/workflow/import" && req.method === "POST") {
          const parsed = await readJsonBody<{ path?: string; yaml?: string }>(
            req,
          );
          if (!parsed.ok) return parsed.response;
          const registry = await loadRegistry(runtime);
          if (typeof parsed.data.path === "string" && parsed.data.path.trim()) {
            const res = await importWorkflowFromPath(
              parsed.data.path.trim(),
              (t) => registry.getSchema(t),
            );
            return jsonResponse(res, res.ok ? 200 : 400);
          }
          if (typeof parsed.data.yaml === "string") {
            const res = validateWorkflowInput({ yaml: parsed.data.yaml }, (t) =>
              registry.getSchema(t),
            );
            return jsonResponse(
              {
                ok: Boolean(res.definition),
                ...(res.definition ? { workflow: res.definition } : {}),
                diagnostics: res.diagnostics,
              },
              res.definition ? 200 : 400,
            );
          }
          return jsonResponse(
            {
              ok: false,
              diagnostics: [
                {
                  code: "IMPORT_MISSING_INPUT",
                  message: "Provide either an absolute path or YAML text",
                },
              ],
            },
            400,
          );
        }

        if (pathname === "/api/workflow/export" && req.method === "POST") {
          const parsed = await readJsonBody<{
            workflow: IRunWorkflowRequest["workflow"];
          }>(req);
          if (!parsed.ok) return parsed.response;
          const registry = await loadRegistry(runtime);
          const validated = validateWorkflowInput(
            { workflow: parsed.data.workflow },
            (t) => registry.getSchema(t),
          );
          const yaml = serializeWorkflowYaml(parsed.data.workflow);
          const body: IExportWorkflowResponse = {
            ok: true,
            yaml,
            diagnostics: validated.diagnostics,
          };
          return jsonResponse(body);
        }

        if (pathname === "/api/workflow/save" && req.method === "POST") {
          const parsed = await readJsonBody<{
            path: string;
            workflow: IRunWorkflowRequest["workflow"];
          }>(req);
          if (!parsed.ok) return parsed.response;
          const registry = await loadRegistry(runtime);
          const res = await saveWorkflowToPath(
            parsed.data.path.trim(),
            parsed.data.workflow,
            (t) => registry.getSchema(t),
          );
          return jsonResponse(res, res.ok ? 200 : 400);
        }

        if (pathname === "/api/run" && req.method === "POST") {
          const parsed = await readJsonBody<IRunWorkflowRequest>(req);
          if (!parsed.ok) return parsed.response;
          const registry = await loadRegistry(runtime);
          const validated = validateWorkflowInput(
            { workflow: parsed.data.workflow },
            (t) => registry.getSchema(t),
          );
          if (!validated.ok || !validated.compiled) {
            return jsonResponse(
              {
                runId: crypto.randomUUID(),
                ok: false,
                status: "error",
                handledErrors: 0,
                error: {
                  message:
                    validated.diagnostics[0]?.message ??
                    "Workflow validation failed",
                },
                outputs: [],
                nodes: [],
                executedNodes: [],
                diagnostics: validated.diagnostics,
              } satisfies IRunWorkflowResponse,
              400,
            );
          }

          if (parsed.data.sourcePath) {
            validated.compiled.sourcePath = parsed.data.sourcePath;
          }

          const creds = await runtime.loadSecrets().catch(() => ({}));
          const runId = crypto.randomUUID();
          const controller = runTracker.create(runId);
          try {
            const executor = new WorkflowExecutor(registry);
            const result = await executor.run(validated.compiled, {
              ...(parsed.data.startNode
                ? { startNode: parsed.data.startNode }
                : {}),
              ...(parsed.data.pinnedOutputs
                ? { pinnedOutputs: parsed.data.pinnedOutputs }
                : {}),
              creds,
              homeDir: runtime.homeDir,
              abortSignal: controller.signal,
              captureNodeOutputs: true,
            });
            const body: IRunWorkflowResponse = {
              runId,
              ok: result.ok,
              status: result.status,
              handledErrors: result.handledErrors,
              ...(result.error ? { error: result.error } : {}),
              outputs: result.outputs,
              nodes: result.nodes,
              executedNodes: result.executedNodes,
              ...(result.nodeOutputs
                ? { nodeOutputs: result.nodeOutputs }
                : {}),
            };
            return jsonResponse(body);
          } finally {
            runTracker.finish(runId);
          }
        }

        if (pathname === "/api/run-node" && req.method === "POST") {
          const parsed = await readJsonBody<IRunSingleNodeRequest>(req);
          if (!parsed.ok) return parsed.response;
          const registry = await loadRegistry(runtime);
          const rawWf = parsed.data.workflow;
          const keepNames = new Set<string>([parsed.data.nodeName]);
          let added = true;
          while (added) {
            added = false;
            for (const c of rawWf.connections) {
              if (keepNames.has(c.to) && !keepNames.has(c.from)) {
                keepNames.add(c.from);
                added = true;
              }
            }
          }
          const scopedNodes = rawWf.nodes.filter((n) => keepNames.has(n.name));
          const scopedConns = rawWf.connections.filter(
            (c) => keepNames.has(c.from) && keepNames.has(c.to),
          );
          const hasStarter = scopedNodes.some((n) => {
            const k = registry.getSchema(n.type)?.kind;
            return k === "trigger" || k === "webhook";
          });
          if (!hasStarter && scopedNodes.length > 0) {
            const trigSchema = registry
              .listSchemas()
              .find((s) => s.kind === "trigger");
            if (trigSchema) {
              const incomingSet = new Set(scopedConns.map((c) => c.to));
              const roots = scopedNodes.filter((n) => !incomingSet.has(n.name));
              const synName = "__notch_manual_trigger__";
              scopedNodes.unshift({ name: synName, type: trigSchema.name });
              for (const r of roots) {
                scopedConns.push({ from: synName, to: r.name });
              }
            }
          }
          const scopedWf = {
            ...rawWf,
            nodes: scopedNodes,
            connections: scopedConns,
          };
          const validated = validateWorkflowInput({ workflow: scopedWf }, (t) =>
            registry.getSchema(t),
          );
          if (!validated.ok || !validated.compiled) {
            return jsonResponse(
              {
                runId: crypto.randomUUID(),
                ok: false,
                status: "failed",
                ms: 0,
                itemsIn: 0,
                itemsOut: 0,
                inputs: {},
                outputs: {},
                error: {
                  message:
                    validated.diagnostics[0]?.message ??
                    "Workflow validation failed",
                  node: parsed.data.nodeName,
                },
                diagnostics: validated.diagnostics,
              } satisfies IRunSingleNodeResponse,
              400,
            );
          }

          if (parsed.data.sourcePath) {
            validated.compiled.sourcePath = parsed.data.sourcePath;
          }

          const creds = await runtime.loadSecrets().catch(() => ({}));
          const runId = crypto.randomUUID();
          const controller = runTracker.create(runId);
          try {
            const executor = new WorkflowExecutor(registry);
            const result = await executor.runSingleNode(
              validated.compiled,
              parsed.data.nodeName,
              {
                ...(parsed.data.inputPorts
                  ? { inputPorts: parsed.data.inputPorts }
                  : {}),
                ...(parsed.data.upstreamOutputs
                  ? { upstreamOutputs: parsed.data.upstreamOutputs }
                  : {}),
                creds,
                homeDir: runtime.homeDir,
                abortSignal: controller.signal,
              },
            );
            return jsonResponse({
              ...result,
              runId,
            } satisfies IRunSingleNodeResponse);
          } finally {
            runTracker.finish(runId);
          }
        }

        const stopMatch = /^\/api\/runs\/([^/]+)\/stop$/.exec(pathname);
        if (stopMatch && req.method === "POST") {
          const runId = decodeURIComponent(stopMatch[1]!);
          const canceled = runTracker.cancel(runId);
          return jsonResponse({ ok: canceled, runId });
        }

        if (pathname === "/api/runs" && req.method === "GET") {
          const workflow = url.searchParams.get("workflow") ?? undefined;
          const status = url.searchParams.get("status") ?? undefined;
          const res = await readJournalRuns(runtime.journalDir, {
            ...(workflow ? { workflow } : {}),
            ...(status ? { status } : {}),
          });
          return jsonResponse(res);
        }

        if (pathname === "/api/logs" && req.method === "GET") {
          const targetPath = url.searchParams.get("path");
          if (!targetPath) {
            return jsonResponse(
              { ok: false, lines: [], error: "Missing ?path=<log-path>" },
              400,
            );
          }
          const maxLines = Number(url.searchParams.get("lines") ?? "100");
          const workflowName = url.searchParams.get("workflow") ?? undefined;
          const workflowSourcePath =
            url.searchParams.get("sourcePath") ?? undefined;
          const res = await readWorkflowLogs(targetPath, {
            homeDir: runtime.homeDir,
            ...(workflowName ? { workflowName } : {}),
            ...(workflowSourcePath ? { workflowSourcePath } : {}),
            ...(Number.isFinite(maxLines) ? { maxLines } : {}),
          });
          return jsonResponse(res, res.ok ? 200 : 400);
        }

        if (pathname === "/api/secrets" && req.method === "GET") {
          const secrets = await runtime.loadSecrets().catch(() => ({}));
          return jsonResponse(listMaskedSecrets(runtime.secretsPath, secrets));
        }

        if (pathname === "/api/secrets/reveal" && req.method === "POST") {
          const parsed = await readJsonBody<{ service: string; key: string }>(
            req,
          );
          if (!parsed.ok) return parsed.response;
          const secrets = await runtime.loadSecrets().catch(() => ({}));
          const res = revealSecretValue(
            secrets,
            parsed.data.service,
            parsed.data.key,
          );
          return jsonResponse(res, res.ok ? 200 : 404);
        }

        if (pathname === "/api/secrets" && req.method === "PUT") {
          const parsed = await readJsonBody<ISaveSecretsRequest>(req);
          if (!parsed.ok) return parsed.response;
          try {
            await saveSecretsMap(runtime.secretsPath, parsed.data.secrets);
            const updated = await runtime.loadSecrets().catch(() => ({}));
            return jsonResponse(
              listMaskedSecrets(runtime.secretsPath, updated),
            );
          } catch (err) {
            return jsonResponse(
              {
                ok: false,
                error: err instanceof Error ? err.message : String(err),
              },
              400,
            );
          }
        }

        return jsonResponse({ ok: false, error: "Not found" }, 404);
      }

      return new Response(uiHtml as unknown as string, {
        status: 200,
        headers: {
          "content-type": "text/html; charset=utf-8",
          "cache-control": "no-store",
        },
      });
    },
  });

  actualPort = server.port ?? requestedPort;
  const displayHost = host === "0.0.0.0" ? "127.0.0.1" : host;

  return {
    host,
    port: actualPort,
    url: `http://${displayHost}:${actualPort}`,
    async stop(): Promise<void> {
      runTracker.cancelAll();
      server.stop(true);
    },
  };
}
