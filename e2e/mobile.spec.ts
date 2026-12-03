import { test, expect } from "@playwright/test";
import { stabilizeCanvasReadback } from "./canvas-readback";
test.beforeEach(async ({ page }) => stabilizeCanvasReadback(page));

// Real touch input, guest framebuffer updates and shell execution; these are
// browser-emulated phone checks, not a physical software-keyboard qualification.
test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

test("phone Welcome pages and terminal remain usable through rotation and a short viewport", async ({ page }) => {
  await page.goto("/apps/web/dist/index.html");
  await page.waitForFunction(() => window.__wasmos?.term.log().includes("wasmos:"), null, { timeout: 30_000 });
  const welcome = page.locator(".wasmos-window").filter({ has: page.locator(".wasmos-title", { hasText: "Welcome" }) });
  await expect(welcome).toBeVisible({ timeout: 15_000 });
  const canvas = welcome.locator(".wasmos-welcome-canvas");
  const hash = () => canvas.evaluate((c: HTMLCanvasElement) => {
    const data = c.getContext("2d")!.getImageData(0, 0, c.width, c.height).data;
    let h = 2166136261;
    for (let i = 0; i < data.length; i += 17) h = Math.imul(h ^ data[i]!, 16777619);
    return h;
  });
  // Wait for the viewport reflow notification to reach the guest before sampling.
  await page.waitForTimeout(300);
  const first = await hash();
  const viewport = welcome.locator(".wasmos-welcome-viewport");
  const box = await viewport.boundingBox();
  if (!box) throw new Error("Welcome viewport is missing");
  const cdp = await page.context().newCDPSession(page);
  const x = box.x + box.width * 0.8;
  const startY = box.y + box.height - 20;
  await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y: startY }] });
  for (let i = 1; i <= 12; i++) {
    await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x, y: startY - i * 16 }] });
    await page.waitForTimeout(16);
  }
  await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await page.waitForTimeout(200);
  // Responsive guest pagination now fits its whole canvas to the body; a
  // reading gesture must not navigate or reveal a clipped fixed-size bitmap.
  expect(await viewport.evaluate((el) => el.scrollTop)).toBe(0);
  expect(await canvas.evaluate((c: HTMLCanvasElement) => c.dataset.osRenderer)).toBe("central");
  expect(await hash()).toBe(first); // reading scroll must not turn the guest page
  await welcome.getByRole("button", { name: "Next", exact: true }).tap();
  await expect.poll(hash).not.toBe(first);
  await welcome.getByRole("button", { name: "Previous", exact: true }).tap();
  await expect.poll(hash).toBe(first);
  await welcome.getByRole("button", { name: "Close window", exact: true }).tap();
  await page.getByRole("button", { name: "Terminal — sh", exact: true }).tap();
  await page.locator(".xterm-screen").tap();
  await page.keyboard.type("echo phone-shell-verified");
  await page.keyboard.press("Enter");
  await page.waitForFunction(() => window.__wasmos!.term.log().includes("\r\nphone-shell-verified"));
  const terminal = page.locator(".wasmos-window").filter({ has: page.locator(".wasmos-title", { hasText: "Terminal — sh" }) });
  const maximize = terminal.getByRole("button", { name: "Maximize or restore window" });
  await maximize.tap();
  await expect(terminal).toHaveClass(/wasmos-window-max/);
  await maximize.tap();
  await expect(terminal).not.toHaveClass(/wasmos-window-max/);
  for (const viewport of [{ width: 390, height: 844 }, { width: 844, height: 390 }, { width: 390, height: 300 }]) {
    await page.setViewportSize(viewport);
    await expect.poll(() => page.evaluate(() => {
      const desktop = document.getElementById("desktop")!.getBoundingClientRect();
      return [...document.querySelectorAll<HTMLElement>(".wasmos-window")]
        .filter((el) => getComputedStyle(el).display !== "none")
        .every((el) => { const r = el.getBoundingClientRect(); return r.left >= desktop.left && r.top >= desktop.top && r.right <= desktop.right + 1 && r.bottom <= desktop.bottom + 1; });
    })).toBe(true);
  }
});
