import { test, expect } from "@playwright/test";
import { stabilizeCanvasReadback } from "./canvas-readback";
test.beforeEach(async ({ page }) => stabilizeCanvasReadback(page));
for(const dpr of [1,2]){
  test.describe(`OS typography DPR${dpr}`,()=>{
    test.use({viewport:{width:360,height:900},deviceScaleFactor:dpr,hasTouch:true,isMobile:true});
    test("same real window resizes through phone, medium, wide and short layouts",async({page})=>{
      await page.goto("/apps/web/dist/index.html");
      const welcome=page.locator(".wasmos-window").filter({has:page.locator(".wasmos-title",{hasText:"Welcome"})});
      const canvas=welcome.locator(".wasmos-welcome-canvas");const progress=welcome.locator(".wasmos-welcome-count");
      await expect(progress).toHaveText(/1 \/ \d+/,{timeout:30000});
      const ready=async(font?:number)=>expect.poll(()=>canvas.evaluate((c:HTMLCanvasElement,f)=>{
        const p=c.parentElement!;return c.dataset.osRenderer==="central"&&c.width===Math.round(p.clientWidth*devicePixelRatio)&&c.height===Math.round(p.clientHeight*devicePixelRatio)&&(f===undefined||Number(c.dataset.renderFontPx)===f*devicePixelRatio);
      },font)).toBe(true);
      await ready(13);
      const identity=()=>welcome.evaluate((e)=>{const c=e.querySelector<HTMLCanvasElement>("canvas")!;const id=Number((e as HTMLElement).dataset.winId);return {window:id,pid:window.__wasmos!.compositor.get(id)!.ownerPid,surface:c.dataset.surfaceId};});
      const first=await identity();
      const hash=()=>canvas.evaluate((c:HTMLCanvasElement)=>{const bytes=c.getContext("2d")!.getImageData(0,0,c.width,c.height).data;let h=2166136261;for(let i=0;i<bytes.length;i+=17)h=Math.imul(h^bytes[i]!,16777619);return h;});
      const initial=await hash();await welcome.getByRole("button",{name:"Next",exact:true}).tap();await expect.poll(hash).not.toBe(initial);
      await welcome.getByRole("button",{name:"Previous",exact:true}).tap();await expect.poll(hash).toBe(initial);
      await page.setViewportSize({width:1280,height:1100});
      for(const [width,font]of [[600,14],[900,16]]as const){
        const box=await welcome.boundingBox();if(!box)throw Error("No window");
        await page.mouse.move(box.x+box.width-2,box.y+box.height/2);await page.mouse.down();await page.mouse.move(box.x+width-2,box.y+box.height/2,{steps:10});await page.mouse.up();
        await ready(font);expect(await identity()).toEqual(first);
        expect(await canvas.getAttribute("data-os-font-family")).toBe("WASM OS UI");
        expect(await canvas.getAttribute("data-font-load-count")).toBe("1");
        expect(Number(await canvas.getAttribute("data-text-commands"))).toBeGreaterThan(0);
      }
      const box=await welcome.boundingBox();if(!box)throw Error("No window");
      await page.mouse.move(box.x+box.width/2,box.y+box.height-2);await page.mouse.down();await page.mouse.move(box.x+box.width/2,box.y+280-2,{steps:10});await page.mouse.up();
      await ready();await expect.poll(async()=>Number(await canvas.getAttribute("data-css-font-px"))).toBeLessThan(16);
      expect(Number(await canvas.getAttribute("data-css-font-px"))).toBeGreaterThanOrEqual(12);expect(await identity()).toEqual(first);
      await expect(welcome.locator(".wasmos-welcome-links")).toBeHidden();
      expect(await canvas.evaluate(c=>c.parentElement!.clientHeight)).toBeGreaterThanOrEqual(100);
      for(const button of await welcome.locator(".wasmos-welcome-controls button").all()) {
        expect((await button.boundingBox())!.height).toBeGreaterThanOrEqual(44);
      }
      await expect(progress).toHaveAccessibleName("Welcome page count");
      expect(await page.evaluate(()=>performance.getEntriesByType("resource").filter(e=>e.name.includes("JetBrainsMono-Regular.ttf")).length)).toBe(1);
      expect(await welcome.locator("canvas").count()).toBe(1);
    });
  });
}
