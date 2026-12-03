import { test, expect, type Page } from "@playwright/test";

// The count is a direct live crop of the real guest's footer. There is no host
// pagination state to inspect or mock: compare presented pixels and real inputs.
async function progress(page: Page) {
  return page.evaluate(() => {
    const source = document.querySelector<HTMLCanvasElement>(".wasmos-welcome-canvas")!;
    const target = document.querySelector<HTMLCanvasElement>(".wasmos-welcome-count")!;
    const bytes = [...target.getContext("2d")!.getImageData(0, 0, 56, 8).data];
    const footer = source.getContext("2d")!.getImageData(58, source.height - 17, 56, 8).data;
    const header = source.getContext("2d")!.getImageData(0, 0, Math.min(600, source.parentElement!.clientWidth), 36).data;
    const hash = (a: ArrayLike<number>) => { let h = 2166136261; for (let i = 0; i < a.length; i++) h = Math.imul(h ^ a[i]!, 16777619); return h; };
    const firstField = target.getContext("2d")!.getImageData(0, 0, 16, 8).data;
    return { matches: bytes.every((v, i) => v === footer[i]), hash: hash(bytes), header: hash(header), firstField: hash(firstField), hasText: bytes.some((v, i) => i % 4 !== 3 && v > 100) };
  });
}

for (const width of [360, 390, 1280]) {
  test.describe(`Welcome progress at ${width}px`, () => {
    test.use({ viewport: { width, height: 844 }, hasTouch: width < 600, isMobile: width < 600 });
    test("count follows real guest buttons, keys, canvas, slide changes, reflow and reading scroll", async ({ page }) => {
      await page.goto("/apps/web/dist/index.html");
      await page.waitForFunction(() => window.__wasmos?.term.log().includes("wasmos:"), null, { timeout: 30_000 });
      const welcome = page.locator(".wasmos-window").filter({ has: page.locator(".wasmos-title", { hasText: "Welcome" }) });
      const canvas = welcome.locator(".wasmos-welcome-canvas");
      const preview = welcome.locator(".wasmos-welcome-count");
      const viewport = welcome.locator(".wasmos-welcome-viewport");
      await expect(preview).toBeVisible({ timeout: 15_000 });
      await expect.poll(async () => { const p = await progress(page); return p.matches && p.hasText; }).toBe(true);
      // Settle the initial viewport-width notification before taking a reference.
      await page.waitForTimeout(300);
      const first = await progress(page);
      const next = welcome.getByRole("button", { name: "Next", exact: true });
      const previous = welcome.getByRole("button", { name: "Previous", exact: true });
      const activate = (locator: typeof next) => width < 600 ? locator.tap() : locator.click();
      const assertCurrent = async () => expect.poll(async () => (await progress(page)).matches).toBe(true);
      await activate(next);
      await expect.poll(async () => (await progress(page)).hash).not.toBe(first.hash);
      await assertCurrent();
      const second = await progress(page);
      await activate(previous);
      await expect.poll(async () => (await progress(page)).hash).toBe(first.hash);
      await page.keyboard.press("ArrowRight");
      await expect.poll(async () => (await progress(page)).hash).toBe(second.hash);
      await assertCurrent();
      // Canvas navigation still belongs to the guest and must update the preview.
      const beforeCanvas = await progress(page);
      const x = Math.min(580, width - 50);
      await canvas.click({ position: { x, y: 120 } });
      await expect.poll(async () => (await progress(page)).hash).not.toBe(beforeCanvas.hash);
      await assertCurrent();
      await page.keyboard.press("Home");
      await expect.poll(async () => (await progress(page)).hash).toBe(first.hash);
      // Cross the first slide boundary and verify the page field returns to1.
      let boundary = false;
      for (let i = 0; i < 20; i++) {
        const before = await progress(page);
        await activate(next);
        await expect.poll(async () => (await progress(page)).hash).not.toBe(before.hash);
        await assertCurrent();
        if ((await progress(page)).header !== first.header) { boundary = true; break; }
      }
      expect(boundary).toBe(true);
      expect((await progress(page)).firstField).toBe(first.firstField);
      await page.keyboard.press("Home");
      await expect.poll(async () => (await progress(page)).hash).toBe(first.hash);
      await activate(next);
      await expect.poll(async () => (await progress(page)).hash).toBe(second.hash);
      const progressBox = await preview.boundingBox();
      expect(progressBox?.height).toBeCloseTo(16, 3);
      expect(progressBox!.x).toBeGreaterThanOrEqual(0);
      expect(progressBox!.x + progressBox!.width).toBeLessThanOrEqual(width);
      if (width < 600) {
        const box = await viewport.boundingBox();
        if (!box) throw new Error("No reading viewport");
        const cdp = await page.context().newCDPSession(page);
        const x = box.x + box.width * 0.8;
        const startY = box.y + box.height - 20;
        await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y: startY }] });
        for (let i = 1; i <= 12; i++) {
          await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x, y: startY - i * 16 }] });
          await page.waitForTimeout(16);
        }
        await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
        await expect.poll(() => viewport.evaluate((el) => el.scrollTop)).toBeGreaterThan(0);
      } else await viewport.evaluate((el) => { el.scrollTop = el.scrollHeight; });
      await expect(preview).toBeVisible();
      expect((await preview.boundingBox())!.y).toBe(progressBox!.y);
      expect((await progress(page)).hash).toBe(second.hash);
      await page.setViewportSize({ width: width === 360 ? 320 : 360, height: 844 });
      await expect.poll(async () => (await progress(page)).firstField).toBe(first.firstField);
      await assertCurrent();
      await expect(preview).toBeVisible();
      await expect(next).toBeVisible();
      await expect(previous).toBeVisible();
    });
  });
}
