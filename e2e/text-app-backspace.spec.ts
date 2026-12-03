import { test, expect, type Page } from "@playwright/test";

async function openApp(page: Page, name: string) {
  await page.goto("/apps/web/dist/index.html");
  const welcome = page.locator(".wasmos-window").filter({ has: page.locator(".wasmos-title", { hasText: "Welcome" }) });
  await welcome.getByRole("button", { name: "Close window", exact: true }).click();
  await page.locator(".wasmos-launcher").click();
  await page.locator(".wasmos-launch-item").filter({ hasText: new RegExp(`^${name}$`) }).click();
  const win = page.locator(".wasmos-window").filter({ has: page.locator(".wasmos-title", { hasText: new RegExp(`^${name}$`) }) });
  await win.locator("canvas").click();
  return win;
}
const readFile = (page: Page, path: string) => page.evaluate(async path => {
  try { return new TextDecoder().decode(await window.__wasmos!.control.fsRead(path)); }
  catch { return ""; }
}, path);
const legacyBackspace = (page: Page) => page.evaluate(() => window.dispatchEvent(
  new KeyboardEvent("keydown", { key: "", code: "", keyCode: 8, bubbles: true, cancelable: true }),
));

test("Editor receives legacy-only Backspace and saves the corrected text", async ({ page }) => {
  await openApp(page, "Editor");
  await page.keyboard.type("abc");
  await legacyBackspace(page);
  await page.keyboard.press("Control+s");
  await expect.poll(() => readFile(page, "/home/untitled.txt")).toBe("ab");
});

test("Editor accepts native mobile text and backward deletion without double input", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openApp(page, "Editor");
  const input = page.locator(".wasmos-app-text-input");
  await expect(input).toBeFocused();
  await input.evaluate(element => {
    const field = element as HTMLTextAreaElement;
    field.value += "mobileX";
    field.dispatchEvent(new InputEvent("input", { data: "mobileX", inputType: "insertText", bubbles: true }));
    field.dispatchEvent(new InputEvent("beforeinput", { inputType: "deleteContentBackward", bubbles: true, cancelable: true }));
  });
  await input.evaluate(element => {
    const field = element as HTMLTextAreaElement;
    field.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
    field.value += "IMEX";
    field.dispatchEvent(new InputEvent("input", { data: "IMEX", inputType: "insertCompositionText", isComposing: true, bubbles: true }));
    // While composing, the browser edits the composition; the guest must not
    // receive a premature Backspace against the already committed word.
    field.dispatchEvent(new InputEvent("beforeinput", { inputType: "deleteContentBackward", isComposing: true, bubbles: true, cancelable: true }));
    field.value = field.value.slice(0, -1);
    field.dispatchEvent(new CompositionEvent("compositionend", { data: "IME", bubbles: true }));
    field.dispatchEvent(new InputEvent("input", { data: "IME", inputType: "insertFromComposition", bubbles: true }));
  });
  await page.keyboard.type("Y");
  await page.keyboard.press("Backspace");
  await page.keyboard.press("Control+s");
  await expect.poll(() => readFile(page, "/home/untitled.txt")).toBe("mobileIME");
});

test("Lisp receives mobile Backspace and evaluates the corrected expression", async ({ page }) => {
  await openApp(page, "Lisp");
  await page.keyboard.type("(+ 1 2)X");
  await legacyBackspace(page);
  const input = page.locator(".wasmos-app-text-input");
  await input.evaluate(element => {
    const field = element as HTMLTextAreaElement;
    field.value += "Y";
    field.dispatchEvent(new InputEvent("input", { data: "Y", inputType: "insertText", bubbles: true }));
    field.dispatchEvent(new InputEvent("beforeinput", { inputType: "deleteContentBackward", bubbles: true, cancelable: true }));
  });
  await page.keyboard.press("Enter");
  await expect.poll(() => readFile(page, "/home/.lisp-session.txt")).toContain("=> 3");
});
