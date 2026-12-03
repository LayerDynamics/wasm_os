import { test, expect } from "@playwright/test";

// Some WebKit/private contexts expose getDirectory but reject it. Simulate the
// same unavailable root in BOTH realms so the old worker-side boot fails here.
test("an exposed but unavailable OPFS uses durable IndexedDB across reload", async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator.storage, "getDirectory", {
      configurable: true,
      value: async () => { throw new DOMException("OPFS root unavailable", "UnknownError"); },
    });
  });
  await page.route("**/dist/worker/kernel-worker.js*", async route => {
    const response = await route.fetch();
    const unavailable = `Object.defineProperty(navigator.storage, "getDirectory", {
      value: async () => { throw new DOMException("OPFS root unavailable", "UnknownError"); }
    });\n`;
    await route.fulfill({ response, body: unavailable + await response.text() });
  });
  const ready = async () => page.waitForFunction(() => window.__wasmos?.term.log().includes("wasmos:"));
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
