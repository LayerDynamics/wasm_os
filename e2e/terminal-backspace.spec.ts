import { test, expect, type Page } from "@playwright/test";

const log = (page: Page) => page.evaluate(() => window.__wasmos!.term.log());
const visibleInput = (page: Page) => page.evaluate(() => {
  const buffer = window.__wasmos!.term.term.buffer.active;
  const end = buffer.baseY + buffer.cursorY;
  let start = end;
  while (start > 0 && buffer.getLine(start)?.isWrapped) start--;
  return Array.from({ length: end - start + 1 }, (_, i) =>
    buffer.getLine(start + i)!.translateToString(start + i === end),
  ).join("");
});
const ready = async (page: Page) => {
  await page.goto("/apps/web/dist/index.html");
  const welcome = page.locator(".wasmos-window").filter({ has: page.locator(".wasmos-title", { hasText: "Welcome" }) });
  await welcome.getByRole("button", { name: "Close window", exact: true }).click();
  await page.getByRole("button", { name: "Terminal — sh", exact: true }).click();
  await page.locator(".xterm-screen").click();
  await expect.poll(() => log(page)).toMatch(/wasmos:\/home\$ $/);
};
const erase = async (page: Page, variant: string) => {
  const textarea = page.locator(".xterm-helper-textarea");
  if (variant === "native") await page.keyboard.press("Backspace");
  else if (variant === "virtual") await textarea.evaluate(element => element.dispatchEvent(
    new InputEvent("beforeinput", { inputType: "deleteContentBackward", bubbles: true, cancelable: true }),
  ));
  else await textarea.dispatchEvent("keydown", {
    key: variant === "named" ? "Backspace" : "", code: "Backspace", keyCode: 0,
    bubbles: true, cancelable: true,
  });
};

test("Backspace visibly deletes once for native, named, code-only and virtual keyboard input", async ({ page }) => {
  await ready(page);
  for (const variant of ["native", "named", "code", "virtual"]) {
    const marker = `ERASED_${variant}`;
    await page.keyboard.type(`echo ${marker}X`);
    await expect.poll(() => visibleInput(page)).toMatch(new RegExp(`echo ${marker}X$`));
    await erase(page, variant);
    await expect.poll(() => visibleInput(page)).toMatch(new RegExp(`echo ${marker}$`));
    await page.keyboard.press("Enter");
    await expect.poll(() => log(page)).toContain(`\r\n${marker}\n`);
    await expect.poll(() => log(page)).toMatch(/wasmos:\/home\$ $/);
  }
  const before = await visibleInput(page);
  await erase(page, "virtual");
  await erase(page, "code");
  await expect.poll(() => visibleInput(page)).toBe(before);
});

test("Backspace erases wrapped screen rows and still works after resizing", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await ready(page);
  // Get a freshly printed prompt after the initially hidden terminal has fitted.
  await page.keyboard.type("echo READY");
  await page.keyboard.press("Enter");
  await expect.poll(() => log(page)).toContain("\r\nREADY\n");
  await expect.poll(() => log(page)).toMatch(/wasmos:\/home\$ $/);
  const cols = await page.evaluate(() => window.__wasmos!.term.term.cols);
  let payload = "a".repeat(cols * 2 + 3);
  await page.keyboard.type(`echo ${payload}`);
  await expect.poll(() => visibleInput(page)).toBe(`wasmos:/home$ echo ${payload}`);
  // Cross a soft-wrap boundary, not just the final cell in the current row.
  const deletes = ("wasmos:/home$ echo ".length + payload.length) % cols + 1;
  for (let i = 0; i < deletes; i++) await page.keyboard.press("Backspace");
  payload = payload.slice(0, -deletes);
  await expect.poll(() => visibleInput(page)).toBe(`wasmos:/home$ echo ${payload}`);
  await page.setViewportSize({ width: 844, height: 390 });
  // The shared font policy and terminal cell fit settle over animation frames.
  await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() =>
    requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
  )));
  await expect.poll(() => visibleInput(page)).toBe(`wasmos:/home$ echo ${payload}`);
  await page.keyboard.press("Backspace");
  payload = payload.slice(0, -1);
  await expect.poll(() => visibleInput(page)).toBe(`wasmos:/home$ echo ${payload}`);
  await page.keyboard.press("Enter");
  await expect.poll(() => log(page)).toContain(`\r\n${payload}\n`);
});

test("fallback Backspace reaches nano in raw mode and saves the corrected bytes", async ({ page }) => {
  await ready(page);
  await page.keyboard.type("nano /home/backspace.txt");
  await page.keyboard.press("Enter");
  await expect.poll(() => log(page)).toContain("Write Out");
  await page.keyboard.type("savedX");
  await erase(page, "code");
  await page.keyboard.type("Y");
  await erase(page, "virtual");
  await page.keyboard.press("Control+o");
  await expect.poll(() => log(page)).toContain("[ Wrote 1 line ]");
  await page.keyboard.press("Control+x");
  await expect.poll(() => log(page)).toMatch(/wasmos:\/home\$ $/);
  expect(await page.evaluate(async () => new TextDecoder().decode(
    await window.__wasmos!.control.fsRead("/home/backspace.txt"),
  ))).toBe("saved\n");
});
