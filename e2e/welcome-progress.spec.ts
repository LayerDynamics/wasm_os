import { test, expect, type Page } from "@playwright/test";
import { stabilizeCanvasReadback } from "./canvas-readback";
test.beforeEach(async ({ page }) => stabilizeCanvasReadback(page));

async function state(page: Page) {
  return page.evaluate(() => {
    const source=document.querySelector<HTMLCanvasElement>(".wasmos-welcome-canvas")!;
    const output=document.querySelector<HTMLOutputElement>(".wasmos-welcome-count")!;
    const pixels=source.getContext("2d")!.getImageData(0,0,source.width,source.height).data;
    let hash=2166136261;for(let i=0;i<pixels.length;i+=17)hash=Math.imul(hash^pixels[i]!,16777619);
    return {hash,current:Number(output.dataset.current),total:Number(output.dataset.total),label:output.value,font:Number(source.dataset.cssFontPx),renderer:source.dataset.osRenderer,loads:Number(source.dataset.fontLoadCount)};
  });
}
for(const width of [360,390,1280]){
  test.describe(`Welcome guest progress ${width}px`,()=>{
    test.use({viewport:{width,height:844},hasTouch:width<600,isMobile:width<600});
    test("real metadata follows buttons, keyboard, mouse canvas, reflow and touch reading",async({page})=>{
      await page.goto("/apps/web/dist/index.html");
      const welcome=page.locator(".wasmos-window").filter({has:page.locator(".wasmos-title",{hasText:"Welcome"})});
      const canvas=welcome.locator(".wasmos-welcome-canvas");const output=welcome.locator(".wasmos-welcome-count");
      await expect(output).toHaveText(/1 \/ \d+/,{timeout:30000});
      await page.waitForTimeout(250);
      const first=await state(page);expect(first.renderer).toBe("central");expect(first.loads).toBe(1);
      const next=welcome.getByRole("button",{name:"Next",exact:true});const previous=welcome.getByRole("button",{name:"Previous",exact:true});
      const activate=(control:typeof next)=>width<600?control.tap():control.click();
      await activate(next);await expect.poll(async()=>(await state(page)).hash).not.toBe(first.hash);
      const second=await state(page);expect(second.current).toBeGreaterThanOrEqual(1);expect(second.current).toBeLessThanOrEqual(second.total);
      if(first.total>1)expect(second.current).toBe(2);
      await activate(previous);await expect.poll(async()=>(await state(page)).hash).toBe(first.hash);expect((await state(page)).current).toBe(1);
      await page.keyboard.press("ArrowRight");await expect.poll(async()=>(await state(page)).hash).toBe(second.hash);
      await canvas.click({position:{x:Math.min(width-50,500),y:120}});
      await expect.poll(async()=>(await state(page)).hash).not.toBe(second.hash);
      await page.keyboard.press("Home");await expect.poll(async()=>(await state(page)).hash).toBe(first.hash);
      // The actual guest resets its page when crossing a slide boundary.
      for(let i=0;i<first.total;i++){
        const before=(await state(page)).hash;
        await activate(next);
        await expect.poll(async()=>(await state(page)).hash).not.toBe(before);
      }
      await expect.poll(async()=>(await state(page)).hash).not.toBe(first.hash);
      expect((await state(page)).current).toBe(1);
      await page.keyboard.press("Home");await expect.poll(async()=>(await state(page)).hash).toBe(first.hash);
      const beforeBox=await output.boundingBox();const viewport=welcome.locator(".wasmos-welcome-viewport");
      if(width<600){
        const box=await viewport.boundingBox();if(!box)throw Error("Missing reading viewport");
        const cdp=await page.context().newCDPSession(page);const x=box.x+box.width*.8,y=box.y+box.height-15;
        await cdp.send("Input.dispatchTouchEvent",{type:"touchStart",touchPoints:[{x,y}]});
        for(let i=1;i<=12;i++){await cdp.send("Input.dispatchTouchEvent",{type:"touchMove",touchPoints:[{x,y:y-i*14}]});await page.waitForTimeout(16);}
        await cdp.send("Input.dispatchTouchEvent",{type:"touchEnd",touchPoints:[]});
      }
      expect((await state(page)).hash).toBe(first.hash);expect((await output.boundingBox())!.y).toBe(beforeBox!.y);
      await expect(output).toHaveAccessibleName("Welcome page count");
      await page.setViewportSize({width:width===360?320:360,height:500});
      await expect.poll(async()=>canvas.evaluate((c:HTMLCanvasElement)=>c.width===Math.round(c.parentElement!.clientWidth*devicePixelRatio)&&c.height===Math.round(c.parentElement!.clientHeight*devicePixelRatio))).toBe(true);
      const resized=await state(page);expect(resized.current).toBeGreaterThanOrEqual(1);expect(resized.current).toBeLessThanOrEqual(resized.total);
      // Final font metrics can repaginate again. Compare the label and metadata
      // from one browser snapshot, not a later label against a stale page total.
      expect(resized.label).toBe(`${resized.current} / ${resized.total}`);
      const rect=await output.boundingBox();expect(rect!.x).toBeGreaterThanOrEqual(0);expect(rect!.x+rect!.width).toBeLessThanOrEqual(width===360?320:360);
    });
  });
}
