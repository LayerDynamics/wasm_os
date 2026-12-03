import { test, expect, type Page, type Locator } from "@playwright/test";
import { observeNativeText, paintedText, clickPaintedText } from "./native-render";

// Paint app — Paint (FR-23 + FR-25 + VFS persistence). A real Rust canvas app: drag
// the mouse to draw into a shared framebuffer, pick a palette colour, and save the
// drawing to the VFS. Every layer is real — pointer → deliver_input → guest draws
// → present → blit; save → std::fs::write → kernel VFS.


type Win = {
  __wasmos: {
    control: {
      spawn(bytes: ArrayBuffer, opts?: { name?: string; grantGpu?: boolean; grantInput?: boolean; grantFsSubtree?: string }): Promise<number>;
      fsRead(path: string): Promise<Uint8Array>;
    };
  };
};

async function ready(page: Page): Promise<void> {
  await observeNativeText(page);
  await page.goto("/");
  await page.waitForFunction(() => Boolean((window as unknown as { __wasmos?: unknown }).__wasmos), null, {
    timeout: 20_000,
  });
  await page.waitForSelector(".wasmos-window", { timeout: 10_000 });
}

async function spawnPaint(page: Page): Promise<void> {
  await page.evaluate(async () => {
    const w = window as unknown as Win;
    const bytes = await (await fetch("/packages/host/guests/paint.wasm")).arrayBuffer();
    await w.__wasmos.control.spawn(bytes, { name: "paint", grantGpu: true, grantInput: true, grantFsSubtree: "/" });
  });
}

function pixel(canvas: Locator, x: number, y: number): Promise<number[]> {
  return canvas.evaluate(
    (cv: HTMLCanvasElement, p: { x: number; y: number }) => {
      const d = cv.getContext("2d")!.getImageData(p.x, p.y, 1, 1).data;
      return [d[0], d[1], d[2]];
    },
    { x, y },
  );
}

test("paint draws strokes, switches colour, and saves to the VFS", async ({ page }) => {
  await ready(page);
  await spawnPaint(page);
  const canvas = page.locator(".wasmos-window canvas").first();
  await expect(canvas).toBeVisible({ timeout: 10_000 });
  await page.waitForTimeout(300);

  const box = await canvas.boundingBox();
  if (!box) throw new Error("no canvas box");
  const backing = await canvas.evaluate((cv: HTMLCanvasElement) => [cv.width, cv.height]);
  const at = (bx: number, by: number) => ({ x: box.x + box.width * bx / backing[0], y: box.y + box.height * by / backing[1] });
  const drag = async (x0: number, y0: number, x1: number, y1: number) => {
    const a = at(x0, y0);
    const b = at(x1, y1);
    await page.mouse.move(a.x, a.y);
    await page.mouse.down();
    await page.mouse.move(b.x, b.y, { steps: 12 });
    await page.mouse.up();
    await page.waitForTimeout(200);
  };

  // Default colour is red: a stroke across the canvas leaves red pixels.
  await drag(backing[0] * .2, backing[1] * .7, backing[0] * .8, backing[1] * .7);
  await expect
    .poll(async () => {
      const p = await pixel(canvas, Math.round(backing[0] * .5), Math.round(backing[1] * .7));
      return p[0] > 150 && p[1] < 120 && p[2] < 120;
    }, { timeout: 8_000 })
    .toBe(true);

  // Pick the black swatch (swatch 0, centred near backing x=13, y=12) then draw in
  // a fresh band: the new stroke is black.
  const font = Number(await canvas.getAttribute("data-font-px"));
  const dpr = backing[0] / box.width;
  const margin = Math.floor(font / 2);
  const cell = Math.round(44 * dpr);
  const columns = Math.floor((backing[0] - margin * 2) / cell) >= 8 ? 8 : 4;
  const swatch = { x: margin + (backing[0] - margin * 2) / columns / 2, y: margin + cell / 2 };
  await page.mouse.click(at(swatch.x, swatch.y).x, at(swatch.x, swatch.y).y);
  await page.waitForTimeout(150);
  await drag(backing[0] * .2, backing[1] * .9, backing[0] * .8, backing[1] * .9);
  await expect
    .poll(async () => {
      const p = await pixel(canvas, Math.round(backing[0] * .5), Math.round(backing[1] * .9));
      return p[0] < 70 && p[1] < 70 && p[2] < 70;
    }, { timeout: 8_000 })
    .toBe(true);

  // Click SAVE (toolbar, backing ~x=264 y=12) → /home/paint.img is written.
  await clickPaintedText(page, canvas, /^Save$/);
  await page.waitForTimeout(400);
  const saved = await page.evaluate(
    async () => (await (window as unknown as Win).__wasmos.control.fsRead("/home/paint.img")).length,
  );
  expect(saved).toBeGreaterThan(12 + 400 * 320); // header + at least the pixels
});


