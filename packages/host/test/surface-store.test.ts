import { describe, expect, it } from "vitest";
import { SurfaceStore } from "../src/worker/surface-store.js";
import { ERRNO } from "../src/ring/protocol.js";
import { surfaceTypography, windowFontPx } from "../src/compositor/typography.js";
const clear = new Uint8Array([87,68,82,49,0,1,2,3,255]);
describe("owned surface resize and central rendering",()=>{
  it("keeps the same owned ID on bitmap resize and leaves legacy presents valid",()=>{
    const emitted:Array<Record<string,unknown>>=[];const store=new SurfaceStore(e=>emitted.push(e),7);
    store.create(4,2,2);
    expect(store.present(4,new Uint8Array(16))).toBe(ERRNO.SUCCESS);
    expect(store.present(4,new Uint8Array(24),{width:3,height:2})).toBe(ERRNO.SUCCESS);
    expect(emitted.filter(e=>e.type==="surface").map(e=>e.surfaceId)).toEqual([4,4]);
    expect(store.present(5,new Uint8Array(24))).toBe(ERRNO.NOTCAPABLE);
    expect(store.present(4,new Uint8Array(16),{width:3,height:2})).toBe(ERRNO.INVAL);
  });
  it("validates entire owned draw lists before emitting and never allocates a resize SAB",()=>{
    const emitted:Array<Record<string,unknown>>=[];const store=new SurfaceStore(e=>emitted.push(e),7);store.create(4,2,2);
    expect(store.render(5,clear,{width:600,height:400,fontPx:14})).toBe(ERRNO.NOTCAPABLE);
    expect(store.render(4,new Uint8Array([87,68,82,49,255]),{width:600,height:400,fontPx:14})).toBe(ERRNO.INVAL);
    expect(emitted).toHaveLength(1);
    for(const width of [360,600,900])expect(store.render(4,clear,{width,height:400,fontPx:14,progress:{current:1,total:2}})).toBe(ERRNO.SUCCESS);
    expect(emitted.filter(e=>e.type==="surface")).toHaveLength(1);
    expect(emitted.filter(e=>e.type==="render").map(e=>e.surfaceId)).toEqual([4,4,4]);
    expect(store.render(4,clear,{width:4097,height:400,fontPx:14})).toBe(ERRNO.INVAL);
  });
});
describe("shared per-window typography",()=>{
  it("responds to both window width and short height with a readable floor",()=>{
    expect(windowFontPx(360,400)).toBe(13);expect(windowFontPx(600,400)).toBe(14);expect(windowFontPx(900,400)).toBe(16);
    expect(windowFontPx(1280,800)).toBe(18);expect(windowFontPx(900,120)).toBe(13);expect(windowFontPx(100,40)).toBe(12);
  });
  it("uses one effective DPR when a large display reaches the backing dimension limit",()=>{
    for(const [w,h] of [[2560,1440],[3000,800],[900,600]] as const){
      const m=surfaceTypography(w,h,3);expect(m.dpr).toBeLessThanOrEqual(2);expect(m.width).toBeLessThanOrEqual(4096);expect(m.height).toBeLessThanOrEqual(4096);
      expect(Math.abs(m.width/w-m.height/h)).toBeLessThan(0.002);expect(Math.abs(m.fontPx/m.dpr-windowFontPx(w,h))).toBeLessThan(0.7);
    }
  });
});
