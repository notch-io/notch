/**
 * Central in-memory editor state for `@notch/platform`.
 * Holds workflow definition, ephemeral canvas node positions (never persisted to YAML),
 * ephemeral pinned node outputs (never persisted to YAML), run results, and UI view state.
 *
 * @module @notch/platform/ui/state
 */

import type { INodeIoSnapshot, INodeRunSummary } from "@notch/core";
import type { Item } from "@notch/node-api";
import type {
  IActionSchema,
  IWorkflowConnectionDefinition,
  IWorkflowDefinition,
  IWorkflowNodeDefinition,
} from "@notch/workflow";
import { createContext } from "preact";
import {
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "preact/hooks";
import type {
  IApiDiagnostic,
  IRunWorkflowResponse,
} from "../../types/index.ts";
import {
  fetchBootstrap,
  fetchNodes,
  runSingleNode,
  runWorkflow,
  stopRun,
  validateWorkflow,
} from "../api/index.ts";
import {
  canvasHorizontalStep,
  computeCenteredLayout,
  type ICanvasPoint,
} from "../canvas/AutoLayout.ts";
import {
  addConnectionSafe,
  deriveWorkflowName,
  renameNodeInWorkflow,
  uniqueNodeName,
} from "./WorkflowGraphOps.ts";

export type ActiveTab = "editor" | "secrets" | "logs";
export type RightDrawerMode = "none" | "nodes" | "yaml";
export type ThemeMode = "light" | "dark";

export interface IEditorContextValue {
  workflow: IWorkflowDefinition;
  sourcePath: string | undefined;
  schemas: Map<string, IActionSchema>;
  brokenNodes: Array<{ name: string; error: string }>;
  resolvedPorts: Record<string, { inputs: string[]; outputs: string[] }>;
  diagnostics: IApiDiagnostic[];
  positions: Record<string, ICanvasPoint>;
  pinnedOutputs: Record<string, Record<string, Item[]>>;
  nodeStatuses: Record<string, INodeRunSummary>;
  nodeIo: Record<string, INodeIoSnapshot>;
  nodeErrors: Record<string, string>;
  lastRun: IRunWorkflowResponse | undefined;
  isRunning: boolean;
  runningNodeName: string | undefined;
  activeTab: ActiveTab;
  rightDrawer: RightDrawerMode;
  pendingConnectFrom: { nodeName: string; outputPort: string } | undefined;
  selectedNodeName: string | undefined;
  ndvNodeName: string | undefined;
  logsOpen: boolean;
  theme: ThemeMode;
  toast: string | undefined;

  setActiveTab: (tab: ActiveTab) => void;
  setRightDrawer: (mode: RightDrawerMode) => void;
  setPendingConnectFrom: (
    pending: { nodeName: string; outputPort: string } | undefined,
  ) => void;
  setSelectedNodeName: (name: string | undefined) => void;
  setNdvNodeName: (name: string | undefined) => void;
  setLogsOpen: (open: boolean) => void;
  toggleTheme: () => void;
  showToast: (msg: string) => void;

  loadWorkflow: (
    def: IWorkflowDefinition,
    path?: string,
    diags?: IApiDiagnostic[],
  ) => void;
  newWorkflow: () => void;
  setWorkflowName: (name: string) => void;
  setWorkflowLog: (log: string | undefined) => void;
  addNode: (schema: IActionSchema, at?: ICanvasPoint) => void;
  updateNode: (
    nodeName: string,
    updater: (node: IWorkflowNodeDefinition) => IWorkflowNodeDefinition,
  ) => void;
  renameNode: (oldName: string, newName: string) => boolean;
  removeNode: (nodeName: string) => void;
  addConnection: (conn: IWorkflowConnectionDefinition) => void;
  removeConnection: (index: number) => void;
  setNodePosition: (nodeName: string, pos: ICanvasPoint) => void;
  resetLayoutToCenter: () => void;
  setPinnedOutput: (nodeName: string, port: string, items: Item[]) => void;
  clearPinnedOutput: (nodeName: string) => void;
  runCurrentWorkflow: () => Promise<void>;
  executeNode: (nodeName: string) => Promise<void>;
  cancelActiveRun: () => Promise<void>;
  refreshValidation: () => Promise<void>;
  refreshNodes: () => Promise<void>;
  setSourcePath: (path: string | undefined) => void;
}

const defaultWorkflow: IWorkflowDefinition = {
  notch: 1,
  name: "untitled-workflow",
  nodes: [],
  connections: [],
};

const EditorContext = createContext<IEditorContextValue | null>(null);

function detectInitialTheme(): ThemeMode {
  if (typeof window !== "undefined" && window.matchMedia) {
    return window.matchMedia("(prefers-color-scheme: dark)").matches
      ? "dark"
      : "light";
  }
  return "light";
}

export function EditorProvider({
  children,
}: {
  children: preact.ComponentChildren;
}) {
  const [workflow, setWorkflow] =
    useState<IWorkflowDefinition>(defaultWorkflow);
  const [sourcePath, setSourcePath] = useState<string | undefined>(undefined);
  const [schemas, setSchemas] = useState<Map<string, IActionSchema>>(new Map());
  const [brokenNodes, setBrokenNodes] = useState<
    Array<{ name: string; error: string }>
  >([]);
  const [resolvedPorts, setResolvedPorts] = useState<
    Record<string, { inputs: string[]; outputs: string[] }>
  >({});
  const [diagnostics, setDiagnostics] = useState<IApiDiagnostic[]>([]);
  const [positions, setPositions] = useState<Record<string, ICanvasPoint>>({});
  const [pinnedOutputs, setPinnedOutputs] = useState<
    Record<string, Record<string, Item[]>>
  >({});
  const [nodeStatuses, setNodeStatuses] = useState<
    Record<string, INodeRunSummary>
  >({});
  const [nodeIo, setNodeIo] = useState<Record<string, INodeIoSnapshot>>({});
  const [nodeErrors, setNodeErrors] = useState<Record<string, string>>({});
  const [lastRun, setLastRun] = useState<IRunWorkflowResponse | undefined>(
    undefined,
  );
  const [isRunning, setIsRunning] = useState(false);
  const [runningNodeName, setRunningNodeName] = useState<string | undefined>(
    undefined,
  );
  const activeRunIdRef = useRef<string | undefined>(undefined);

  const [activeTab, setActiveTab] = useState<ActiveTab>("editor");
  const [rightDrawer, setRightDrawer] = useState<RightDrawerMode>("none");
  const [pendingConnectFrom, setPendingConnectFrom] = useState<
    { nodeName: string; outputPort: string } | undefined
  >(undefined);
  const [selectedNodeName, setSelectedNodeName] = useState<string | undefined>(
    undefined,
  );
  const [ndvNodeName, setNdvNodeName] = useState<string | undefined>(undefined);
  const [logsOpen, setLogsOpen] = useState(false);
  const [theme, setTheme] = useState<ThemeMode>(detectInitialTheme);
  const [toast, setToast] = useState<string | undefined>(undefined);
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(
    undefined,
  );

  useEffect(() => {
    document.documentElement.setAttribute("data-theme", theme);
  }, [theme]);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    toastTimerRef.current = setTimeout(() => setToast(undefined), 3200);
  }, []);

  const refreshNodes = useCallback(async () => {
    try {
      const res = await fetchNodes();
      const map = new Map<string, IActionSchema>();
      for (const s of res.nodes) map.set(s.name, s);
      setSchemas(map);
      setBrokenNodes(res.broken);
    } catch (err) {
      showToast(err instanceof Error ? err.message : "Failed to load nodes");
    }
  }, [showToast]);

  const runValidation = useCallback(async (def: IWorkflowDefinition) => {
    if (def.nodes.length === 0) {
      setDiagnostics([]);
      setResolvedPorts({});
      return;
    }
    try {
      const res = await validateWorkflow({ workflow: def });
      setDiagnostics(res.diagnostics);
      if (res.resolvedPorts) setResolvedPorts(res.resolvedPorts);
    } catch {
      // Keep UI responsive if request fails transiently
    }
  }, []);

  const refreshValidation = useCallback(async () => {
    await runValidation(workflow);
  }, [runValidation, workflow]);

  useEffect(() => {
    void refreshNodes();
    void (async () => {
      try {
        const boot = await fetchBootstrap();
        if (boot.initialWorkflow) {
          setWorkflow(boot.initialWorkflow);
          setSourcePath(boot.initialFile);
          setPositions(computeCenteredLayout(boot.initialWorkflow));
          setDiagnostics(boot.initialDiagnostics ?? []);
          void runValidation(boot.initialWorkflow);
        }
      } catch {
        // Ignore bootstrap errors
      }
    })();
  }, [refreshNodes, runValidation]);

  const loadWorkflow = useCallback(
    (def: IWorkflowDefinition, path?: string, diags?: IApiDiagnostic[]) => {
      setWorkflow(def);
      setSourcePath(path);
      setPositions(computeCenteredLayout(def));
      setPinnedOutputs({});
      setNodeStatuses({});
      setNodeIo({});
      setLastRun(undefined);
      setSelectedNodeName(undefined);
      setNdvNodeName(undefined);
      if (diags) setDiagnostics(diags);
      else void runValidation(def);
    },
    [runValidation],
  );

  const newWorkflow = useCallback(() => {
    loadWorkflow({
      notch: 1,
      name: "untitled-workflow",
      nodes: [],
      connections: [],
    });
  }, [loadWorkflow]);

  const setWorkflowName = useCallback((name: string) => {
    setWorkflow((prev) => ({ ...prev, name }));
  }, []);

  const setWorkflowLog = useCallback((log: string | undefined) => {
    setWorkflow((prev) => {
      if (!log) {
        const { log: _ignored, ...rest } = prev;
        return rest;
      }
      return { ...prev, log };
    });
  }, []);

  const addNode = useCallback(
    (schema: IActionSchema, at?: ICanvasPoint) => {
      setWorkflow((prev) => {
        const name = uniqueNodeName(schema.name, prev.nodes);
        const params: Record<string, unknown> = {};
        for (const [k, p] of Object.entries(schema.params)) {
          if (p.default !== undefined) params[k] = p.default;
        }
        const newNode: IWorkflowNodeDefinition = {
          name,
          type: schema.name,
          ...(Object.keys(params).length > 0
            ? {
                params: params as NonNullable<
                  IWorkflowNodeDefinition["params"]
                >,
              }
            : {}),
        };
        const nextConnections = [...prev.connections];
        if (pendingConnectFrom) {
          nextConnections.push({
            from: pendingConnectFrom.nodeName,
            fromOutput: pendingConnectFrom.outputPort,
            to: name,
          });
        }
        const nextDef: IWorkflowDefinition = {
          ...prev,
          name:
            prev.nodes.length === 0
              ? deriveWorkflowName(prev.name, schema.name)
              : prev.name,
          nodes: [...prev.nodes, newNode],
          connections: nextConnections,
        };
        setPositions((posPrev) => {
          if (at) return { ...posPrev, [name]: at };
          if (pendingConnectFrom && posPrev[pendingConnectFrom.nodeName]) {
            const src = posPrev[pendingConnectFrom.nodeName]!;
            return {
              ...posPrev,
              [name]: { x: src.x + canvasHorizontalStep, y: src.y },
            };
          }
          return computeCenteredLayout(nextDef, posPrev);
        });
        setSelectedNodeName(name);
        setPendingConnectFrom(undefined);
        void runValidation(nextDef);
        return nextDef;
      });
    },
    [pendingConnectFrom, runValidation],
  );

  const updateNode = useCallback(
    (
      nodeName: string,
      updater: (node: IWorkflowNodeDefinition) => IWorkflowNodeDefinition,
    ) => {
      setWorkflow((prev) => {
        const nextNodes = prev.nodes.map((n) =>
          n.name === nodeName ? updater(n) : n,
        );
        const nextDef = { ...prev, nodes: nextNodes };
        void runValidation(nextDef);
        return nextDef;
      });
    },
    [runValidation],
  );

  const renameNode = useCallback(
    (oldName: string, rawNewName: string): boolean => {
      const res = renameNodeInWorkflow(workflow, oldName, rawNewName);
      if (!res.ok) {
        if (res.reason) showToast(res.reason);
        return false;
      }
      const { newName, workflow: nextDef } = res;
      setWorkflow(nextDef);
      void runValidation(nextDef);
      const migrateRecord = <T,>(prev: Record<string, T>) => {
        if (!(oldName in prev)) return prev;
        const { [oldName]: val, ...rest } = prev;
        return { ...rest, [newName]: val! };
      };
      setPositions(migrateRecord);
      setPinnedOutputs(migrateRecord);
      setNodeStatuses(migrateRecord);
      setNodeIo(migrateRecord);
      setNodeErrors(migrateRecord);
      setSelectedNodeName((s) => (s === oldName ? newName : s));
      setNdvNodeName((s) => (s === oldName ? newName : s));
      setPendingConnectFrom((p) =>
        p && p.nodeName === oldName ? { ...p, nodeName: newName } : p,
      );
      return true;
    },
    [runValidation, showToast, workflow],
  );

  const removeNode = useCallback(
    (nodeName: string) => {
      setWorkflow((prev) => {
        const nextDef: IWorkflowDefinition = {
          ...prev,
          nodes: prev.nodes.filter((n) => n.name !== nodeName),
          connections: prev.connections.filter(
            (c) => c.from !== nodeName && c.to !== nodeName,
          ),
        };
        void runValidation(nextDef);
        return nextDef;
      });
      setPositions((prev) => {
        const { [nodeName]: _drop, ...rest } = prev;
        return rest;
      });
      setPinnedOutputs((prev) => {
        const { [nodeName]: _drop, ...rest } = prev;
        return rest;
      });
      setSelectedNodeName((s) => (s === nodeName ? undefined : s));
      setNdvNodeName((s) => (s === nodeName ? undefined : s));
    },
    [runValidation],
  );

  const addConnection = useCallback(
    (conn: IWorkflowConnectionDefinition) => {
      const res = addConnectionSafe(workflow, conn);
      if (!res.ok) {
        showToast(res.reason);
        return;
      }
      setWorkflow(res.workflow);
      void runValidation(res.workflow);
    },
    [runValidation, showToast, workflow],
  );

  const removeConnection = useCallback(
    (index: number) => {
      setWorkflow((prev) => {
        const nextDef = {
          ...prev,
          connections: prev.connections.filter((_, i) => i !== index),
        };
        void runValidation(nextDef);
        return nextDef;
      });
    },
    [runValidation],
  );

  const setNodePosition = useCallback((nodeName: string, pos: ICanvasPoint) => {
    setPositions((prev) => ({ ...prev, [nodeName]: pos }));
  }, []);

  const resetLayoutToCenter = useCallback(() => {
    setPositions(computeCenteredLayout(workflow));
  }, [workflow]);

  const setPinnedOutput = useCallback(
    (nodeName: string, port: string, items: Item[]) => {
      setPinnedOutputs((prev) => ({
        ...prev,
        [nodeName]: { ...(prev[nodeName] ?? {}), [port]: items },
      }));
      showToast(`Pinned output on "${nodeName}" (in-memory only)`);
    },
    [showToast],
  );

  const clearPinnedOutput = useCallback(
    (nodeName: string) => {
      setPinnedOutputs((prev) => {
        const { [nodeName]: _drop, ...rest } = prev;
        return rest;
      });
      showToast(`Unpinned "${nodeName}"`);
    },
    [showToast],
  );

  const runCurrentWorkflow = useCallback(async () => {
    if (isRunning) return;
    setIsRunning(true);
    setRunningNodeName(undefined);
    try {
      const res = await runWorkflow({
        workflow,
        ...(sourcePath ? { sourcePath } : {}),
        ...(Object.keys(pinnedOutputs).length > 0 ? { pinnedOutputs } : {}),
      });
      activeRunIdRef.current = res.runId;
      setLastRun(res);
      const statusMap: Record<string, INodeRunSummary> = {};
      for (const n of res.nodes) statusMap[n.name] = n;
      setNodeStatuses(statusMap);
      if (res.nodeOutputs) setNodeIo(res.nodeOutputs);
      if (res.diagnostics) setDiagnostics(res.diagnostics);
      if (!res.ok) {
        setLogsOpen(true);
        if (res.error?.node) {
          setNodeErrors((prev) => ({
            ...prev,
            [res.error!.node!]: res.error!.message,
          }));
        }
        showToast(res.error?.message ?? "Workflow run failed");
      } else {
        setNodeErrors({});
        showToast(`Workflow succeeded (${res.nodes.length} node(s))`);
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : "Run failed");
    } finally {
      activeRunIdRef.current = undefined;
      setIsRunning(false);
    }
  }, [isRunning, pinnedOutputs, showToast, sourcePath, workflow]);

  const executeNode = useCallback(
    async (nodeName: string) => {
      if (isRunning) return;
      setIsRunning(true);
      setRunningNodeName(nodeName);
      try {
        const incoming = workflow.connections.filter((c) => c.to === nodeName);
        const inputPorts: Record<string, Item[]> = {};
        const upstreamOutputs: Record<string, Item[]> = {};
        for (const conn of incoming) {
          const pin = pinnedOutputs[conn.from];
          const fromOut = pin ?? nodeIo[conn.from]?.outputs;
          const outKey =
            typeof conn.fromOutput === "string" ? conn.fromOutput : "main";
          const inKey =
            typeof conn.toInput === "string" ? conn.toInput : "main";
          const items =
            fromOut?.[outKey] ??
            fromOut?.[Object.keys(fromOut)[0] ?? "main"] ??
            [];
          inputPorts[inKey] = [...(inputPorts[inKey] ?? []), ...items];
          if (fromOut) {
            upstreamOutputs[conn.from] = Object.values(fromOut).flat();
          }
        }
        const targetNode = workflow.nodes.find((n) => n.name === nodeName);
        const targetSchema = targetNode
          ? schemas.get(targetNode.type)
          : undefined;
        const isStarter =
          targetSchema?.kind === "trigger" || targetSchema?.kind === "webhook";
        const hasAnyInput = Object.values(inputPorts).some(
          (arr) => arr.length > 0,
        );
        if (!isStarter && !hasAnyInput) {
          const firstIn =
            resolvedPorts[nodeName]?.inputs[0] ??
            (Array.isArray(targetSchema?.inputs)
              ? targetSchema.inputs[0]
              : undefined) ??
            "main";
          inputPorts[firstIn] = [{ json: {} }];
        }
        const res = await runSingleNode({
          workflow,
          nodeName,
          ...(sourcePath ? { sourcePath } : {}),
          inputPorts,
          upstreamOutputs,
        });
        setNodeStatuses((prev) => ({
          ...prev,
          [nodeName]: {
            name: nodeName,
            status: res.status === "failed" ? "failed" : res.status,
            ms: res.ms,
            itemsIn: res.itemsIn,
            itemsOut: res.itemsOut,
          },
        }));
        setNodeIo((prev) => ({
          ...prev,
          [nodeName]: { inputs: res.inputs, outputs: res.outputs },
        }));
        if (res.diagnostics) setDiagnostics(res.diagnostics);
        if (!res.ok) {
          const msg =
            res.error?.message ??
            res.diagnostics?.[0]?.message ??
            `Node "${nodeName}" failed`;
          setNodeErrors((prev) => ({ ...prev, [nodeName]: msg }));
          showToast(msg);
        } else {
          setNodeErrors((prev) => {
            const { [nodeName]: _drop, ...rest } = prev;
            return rest;
          });
          showToast(
            `Executed "${nodeName}" (${res.itemsOut} item(s), ${res.ms}ms)`,
          );
        }
      } catch (err) {
        showToast(err instanceof Error ? err.message : "Node execution failed");
      } finally {
        setRunningNodeName(undefined);
        setIsRunning(false);
      }
    },
    [
      isRunning,
      nodeIo,
      pinnedOutputs,
      resolvedPorts,
      schemas,
      showToast,
      sourcePath,
      workflow,
    ],
  );

  const cancelActiveRun = useCallback(async () => {
    const id = activeRunIdRef.current;
    if (!id) return;
    await stopRun(id).catch(() => undefined);
  }, []);

  const toggleTheme = useCallback(() => {
    setTheme((prev) => (prev === "dark" ? "light" : "dark"));
  }, []);

  const value = useMemo<IEditorContextValue>(
    () => ({
      workflow,
      sourcePath,
      schemas,
      brokenNodes,
      resolvedPorts,
      diagnostics,
      positions,
      pinnedOutputs,
      nodeStatuses,
      nodeIo,
      nodeErrors,
      lastRun,
      isRunning,
      runningNodeName,
      activeTab,
      rightDrawer,
      pendingConnectFrom,
      selectedNodeName,
      ndvNodeName,
      logsOpen,
      theme,
      toast,
      setActiveTab,
      setRightDrawer,
      setPendingConnectFrom,
      setSelectedNodeName,
      setNdvNodeName,
      setLogsOpen,
      toggleTheme,
      showToast,
      loadWorkflow,
      newWorkflow,
      setWorkflowName,
      setWorkflowLog,
      addNode,
      updateNode,
      renameNode,
      removeNode,
      addConnection,
      removeConnection,
      setNodePosition,
      resetLayoutToCenter,
      setPinnedOutput,
      clearPinnedOutput,
      runCurrentWorkflow,
      executeNode,
      cancelActiveRun,
      refreshValidation,
      refreshNodes,
      setSourcePath,
    }),
    [
      activeTab,
      addConnection,
      addNode,
      brokenNodes,
      cancelActiveRun,
      clearPinnedOutput,
      diagnostics,
      executeNode,
      isRunning,
      lastRun,
      loadWorkflow,
      logsOpen,
      ndvNodeName,
      newWorkflow,
      nodeIo,
      nodeErrors,
      nodeStatuses,
      pendingConnectFrom,
      pinnedOutputs,
      positions,
      refreshNodes,
      refreshValidation,
      removeConnection,
      removeNode,
      renameNode,
      resetLayoutToCenter,
      resolvedPorts,
      rightDrawer,
      runCurrentWorkflow,
      runningNodeName,
      schemas,
      selectedNodeName,
      setNodePosition,
      setPinnedOutput,
      setWorkflowLog,
      setWorkflowName,
      showToast,
      sourcePath,
      theme,
      toast,
      toggleTheme,
      updateNode,
      workflow,
    ],
  );

  return (
    <EditorContext.Provider value={value}>{children}</EditorContext.Provider>
  );
}

/** Hook returning the current editor state context. */
export function useEditor(): IEditorContextValue {
  const ctx = useContext(EditorContext);
  if (!ctx) throw new Error("useEditor must be used inside EditorProvider");
  return ctx;
}
