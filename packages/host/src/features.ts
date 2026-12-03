/** Mirrors the WIT `feature-report` record (wit/control.wit). */
export interface FeatureReport {
  sharedArrayBuffer: boolean;
  crossOriginIsolated: boolean;
  opfs: boolean;
  jspi: boolean;
  tier: string;
}

/** Whether this context can run WASM_OS's synchronous syscall ring: it needs
 *  `SharedArrayBuffer`, which a browser exposes only in a cross-origin-isolated
 *  context. In-app webviews and older mobile OSes lack it even with correct
 *  COOP/COEP headers — callers use this to fail fast with actionable guidance. */
export function isCrossOriginIsolated(): boolean {
  return typeof SharedArrayBuffer !== "undefined" && globalThis.crossOriginIsolated === true;
}

export function detectFeatures(): FeatureReport {
  const hasSAB = typeof SharedArrayBuffer !== "undefined";
  const coi = typeof globalThis.crossOriginIsolated === "boolean" ? globalThis.crossOriginIsolated : false;
  const opfs = typeof navigator !== "undefined" && !!navigator.storage?.getDirectory;
  // JSPI: WebAssembly.promising indicates JS Promise Integration support.
  const jspi = typeof (WebAssembly as unknown as { promising?: unknown }).promising === "function";
  const tier = hasSAB && coi ? "A" : "B";
  return {
    sharedArrayBuffer: hasSAB,
    crossOriginIsolated: coi,
    opfs,
    jspi,
    tier,
  };
}

/** API presence is not access: WebKit/private contexts can expose OPFS while
 * rejecting its root. Probe only that capability boundary, before selecting a
 * backend. Namespace reads, corrupt data, and write failures remain real errors.
 * Existing OPFS contents are never migrated, cleared, or overwritten here. */
export async function probeFeatures(): Promise<FeatureReport> {
  const features = detectFeatures();
  if (!features.opfs) return features;
  try {
    await navigator.storage.getDirectory();
    return features;
  } catch (error) {
    if (!(error instanceof DOMException) || ![
      "UnknownError", "SecurityError", "NotAllowedError", "NotSupportedError",
    ].includes(error.name)) throw error;
    console.warn("[wasmos boot] OPFS cannot be opened; using persistent IndexedDB storage", error);
    return { ...features, opfs: false };
  }
}
