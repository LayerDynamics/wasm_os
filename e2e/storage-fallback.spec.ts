import { test, expect } from "@playwright/test";

// Some WebKit/private contexts expose getDirectory but reject it. Simulate the
// unavailable root before boot. Assert the resulting storage choice so a build
// that only checks API presence fails even if its worker can open OPFS.
test("an exposed but unavailable OPFS uses durable IndexedDB across reload", async ({ page }) => {
  await page.addInitScript(() => {
    // Linux WebKit may omit StorageManager entirely. This test deliberately
    // advertises OPFS, then makes opening it fail, on every browser platform.
    const storage = navigator.storage ?? {};
    if (!navigator.storage) {
      Object.defineProperty(navigator, "storage", { configurable: true, value: storage });
    }
    Object.defineProperty(storage, "getDirectory", {
      configurable: true,
      value: async () => { throw new DOMException("OPFS root unavailable", "UnknownError"); },
    });
  });
  // Keep the real module worker response intact. The feature report chooses its
  // backend; rewriting the worker response also tests browser-specific routing.
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  page.on("console", message => {
    if (message.type() === "error") errors.push(message.text());
  });
  const ready = async () => {
    await expect.poll(async () => {
      const status = await page.locator("#status").textContent();
      if (status?.startsWith("boot failed:") || errors.length) {
        throw new Error([status, ...errors].filter(Boolean).join("\n"));
      }
      return page.evaluate(() => Boolean(window.__wasmos?.term.log().includes("wasmos:")));
    }, { message: "OS must reach its shell with the IndexedDB backend", timeout: 20_000 }).toBe(true);
  };
  await page.goto("/");
  await ready();
  expect(await page.evaluate(() => window.__wasmos!.features.opfs)).toBe(false);
  await page.evaluate(async () => {
    const control = window.__wasmos!.control;
    await control.fsWrite("/home/fallback.txt", new TextEncoder().encode("retained home"));
    await control.fsWrite("/etc/fallback.conf", new TextEncoder().encode("retained system"));
    await control.flush();
  });
  await page.reload();
  await ready();
  const saved = await page.evaluate(async () => {
    const control = window.__wasmos!.control;
    return {
      opfs: window.__wasmos!.features.opfs,
      home: new TextDecoder().decode(await control.fsRead("/home/fallback.txt")),
      system: new TextDecoder().decode(await control.fsRead("/etc/fallback.conf")),
    };
  });
  expect(saved).toEqual({ opfs: false, home: "retained home", system: "retained system" });
  await page.locator(".xterm-screen").click();
  await page.keyboard.type("cat /home/fallback.txt");
  await page.keyboard.press("Enter");
  await expect.poll(() => page.evaluate(() => window.__wasmos!.term.log())).toContain("\r\nretained home");
});
