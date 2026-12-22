/**
 * Pure, predictable graph operations for `@notch/platform` editor state:
 * readable unique node naming, safe connection/cycle checks, and node
 * renaming with connection + `$node[...]` expression reference updates.
 *
 * @module @notch/platform/ui/state
 */

import type {
  IWorkflowConnectionDefinition,
  IWorkflowDefinition,
  IWorkflowNodeDefinition,
  JsonValue,
} from "@notch/workflow";

/** Formats a node type (`httpRequest`, `rss-feed`, `my_node`) into a readable label. */
export function formatNodeBaseName(nodeType: string): string {
  const spaced = nodeType
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/[-_]+/g, " ")
    .trim();
  if (!spaced) return "Node";
  return spaced
    .split(/\s+/)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(" ");
}

/** Generates a predictable unique node name avoiding collisions (case-insensitive). */
export function uniqueNodeName(
  base: string,
  existing: IWorkflowNodeDefinition[],
): string {
  const initial = formatNodeBaseName(base);
  const taken = new Set(existing.map((n) => n.name.toLowerCase()));
  if (!taken.has(initial.toLowerCase())) return initial;
  let i = 2;
  while (taken.has(`${initial} ${i}`.toLowerCase())) i++;
  return `${initial} ${i}`;
}

/** Derives a predictable kebab-case workflow name from the first node when untitled. */
export function deriveWorkflowName(
  currentName: string,
  firstNodeType: string,
): string {
  if (currentName !== "untitled-workflow") return currentName;
  const slug = firstNodeType
    .replace(/([a-z0-9])([A-Z])/g, "$1-$2")
    .replace(/[^A-Za-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .toLowerCase();
  return slug ? `${slug}-workflow` : currentName;
}

/** Returns true if adding `from -> to` would introduce a directed cycle. */
export function wouldCreateCycle(
  connections: IWorkflowConnectionDefinition[],
  from: string,
  to: string,
): boolean {
  if (from === to) return true;
  const adj = new Map<string, string[]>();
  for (const c of connections) {
    const list = adj.get(c.from) ?? [];
    list.push(c.to);
    adj.set(c.from, list);
  }
  const visited = new Set<string>();
  const stack = [to];
  while (stack.length > 0) {
    const cur = stack.pop()!;
    if (cur === from) return true;
    if (visited.has(cur)) continue;
    visited.add(cur);
    for (const next of adj.get(cur) ?? []) {
      if (!visited.has(next)) stack.push(next);
    }
  }
  return false;
}

/** Adds a connection if it is not a self-loop, duplicate, or cycle. */
export function addConnectionSafe(
  def: IWorkflowDefinition,
  conn: IWorkflowConnectionDefinition,
): { ok: true; workflow: IWorkflowDefinition } | { ok: false; reason: string } {
  if (conn.from === conn.to) {
    return { ok: false, reason: "Cannot connect a node to itself" };
  }
  const fromOut = conn.fromOutput ?? "main";
  const toIn = conn.toInput ?? "main";
  const exists = def.connections.some(
    (c) =>
      c.from === conn.from &&
      c.to === conn.to &&
      (c.fromOutput ?? "main") === fromOut &&
      (c.toInput ?? "main") === toIn,
  );
  if (exists) {
    return { ok: false, reason: "Connection already exists" };
  }
  if (wouldCreateCycle(def.connections, conn.from, conn.to)) {
    return { ok: false, reason: "Cannot create a cycle between nodes" };
  }
  const normalized: IWorkflowConnectionDefinition = {
    from: conn.from,
    to: conn.to,
    ...(fromOut !== "main" ? { fromOutput: fromOut } : {}),
    ...(toIn !== "main" ? { toInput: toIn } : {}),
  };
  return {
    ok: true,
    workflow: { ...def, connections: [...def.connections, normalized] },
  };
}

function rewriteNodeExprRefs(
  value: JsonValue,
  oldName: string,
  newName: string,
): JsonValue {
  if (typeof value === "string") {
    if (!value.includes("$node")) return value;
    const escaped = oldName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const re = new RegExp(`\\$node\\[(["'])${escaped}\\1\\]`, "g");
    return value.replace(re, `$node[${JSON.stringify(newName)}]`);
  }
  if (Array.isArray(value)) {
    return value.map((item) => rewriteNodeExprRefs(item, oldName, newName));
  }
  if (value !== null && typeof value === "object") {
    const out: Record<string, JsonValue> = {};
    for (const [k, v] of Object.entries(value)) {
      out[k] = rewriteNodeExprRefs(v, oldName, newName);
    }
    return out;
  }
  return value;
}

/**
 * Renames `oldName` to `newName` across `nodes`, `connections`, and any
 * `$node["oldName"]` expression references in node `params`.
 */
export function renameNodeInWorkflow(
  def: IWorkflowDefinition,
  oldName: string,
  rawNewName: string,
):
  | { ok: true; newName: string; workflow: IWorkflowDefinition }
  | { ok: false; reason?: string } {
  const newName = rawNewName.trim();
  if (!newName || newName === oldName) return { ok: false };
  if (
    def.nodes.some(
      (n) =>
        n.name.toLowerCase() === newName.toLowerCase() && n.name !== oldName,
    )
  ) {
    return { ok: false, reason: `Node "${newName}" already exists` };
  }
  const workflow: IWorkflowDefinition = {
    ...def,
    nodes: def.nodes.map((n) => {
      const nextName = n.name === oldName ? newName : n.name;
      const nextParams = n.params
        ? (rewriteNodeExprRefs(n.params, oldName, newName) as NonNullable<
            IWorkflowNodeDefinition["params"]
          >)
        : undefined;
      return {
        ...n,
        name: nextName,
        ...(nextParams ? { params: nextParams } : {}),
      };
    }),
    connections: def.connections.map((c) => ({
      ...c,
      from: c.from === oldName ? newName : c.from,
      to: c.to === oldName ? newName : c.to,
    })),
  };
  return { ok: true, newName, workflow };
}
