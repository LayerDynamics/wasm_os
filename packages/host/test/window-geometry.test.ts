import { describe, expect, it } from "vitest";
import { fitWindow } from "../src/compositor/geometry.js";

describe("fitWindow", () => {
  it("fits a desktop saved window into a 360px phone workspace", () => {
    const g = fitWindow({ x: 900, y: 600, w: 724, h: 460 }, { w: 360, h: 700 });
    expect(g).toEqual({ x: 0, y: 240, w: 360, h: 460 });
  });
  it("fits short landscape and keyboard workspaces without losing controls", () => {
    for (const ws of [{ w: 844, h: 220 }, { w: 390, h: 140 }]) {
      const g = fitWindow({ x: -400, y: 100, w: 600, h: 504 }, ws);
      expect(g.x).toBeGreaterThanOrEqual(0);
      expect(g.y).toBeGreaterThanOrEqual(0);
      expect(g.x + g.w).toBeLessThanOrEqual(ws.w);
      expect(g.y + g.h).toBeLessThanOrEqual(ws.h);
    }
  });
  it("preserves valid desktop geometry", () => {
    const g = { x: 32, y: 64, w: 724, h: 460 };
    expect(fitWindow(g, { w: 1440, h: 900 })).toEqual(g);
  });
  it("bounds even a workspace smaller than the normal minimum", () => {
    expect(fitWindow({ x: 9, y: 9, w: 10, h: 10 }, { w: 120, h: 80 }))
      .toEqual({ x: 0, y: 0, w: 120, h: 80 });
  });
});
