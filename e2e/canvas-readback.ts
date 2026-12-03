import type { Page } from "@playwright/test";
/** Pixel equality needs a stable Canvas2D raster backend. Chrome may switch a
 * GPU canvas to CPU after repeated getImageData calls, changing antialiasing for
 * identical text commands. Request a readback-oriented context in tests only;
 * production rendering and actual guest input/state are unchanged. */
export async function stabilizeCanvasReadback(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const original = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function(this: HTMLCanvasElement, kind: string, options?: unknown) {
      return Reflect.apply(original, this, [kind, kind === "2d"
        ? { ...(options as CanvasRenderingContext2DSettings), willReadFrequently: true }
        : options]);
    } as typeof original;
  });
}
