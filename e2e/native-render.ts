import { expect, type Locator, type Page } from "@playwright/test";

export type TextRun = { text: string; x: number; y: number; width: number; ascent: number };
type PaintedCanvas = HTMLCanvasElement & { __renderedText?: TextRun[] };

/** Observe actual OS Canvas2D text painting; never synthesize app state/input. */
export async function observeNativeText(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const clear = CanvasRenderingContext2D.prototype.clearRect;
    const text = CanvasRenderingContext2D.prototype.fillText;
    CanvasRenderingContext2D.prototype.clearRect = function (...args) {
      (this.canvas as PaintedCanvas).__renderedText = [];
      return clear.apply(this, args);
    };
    CanvasRenderingContext2D.prototype.fillText = function (value, x, y, ...args) {
      const metrics = this.measureText(value);
      ((this.canvas as PaintedCanvas).__renderedText ??= []).push({ text: value, x, y,
        width: metrics.width, ascent: metrics.fontBoundingBoxAscent || metrics.actualBoundingBoxAscent });
      return text.call(this, value, x, y, ...args);
    };
  });
}
export function paintedText(canvas: Locator): Promise<TextRun[]> {
  return canvas.evaluate((element: PaintedCanvas) => element.__renderedText ?? []);
}
export async function clickPaintedText(page: Page, canvas: Locator, pattern: RegExp): Promise<void> {
  await expect.poll(async () => (await paintedText(canvas)).some(run => pattern.test(run.text))).toBe(true);
  const run = (await paintedText(canvas)).find(run => pattern.test(run.text))!;
  const box = await canvas.boundingBox();
  if (!box) throw new Error("No native canvas bounds");
  const size = await canvas.evaluate((element: HTMLCanvasElement) => [element.width, element.height]);
  await page.mouse.click(box.x + (run.x + run.width / 2) / size[0] * box.width,
    box.y + (run.y - run.ascent / 2) / size[1] * box.height);
}
