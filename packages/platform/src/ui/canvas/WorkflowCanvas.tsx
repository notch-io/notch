/**
 * Custom modular Preact canvas: 16px dot grid, pan/zoom, in-memory drag-and-drop,
 * handle-to-handle wiring, hover edge delete, Fit-to-view, and Run/Stop bar.
 *
 * @module @notch/platform/ui/canvas
 */

import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import {
  CloseIcon,
  FitViewIcon,
  MinusIcon,
  PlayIcon,
  PlusIcon,
  StopIcon,
  TidyIcon,
} from "../layout/index.ts";
import { useEditor } from "../state/index.ts";
import { canvasNodeSize, type ICanvasPoint } from "./AutoLayout.ts";
import { CanvasEdgeLayer, type ICanvasEdgeItem } from "./CanvasEdge.tsx";
import { portOffsetY } from "./CanvasHandles.tsx";
import { CanvasNode } from "./CanvasNode.tsx";
import { computeEdgePath } from "./EdgeGeometry.ts";

export function WorkflowCanvas() {
  const {
    workflow,
    schemas,
    resolvedPorts,
    positions,
    pinnedOutputs,
    nodeStatuses,
    isRunning,
    runningNodeName,
    selectedNodeName,
    setSelectedNodeName,
    setNdvNodeName,
    setNodePosition,
    resetLayoutToCenter,
    addConnection,
    removeConnection,
    removeNode,
    updateNode,
    executeNode,
    runCurrentWorkflow,
    cancelActiveRun,
    setRightDrawer,
    setPendingConnectFrom,
  } = useEditor();

  const containerRef = useRef<HTMLDivElement>(null);
  const [pan, setPan] = useState<ICanvasPoint>({ x: 0, y: 0 });
  const [zoom, setZoom] = useState(1);
  const [initialized, setInitialized] = useState(false);
  const [hoveredEdge, setHoveredEdge] = useState<number | undefined>(undefined);
  const [draftEdge, setDraftEdge] = useState<
    | {
        fromNode: string;
        fromPort: string;
        source: ICanvasPoint;
        target: ICanvasPoint;
      }
    | undefined
  >(undefined);

  const dragRef = useRef<
    | {
        kind: "pan";
        startX: number;
        startY: number;
        origX: number;
        origY: number;
      }
    | {
        kind: "node";
        nodeName: string;
        startX: number;
        startY: number;
        origX: number;
        origY: number;
      }
    | undefined
  >(undefined);

  const fitCenter = () => {
    const el = containerRef.current;
    if (!el) return;
    setPan({ x: el.clientWidth / 2, y: el.clientHeight / 2 });
    setZoom(1);
  };

  useEffect(() => {
    if (!initialized && containerRef.current) {
      fitCenter();
      setInitialized(true);
    }
  }, [initialized]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
      if (e.key === "Escape") {
        setSelectedNodeName(undefined);
        setRightDrawer("none");
      } else if (
        (e.key === "Delete" || e.key === "Backspace") &&
        selectedNodeName
      ) {
        e.preventDefault();
        removeNode(selectedNodeName);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [removeNode, selectedNodeName, setRightDrawer, setSelectedNodeName]);

  const toWorld = (clientX: number, clientY: number): ICanvasPoint => {
    const rect = containerRef.current?.getBoundingClientRect();
    const lx = clientX - (rect?.left ?? 0);
    const ly = clientY - (rect?.top ?? 0);
    return { x: (lx - pan.x) / zoom, y: (ly - pan.y) / zoom };
  };

  const getPorts = (nodeName: string) => {
    const node = workflow.nodes.find((n) => n.name === nodeName);
    const schema = node ? schemas.get(node.type) : undefined;
    const resolved = resolvedPorts[nodeName];
    const inputs =
      resolved?.inputs ??
      (Array.isArray(schema?.inputs)
        ? [...schema.inputs]
        : schema?.kind === "trigger" || schema?.kind === "webhook"
          ? []
          : ["main"]);
    const outputs =
      resolved?.outputs ??
      (Array.isArray(schema?.outputs) ? [...schema.outputs] : ["main"]);
    return { inputs, outputs };
  };

  const connectedByNode = useMemo(() => {
    const map = new Map<string, Set<string>>();
    for (const c of workflow.connections) {
      const set = map.get(c.from) ?? new Set<string>();
      const outPort = typeof c.fromOutput === "string" ? c.fromOutput : "main";
      set.add(outPort);
      map.set(c.from, set);
    }
    return map;
  }, [workflow.connections]);

  const edgeItems: ICanvasEdgeItem[] = useMemo(() => {
    const items: ICanvasEdgeItem[] = [];
    workflow.connections.forEach((conn, index) => {
      const fromPos = positions[conn.from];
      const toPos = positions[conn.to];
      if (!fromPos || !toPos) return;
      const fromPorts = getPorts(conn.from).outputs;
      const toPorts = getPorts(conn.to).inputs;
      const outIdx =
        typeof conn.fromOutput === "number"
          ? conn.fromOutput
          : Math.max(
              0,
              fromPorts.indexOf(conn.fromOutput ?? fromPorts[0] ?? "main"),
            );
      const inIdx =
        typeof conn.toInput === "number"
          ? conn.toInput
          : Math.max(0, toPorts.indexOf(conn.toInput ?? toPorts[0] ?? "main"));
      const fromPinned = Boolean(pinnedOutputs[conn.from]);
      const fromOk = nodeStatuses[conn.from]?.status === "success";
      items.push({
        index,
        source: {
          x: fromPos.x + canvasNodeSize,
          y: fromPos.y + portOffsetY(outIdx, fromPorts.length),
        },
        target: {
          x: toPos.x,
          y: toPos.y + portOffsetY(inIdx, toPorts.length),
        },
        ...(fromPinned
          ? { status: "pinned" as const }
          : fromOk
            ? { status: "success" as const }
            : {}),
      });
    });
    return items;
  }, [
    workflow.connections,
    positions,
    pinnedOutputs,
    nodeStatuses,
    resolvedPorts,
    schemas,
  ]);

  const handlePointerMove = (e: PointerEvent) => {
    const drag = dragRef.current;
    if (drag?.kind === "pan") {
      setPan({
        x: drag.origX + (e.clientX - drag.startX),
        y: drag.origY + (e.clientY - drag.startY),
      });
      return;
    }
    if (drag?.kind === "node") {
      setNodePosition(drag.nodeName, {
        x: Math.round(drag.origX + (e.clientX - drag.startX) / zoom),
        y: Math.round(drag.origY + (e.clientY - drag.startY) / zoom),
      });
      return;
    }
    if (draftEdge) {
      setDraftEdge({ ...draftEdge, target: toWorld(e.clientX, e.clientY) });
    }
  };

  const handlePointerUp = () => {
    dragRef.current = undefined;
    setDraftEdge(undefined);
  };

  const handleWheel = (e: WheelEvent) => {
    e.preventDefault();
    const factor = e.deltaY < 0 ? 1.1 : 0.9;
    setZoom((prev) =>
      Math.min(2.2, Math.max(0.3, Number((prev * factor).toFixed(2)))),
    );
  };

  const gridSize = 16 * zoom;

  return (
    <div
      ref={containerRef}
      class="canvas-wrap"
      style={{
        backgroundImage:
          "radial-gradient(var(--canvas-dot) 1px, transparent 1px)",
        backgroundSize: `${gridSize}px ${gridSize}px`,
        backgroundPosition: `${pan.x}px ${pan.y}px`,
      }}
      onPointerDown={(e) => {
        if (e.target !== e.currentTarget) return;
        setSelectedNodeName(undefined);
        dragRef.current = {
          kind: "pan",
          startX: e.clientX,
          startY: e.clientY,
          origX: pan.x,
          origY: pan.y,
        };
      }}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onWheel={handleWheel}
    >
      <div
        class="canvas-viewport"
        style={{
          transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`,
        }}
      >
        <CanvasEdgeLayer
          edges={edgeItems}
          draftEdge={draftEdge}
          hoveredIndex={hoveredEdge}
          onHoverEdge={setHoveredEdge}
        />

        {edgeItems.map((edge) => {
          const { labelX, labelY } = computeEdgePath(edge.source, edge.target);
          return (
            <button
              key={`del-${edge.index}`}
              type="button"
              class={`canvas-edge-delete${hoveredEdge === edge.index ? " visible" : ""}`}
              style={{ left: `${labelX}px`, top: `${labelY}px` }}
              title="Delete connection"
              onPointerEnter={() => setHoveredEdge(edge.index)}
              onPointerLeave={() => setHoveredEdge(undefined)}
              onClick={(e) => {
                e.stopPropagation();
                removeConnection(edge.index);
                setHoveredEdge(undefined);
              }}
            >
              <CloseIcon size={11} />
            </button>
          );
        })}

        {workflow.nodes.map((node) => {
          const pos = positions[node.name] ?? {
            x: -canvasNodeSize / 2,
            y: -canvasNodeSize / 2,
          };
          const { inputs, outputs } = getPorts(node.name);
          const connectedOutputs =
            connectedByNode.get(node.name) ?? new Set<string>();
          return (
            <CanvasNode
              key={node.name}
              node={node}
              schema={schemas.get(node.type)}
              position={pos}
              inputs={inputs}
              outputs={outputs}
              connectedOutputs={connectedOutputs}
              selected={selectedNodeName === node.name}
              running={
                isRunning && (!runningNodeName || runningNodeName === node.name)
              }
              pinned={Boolean(pinnedOutputs[node.name])}
              status={nodeStatuses[node.name]}
              onPointerDown={(e) => {
                e.stopPropagation();
                setSelectedNodeName(node.name);
                dragRef.current = {
                  kind: "node",
                  nodeName: node.name,
                  startX: e.clientX,
                  startY: e.clientY,
                  origX: pos.x,
                  origY: pos.y,
                };
              }}
              onDoubleClick={() => setNdvNodeName(node.name)}
              onExecute={() => void executeNode(node.name)}
              onTogglePin={() => setNdvNodeName(node.name)}
              onToggleDisabled={() =>
                updateNode(node.name, (n) => ({ ...n, disabled: !n.disabled }))
              }
              onDelete={() => removeNode(node.name)}
              onStartConnect={(outputPort, e) => {
                const idx = Math.max(0, outputs.indexOf(outputPort));
                const source = {
                  x: pos.x + canvasNodeSize,
                  y: pos.y + portOffsetY(idx, outputs.length),
                };
                setDraftEdge({
                  fromNode: node.name,
                  fromPort: outputPort,
                  source,
                  target: toWorld(e.clientX, e.clientY),
                });
              }}
              onCompleteConnect={(inputPort) => {
                if (!draftEdge) return;
                addConnection({
                  from: draftEdge.fromNode,
                  fromOutput: draftEdge.fromPort,
                  to: node.name,
                  toInput: inputPort,
                });
                setDraftEdge(undefined);
              }}
              onPlusClick={(outputPort) => {
                setPendingConnectFrom({ nodeName: node.name, outputPort });
                setRightDrawer("nodes");
              }}
            />
          );
        })}
      </div>

      {workflow.nodes.length === 0 && (
        <div class="canvas-empty-overlay">
          <button
            type="button"
            class="canvas-empty-box"
            title="Add first step"
            onClick={() => setRightDrawer("nodes")}
          >
            <PlusIcon size={28} />
          </button>
          <div style={{ color: "var(--text-muted)", fontSize: "13px" }}>
            Add first step...
          </div>
        </div>
      )}

      <div class="canvas-add-fab">
        <button
          type="button"
          class="btn"
          onClick={() => setRightDrawer("nodes")}
        >
          <PlusIcon size={14} />
          Nodes
        </button>
      </div>

      <div class="canvas-controls">
        <button
          type="button"
          class="btn btn-sm btn-icon"
          title="Zoom out"
          onClick={() =>
            setZoom((z) => Math.max(0.3, Number((z - 0.1).toFixed(2))))
          }
        >
          <MinusIcon size={13} />
        </button>
        <button
          type="button"
          class="btn btn-sm"
          title="Fit to view"
          onClick={fitCenter}
        >
          <FitViewIcon size={13} />
          {Math.round(zoom * 100)}%
        </button>
        <button
          type="button"
          class="btn btn-sm btn-icon"
          title="Zoom in"
          onClick={() =>
            setZoom((z) => Math.min(2.2, Number((z + 0.1).toFixed(2))))
          }
        >
          <PlusIcon size={13} />
        </button>
        <button
          type="button"
          class="btn btn-sm btn-icon"
          title="Tidy workflow layout"
          onClick={() => {
            fitCenter();
            resetLayoutToCenter();
          }}
        >
          <TidyIcon size={13} />
        </button>
      </div>

      <div class="canvas-run-bar">
        {!isRunning ? (
          <button
            type="button"
            class="btn btn-primary"
            disabled={workflow.nodes.length === 0}
            onClick={() => void runCurrentWorkflow()}
          >
            <PlayIcon size={13} />
            Execute Workflow
          </button>
        ) : (
          <button
            type="button"
            class="btn btn-danger"
            onClick={() => void cancelActiveRun()}
          >
            <StopIcon size={12} />
            Stop
          </button>
        )}
      </div>
    </div>
  );
}
