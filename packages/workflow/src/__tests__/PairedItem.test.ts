import { describe, expect, it } from "bun:test";
import { assignPairedItems, resolvePairedItem } from "../lineage/index.ts";

describe("PairedItem", () => {
  it("auto-assigns 1:1 and N:1 pairedItem metadata", () => {
    const oneToOne = assignPairedItems(
      [[{ json: { a: 1 } }, { json: { a: 2 } }]],
      [2],
    );
    expect(oneToOne[0]?.[0]?.pairedItem).toEqual({ item: 0 });
    expect(oneToOne[0]?.[1]?.pairedItem).toEqual({ item: 1 });

    const aggregated = assignPairedItems([[{ json: { total: 2 } }]], [2]);
    expect(aggregated[0]?.[0]?.pairedItem).toEqual({ item: 0 });
  });

  it("resolves multi-hop ancestor items across nodes", () => {
    const resolved = resolvePairedItem("Step2", 1, "Start", {
      getNodeData(nodeName) {
        if (nodeName === "Start") {
          return {
            items: [{ json: { id: "u1" } }, { json: { id: "u2" } }],
            source: [null],
          };
        }
        if (nodeName === "Step1") {
          return {
            items: [
              { json: { ok: true }, pairedItem: { item: 0 } },
              { json: { ok: true }, pairedItem: { item: 1 } },
            ],
            source: [{ previousNode: "Start", previousNodeOutput: 0 }],
          };
        }
        if (nodeName === "Step2") {
          return {
            items: [
              { json: { final: 1 }, pairedItem: { item: 0 } },
              { json: { final: 2 }, pairedItem: { item: 1 } },
            ],
            source: [{ previousNode: "Step1", previousNodeOutput: 0 }],
          };
        }
        return undefined;
      },
    });

    expect(resolved?.json).toEqual({ id: "u2" });
  });
});
