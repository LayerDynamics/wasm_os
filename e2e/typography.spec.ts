import { test, expect } from "@playwright/test";

test("one OS font responds to real window resizing without restarting the shell", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 1000 });
  await page.goto("/");
  await page.waitForFunction(() => window.__wasmos?.term.log().includes("wasmos:"));
  const terminal = page.locator(".wasmos-window").filter({ has: page.locator(".wasmos-title", { hasText: "Terminal — sh" }) });
  const pid = await page.evaluate(() => window.__wasmos!.term.shellPid());
  const fonts: number[] = [];
  for (const width of [900, 360, 650]) {
    const box = await terminal.boundingBox();
    if (!box) throw new Error("Terminal window missing");
    const x = box.x + box.width - 2, y = box.y + box.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + width - box.width, y, { steps: 10 });
    await page.mouse.up();
    const host = terminal.locator("#terminal");
    await expect.poll(() => host.evaluate(el => el.clientWidth)).toBe(width - 2);
    const expectedFont = width === 900 ? 16 : width === 360 ? 13 : 15;
    await expect.poll(() => page.evaluate(() => window.__wasmos!.term.term.options.fontSize)).toBe(expectedFont);
    await expect.poll(() => host.evaluate(el => {
      const screen = el.querySelector<HTMLElement>(".xterm-screen")!;
      return screen.clientWidth <= el.clientWidth + 1 && screen.clientHeight <= el.clientHeight + 1;
    })).toBe(true);
    await expect(terminal.locator(".wasmos-title")).toHaveCSS("font-size", `${expectedFont}px`);
    await terminal.locator(".xterm-helper-textarea").focus();
    await page.keyboard.type(`echo typography-${width}`);
    await page.keyboard.press("Enter");
    await page.waitForFunction(w => window.__wasmos!.term.log().includes(`\r\ntypography-${w}`), width);
    expect(await page.evaluate(() => window.__wasmos!.term.shellPid())).toBe(pid);
    fonts.push(expectedFont);
  }
  expect(fonts).toEqual([16, 13, 15]);
  expect(await page.evaluate(() => window.__wasmos!.term.term.options.fontFamily)).toContain("WASM OS UI");
});
