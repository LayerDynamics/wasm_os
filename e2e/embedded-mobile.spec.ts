import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { test, expect } from "@playwright/test";

// Exercise normal page input across a real cross-site process boundary. Do not
// dispatch directly to the child CDP session: that bypasses the routing under test.
test.describe("cross-origin mobile desktop", () => {
  test.use({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, hasTouch: true, isMobile: true });
  let server: Server;
  let parentUrl: string;

  test.beforeAll(async ({ baseURL }) => {
    if (!baseURL) throw new Error("Embedded desktop test requires baseURL");
    const guestUrl = new URL("/apps/web/dist/index.html", baseURL).href;
    server = createServer((_req, res) => {
      res.writeHead(200, {
        "Content-Type": "text/html; charset=utf-8",
        "Cross-Origin-Opener-Policy": "same-origin",
        "Cross-Origin-Embedder-Policy": "require-corp",
        "Cache-Control": "no-store",
      });
      res.end(`<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><style>
        html,body{margin:0;height:100%;overflow:hidden;background:#050507;color:white}
        header{height:60px;display:flex;align-items:center;padding:0 12px;box-sizing:border-box}
        iframe{display:block;width:100%;height:calc(100% - 60px);border:0}
        </style></head><body><header>Live Demos — WASM_OS</header>
        <iframe title="WASM_OS" src="${guestUrl}" allow="cross-origin-isolated"
          sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-modals allow-downloads"></iframe>
        </body></html>`);
    });
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    parentUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    // The normal OS server uses localhost. Distinct sites force a real OOPIF in
    // Chromium rather than merely embedding another same-site document.
    expect(new URL(guestUrl).hostname).not.toBe(new URL(parentUrl).hostname);
  });
  test.afterAll(async () => {
    if (server) await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  });

  test("rotation preserves normal touch routing and terminal input", async ({ page }) => {
    await page.goto(parentUrl);
    const frame = page.frameLocator('iframe[title="WASM_OS"]');
    const welcome = frame.locator(".wasmos-window").filter({ has: frame.locator(".wasmos-title", { hasText: "Welcome" }) });
    const canvas = welcome.locator(".wasmos-welcome-canvas");
    await expect(canvas).toHaveAttribute("data-os-renderer", "central", { timeout: 20_000 });
    const guest = await page.locator('iframe[title="WASM_OS"]').contentFrame();
    const metrics = () => guest.locator("body").evaluate(() => ({
      dpr: devicePixelRatio, isolated: crossOriginIsolated, shell: window.__wasmos!.term.shellPid(),
    }));
    const before = await metrics();
    expect(before.isolated).toBe(true);
    // Fail at the environment boundary if a browser mode has not propagated
    // emulation to the cross-origin child, before reporting a false app failure.
    expect(before.dpr, "Mobile DPR must propagate into the cross-origin frame").toBe(2);
    const progress = welcome.locator(".wasmos-welcome-count");
    await expect(progress).toHaveAttribute("data-current", "1");
    await welcome.getByRole("button", { name: "Next", exact: true }).tap();
    await expect(progress).toHaveAttribute("data-current", "2");
    await welcome.getByRole("button", { name: "Previous", exact: true }).tap();
    await expect(progress).toHaveAttribute("data-current", "1");

    await page.setViewportSize({ width: 844, height: 390 });
    await expect.poll(async () => (await metrics()).dpr).toBe(2);
    await welcome.getByRole("button", { name: "Close window", exact: true }).tap();
    await expect(welcome).toHaveCount(0);
    await frame.getByRole("button", { name: "Terminal — sh", exact: true }).tap();
    const terminal = frame.locator("#terminal");
    await expect(terminal).toBeVisible();
    await terminal.locator(".xterm-screen").tap();
    await page.keyboard.type("echo embedded-landscape");
    await page.keyboard.press("Enter");
    await expect.poll(() => guest.locator("body").evaluate(() => window.__wasmos!.term.log())).toContain("\r\nembedded-landscape");
    await page.setViewportSize({ width: 390, height: 844 });
    await terminal.locator(".xterm-screen").tap();
    await page.keyboard.type("echo embedded-portrait");
    await page.keyboard.press("Enter");
    await expect.poll(() => guest.locator("body").evaluate(() => window.__wasmos!.term.log())).toContain("\r\nembedded-portrait");
    expect((await metrics()).shell).toBe(before.shell);
    await expect(terminal).toHaveAttribute("data-os-font-family", "WASM OS UI");
  });
});
