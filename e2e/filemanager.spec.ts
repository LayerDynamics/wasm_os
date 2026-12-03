import { test, expect, type Page, type Locator } from "@playwright/test";
import { observeNativeText, paintedText, clickPaintedText } from "./native-render";
import { stabilizeCanvasReadback } from "./canvas-readback";

// file manager — the file manager (FR-24): a real Rust WASI process that draws a canvas
// surface, browses the VFS, and LAUNCHES a file as a process (delegating
// Gpu+Input so a graphical app gets its own window). This drives the real thing:
// spawn the FM → descend into /bin → click a file → a second canvas window opens.

type Win = {
  __wasmos: {
    control: {
      spawn(
        bytes: ArrayBuffer,
        opts?: { name?: string; grantGpu?: boolean; grantInput?: boolean; grantSpawn?: boolean; grantFsSubtree?: string },
      ): Promise<number>;
    };
  };
};

async function ready(page: Page): Promise<void> {
  await stabilizeCanvasReadback(page);
  await observeNativeText(page);
  await page.goto("/");
  await page.waitForFunction(() => Boolean((window as unknown as { __wasmos?: unknown }).__wasmos), null, {
    timeout: 20_000,
  });
  await page.waitForSelector(".wasmos-window", { timeout: 10_000 });
}

async function spawnFm(page: Page): Promise<void> {
  await page.evaluate(async () => {
    const w = window as unknown as Win;
    const bytes = await (await fetch("/packages/host/guests/filemanager.wasm")).arrayBuffer();
    await w.__wasmos.control.spawn(bytes, {
      name: "filemanager",
      grantGpu: true,
      grantInput: true,
      grantSpawn: true,
      grantFsSubtree: "/",
    });
  });
}

function canvasCount(page: Page): Promise<number> {
  return page.locator(".wasmos-window canvas").count();
}

/** FNV-1a checksum over a downsample of the canvas pixels — distinguishes listings. */
function checksum(canvas: Locator): Promise<string> {
  return canvas.evaluate((cv: HTMLCanvasElement) => {
    const ctx = cv.getContext("2d")!;
    const d = ctx.getImageData(0, 0, cv.width, cv.height).data;
    let h = 0x811c9dc5;
    for (let i = 0; i < d.length; i += 16) {
      h ^= d[i];
      h = Math.imul(h, 0x01000193);
    }
    return (h >>> 0).toString(16);
  });
}

test("the file manager browses the VFS and launches a file into a new window (FR-24)", async ({ page }) => {
  await ready(page);
  await spawnFm(page);

  // The FM canvas window appears (the terminal is a DOM surface, so this is the
  // only canvas so far).
  const fm = page.locator(".wasmos-window canvas").first();
  await expect(fm).toBeVisible({ timeout: 10_000 });
  await expect.poll(() => canvasCount(page), { timeout: 10_000 }).toBe(1);
  await page.waitForTimeout(300); // initial listing drawn

  // Row 0 at "/" is the first directory ("bin"); click it to descend into /bin.
  await clickPaintedText(page, fm, /^bin\/$/);
  await page.waitForTimeout(300);

  // Use normal selection scrolling until the real editor executable is visible,
  // then click its actual centrally rendered label.
  for (let i = 0; i < 80 && !(await paintedText(fm)).some(run => run.text === "editor"); i++) {
    await page.keyboard.press("ArrowDown");
    await page.waitForTimeout(25);
  }
  await clickPaintedText(page, fm, /^editor$/);
  await expect.poll(() => canvasCount(page), { timeout: 10_000 }).toBeGreaterThanOrEqual(2);
  await expect(page.locator(".wasmos-title", { hasText: /App \(pid/ })).toHaveCount(0);
});

test("the file manager ascends out of a folder via the header 'Up' button (FR-24 usability)", async ({ page }) => {
  // Regression for "no way to go back": descending into a folder must be reversible
  // through an obvious header control. Differential pixel test — the listing after
  // ascending must match the root listing exactly.
  await ready(page);
  await spawnFm(page);

  const fm = page.locator(".wasmos-window canvas").first();
  await expect(fm).toBeVisible({ timeout: 10_000 });
  await page.waitForTimeout(400);

  const root = await checksum(fm);
  const rootText = await paintedText(fm);

  // Descend into the first directory (row 0 at "/").
  await clickPaintedText(page, fm, /^bin\/$/);
  await page.waitForTimeout(350);
  const sub = await checksum(fm);
  expect(sub, "descending into a folder should change the listing").not.toBe(root);

  // Click the "↑ Up" button in the header — this must return to the root listing.
  await clickPaintedText(page, fm, /^↑ Up$/);
  await page.waitForTimeout(350);
  const back = await checksum(fm);
  expect(await paintedText(fm), "returning to root restores its rendered listing and geometry").toEqual(rootText);
  expect(back, "the header Up button should return to the root listing").toBe(root);
});
