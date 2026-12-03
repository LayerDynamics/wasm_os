import { afterEach, describe, expect, it, vi } from "vitest";
import { OSFontRegistry } from "../src/compositor/os-fonts.js";
afterEach(() => vi.unstubAllGlobals());
function fontEnvironment(failFirst = false) {
  let requests = 0;
  const add = vi.fn();
  const context = { font: "", fontKerning: "", measureText: vi.fn(function(this: {font: string}, text: string) {
    const px = Number(this.font.match(/ ([0-9.]+)px/)?.[1]);
    return { width: text.length * px * .6, fontBoundingBoxAscent: px * .8, fontBoundingBoxDescent: px * .2 };
  }) };
  vi.stubGlobal("FontFace", class {
    load() { requests++; return failFirst && requests === 1 ? Promise.reject(new Error("network")) : Promise.resolve(this); }
  });
  vi.stubGlobal("document", { fonts: { add }, createElement: () => ({getContext: () => context}) });
  return { add, context, requests: () => requests };
}
describe("OS-owned font registry", () => {
  it("loads once for simultaneous consumers and caches canonical role metrics", async () => {
    const env = fontEnvironment(); const fonts = new OSFontRegistry();
    const a = fonts.ready(), b = fonts.ready(); expect(a).toBe(b); await Promise.all([a,b]);
    expect(env.requests()).toBe(1); expect(env.add).toHaveBeenCalledTimes(1); expect(fonts.loadCount).toBe(1);
    const body = fonts.metrics(16); const calls = env.context.measureText.mock.calls.length;
    expect(fonts.metrics(16)).toBe(body); expect(env.context.measureText.mock.calls.length).toBe(calls);
    expect(body.fontPx).toBe(16); expect(fonts.metrics(16,1).fontPx).toBe(20);
    expect(fonts.cssFont(16)).toContain(fonts.family);
  });
  it("allows an explicit retry after a font request fails", async () => {
    const env = fontEnvironment(true); const fonts = new OSFontRegistry();
    await expect(fonts.ready()).rejects.toThrow("network"); await fonts.ready();
    expect(env.requests()).toBe(2); expect(fonts.loadCount).toBe(1);
  });
  it("rejects uninitialized layout or noncanonical font input", () => {
    const fonts = new OSFontRegistry();
    expect(() => fonts.metrics(14)).toThrow(/ready/);
    expect(() => fonts.metrics(Number.NaN)).toThrow(/Invalid/);
    expect(() => fonts.metrics(1000)).toThrow(/Invalid/);
  });
});