test("a full vertical phone touch stroke survives native gesture handling and saves", async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 390, height: 900 },
    deviceScaleFactor: 2, hasTouch: true, isMobile: true });
  try {
    const page = await context.newPage();
    await ready(page);
    await spawnPaint(page);
    const canvas = page.locator(".wasmos-window canvas").first();
    await expect(canvas).toHaveAttribute("data-renderer", "os");
    await expect.poll(async () => (await paintedText(canvas)).some(run => run.text === "Save")).toBe(true);
    const box = await canvas.boundingBox();
    if (!box) throw new Error("No phone Paint canvas bounds");
    const metrics = await canvas.evaluate((cv: HTMLCanvasElement) => ({
      width: cv.width, height: cv.height, font: Number(cv.dataset.fontPx), scale: cv.width / cv.clientWidth,
    }));
    const margin = Math.max(2, Math.floor(metrics.font / 2));
    const cell = Math.round(44 * metrics.scale);
    const fit = Math.floor((metrics.width - margin * 2) / cell);
    const columns = fit >= 8 ? 8 : fit >= 4 ? 4 : fit >= 2 ? 2 : 1;
    const toolbar = (Math.ceil(8 / columns) * cell + cell + margin * 3) / metrics.scale;
    const x = box.x + 80;
    const y = box.y + toolbar + 25;
    expect(y + 60).toBeLessThan(box.y + box.height);
    await canvas.evaluate((cv: HTMLCanvasElement) => {
      const trace: string[] = [];
      (cv as HTMLCanvasElement & { __touchTrace?: string[] }).__touchTrace = trace;
      for (const type of ["pointerdown", "pointermove", "pointerup", "pointercancel"]) {
        cv.addEventListener(type, event => {
          if ((event as PointerEvent).pointerType === "touch") trace.push(type);
        });
      }
    });
    // CDP delivers actual browser touch input. A native pan cancellation used to
    // terminate this60CSS-pixel gesture at roughly24pixels while mouse tests passed.
    const cdp = await context.newCDPSession(page);
    await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] });
    for (let step = 1; step <= 12; step++) {
      await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x, y: y + step * 5 }] });
      await page.waitForTimeout(16);
    }
    await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    const trace = await canvas.evaluate((cv: HTMLCanvasElement & { __touchTrace?: string[] }) => cv.__touchTrace ?? []);
    expect(trace.filter(type => type === "pointercancel")).toHaveLength(0);
    expect(trace.filter(type => type === "pointermove").length).toBeGreaterThanOrEqual(12);
    expect(trace).toContain("pointerup");
    // Tap the real Save label at its OS-rendered position, without replacing the
    // guest's drawing or filesystem operations.
    const save = (await paintedText(canvas)).find(run => run.text === "Save")!;
    await page.touchscreen.tap(box.x + (save.x + save.width / 2) / metrics.width * box.width,
      box.y + (save.y - save.ascent / 2) / metrics.height * box.height);
    const savedStroke = () => page.evaluate(async () => {
      try {
        const bytes = await (window as unknown as Win).__wasmos.control.fsRead("/home/paint.img");
        const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
        const width = view.getUint32(4, true), height = view.getUint32(8, true);
        let red = 0, minY = height, maxY = -1;
        for (let yy = 0; yy < height; yy++) for (let xx = 0; xx < width; xx++) {
          const offset = 12 + (yy * width + xx) * 4;
          if (bytes[offset] === 220 && bytes[offset + 1] === 50 && bytes[offset + 2] === 50) {
            red++; minY = Math.min(minY, yy); maxY = Math.max(maxY, yy);
          }
        }
        return { red, span: maxY - minY };
      } catch { return { red: 0, span: 0 }; }
    });
    await expect.poll(async () => (await savedStroke()).span).toBeGreaterThanOrEqual(60);
    const stroke = await savedStroke();
    expect(stroke.span).toBeLessThanOrEqual(70); //60px movement plus the5px brush.
    expect(stroke.red).toBeGreaterThanOrEqual(250);
  } finally {
    await context.close();
  }
});
