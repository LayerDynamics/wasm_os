import { describe, it, expect, afterEach, vi } from "vitest";
import { detectFeatures, isCrossOriginIsolated, probeFeatures } from "../src/features.js";

describe("detectFeatures", () => {
  it("reports a tier and never throws", () => {
    const f = detectFeatures();
    expect(["A", "B"]).toContain(f.tier);
    expect(typeof f.opfs).toBe("boolean");
    expect(typeof f.jspi).toBe("boolean");
  });

  it("falls back to tier B when not cross-origin isolated", () => {
    const f = detectFeatures();
    if (!f.crossOriginIsolated) expect(f.tier).toBe("B");
  });
});

describe("isCrossOriginIsolated", () => {
  const realCOI = Object.getOwnPropertyDescriptor(globalThis, "crossOriginIsolated");
  const realSAB = globalThis.SharedArrayBuffer;
  afterEach(() => {
    if (realCOI) Object.defineProperty(globalThis, "crossOriginIsolated", realCOI);
    (globalThis as { SharedArrayBuffer?: unknown }).SharedArrayBuffer = realSAB;
  });

  it("is true only when SharedArrayBuffer exists AND the context is isolated", () => {
    Object.defineProperty(globalThis, "crossOriginIsolated", { value: true, configurable: true });
    expect(isCrossOriginIsolated()).toBe(true);
  });

  it("is false when the context is not cross-origin isolated", () => {
    Object.defineProperty(globalThis, "crossOriginIsolated", { value: false, configurable: true });
    expect(isCrossOriginIsolated()).toBe(false);
  });

  it("is false when SharedArrayBuffer is undefined (e.g. an in-app webview)", () => {
    Object.defineProperty(globalThis, "crossOriginIsolated", { value: true, configurable: true });
    delete (globalThis as { SharedArrayBuffer?: unknown }).SharedArrayBuffer;
    expect(isCrossOriginIsolated()).toBe(false);
  });
});


describe("probeFeatures", () => {
  afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });
  it("keeps OPFS when its root is actually accessible", async () => {
    const getDirectory = vi.fn().mockResolvedValue({});
    vi.stubGlobal("navigator", { storage: { getDirectory } });
    expect((await probeFeatures()).opfs).toBe(true);
    expect(getDirectory).toHaveBeenCalledOnce();
  });
  it.each(["UnknownError", "SecurityError", "NotAllowedError", "NotSupportedError"])(
    "selects the existing IndexedDB path when OPFS root rejects with %s", async name => {
      vi.stubGlobal("navigator", { storage: { getDirectory: vi.fn().mockRejectedValue(new DOMException("OPFS unavailable", name)) } });
      vi.spyOn(console, "warn").mockImplementation(() => {});
      expect((await probeFeatures()).opfs).toBe(false);
    },
  );
  it.each([new Error("programming error"), new DOMException("quota", "QuotaExceededError")])(
    "does not hide unrelated failures", async error => {
      vi.stubGlobal("navigator", { storage: { getDirectory: vi.fn().mockRejectedValue(error) } });
      await expect(probeFeatures()).rejects.toBe(error);
    },
  );
  it("does not call an absent OPFS API", async () => {
    vi.stubGlobal("navigator", { storage: {} });
    expect((await probeFeatures()).opfs).toBe(false);
  });
});
