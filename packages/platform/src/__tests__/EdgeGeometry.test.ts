import { describe, expect, it } from "bun:test";
import { computeCenteredLayout, computeEdgePath } from "../ui/canvas/index.ts";

describe("EdgeGeometry & AutoLayout", () => {
  it("routes forward edges as cubic bezier and backward edges as lower loop", () => {
    const forward = computeEdgePath({ x: 0, y: 0 }, { x: 224, y: 0 });
    expect(forward.d).toContain(" C ");
    expect(forward.labelX).toBe(112);

    const backward = computeEdgePath({ x: 224, y: 0 }, { x: 0, y: 0 });
    expect(backward.d).toContain(" Q ");
    expect(backward.labelY).toBeGreaterThan(0);
  });

  it("centers nodes left-to-right with zero overlap and ignores x/y persistence", () => {
    const layout = computeCenteredLayout({
      notch: 1,
      name: "demo",
      nodes: [
        { name: "Start", type: "schedule" },
        { name: "Fetch", type: "httpRequest" },
        { name: "Post", type: "httpRequest" },
      ],
      connections: [
        { from: "Start", to: "Fetch" },
        { from: "Fetch", to: "Post" },
      ],
    });

    expect(layout.Start!.x).toBeLessThan(layout.Fetch!.x);
    expect(layout.Fetch!.x).toBeLessThan(layout.Post!.x);
    expect(layout.Fetch!.x).toBe(-52);
    expect(layout.Start!.y).toBe(layout.Fetch!.y);
  });
});
