import { describe, expect, it } from "vitest";
import { decodeDisplayList, MAX_TEXT_BYTES } from "../src/compositor/render-protocol.js";
import { OSRenderer } from "../src/compositor/os-renderer.js";
class List {
  bytes: number[] = [87, 68, 82, 49];
  u8(v: number): this { this.bytes.push(v); return this; }
  u16(v: number): this { this.bytes.push(v & 255, v >>> 8 & 255); return this; }
  u32(v: number): this { this.bytes.push(v & 255, v >>> 8 & 255, v >>> 16 & 255, v >>> 24 & 255); return this; }
  color(): this { this.bytes.push(230, 235, 240, 255); return this; }
  text(value: string, role = 0): this { const b = new TextEncoder().encode(value); this.u8(3).u8(role).u32(5).u32(9).color().u32(b.length); this.bytes.push(...b); return this; }
  build(): Uint8Array { return new Uint8Array(this.bytes); }
}
describe("OS drawing contract", () => {
  it("decodes guest-authored Unicode text and signed shape coordinates", () => {
    const list = new List().u8(1).u32(-3).u32(10).u32(50).u32(20).color().text("Welcome →", 1);
    expect(decodeDisplayList(list.build())).toEqual([
      { kind: "fillRect", x: -3, y: 10, w: 50, h: 20, color: [230,235,240,255] },
      { kind: "text", role: 1, x: 5, y: 9, text: "Welcome →", color: [230,235,240,255] },
    ]);
  });
  it("rejects every truncated record boundary", () => {
    const bytes = new List().text("actual guest content").build();
    for (let n = 5; n < bytes.length; n++) expect(() => decodeDisplayList(bytes.subarray(0,n))).toThrow();
  });
  it("rejects unknown opcodes, private font roles, negative sizes and oversized text", () => {
    expect(() => decodeDisplayList(new List().u8(90).build())).toThrow(/Unknown/);
    expect(() => decodeDisplayList(new List().text("private", 2).build())).toThrow(/font role/);
    expect(() => decodeDisplayList(new List().u8(1).u32(0).u32(0).u32(-1).u32(4).color().build())).toThrow(/Negative/);
    expect(() => decodeDisplayList(new List().u8(3).u8(0).u32(0).u32(0).color().u32(MAX_TEXT_BYTES+1).build())).toThrow(/too large/);
  });
  it("validates exact bitmap byte lengths and UTF-8 before a frame is accepted", () => {
    const image = new List().u8(5).u32(0).u32(0).u32(2).u32(2).u32(4).u32(4).u32(15);
    expect(() => decodeDisplayList(image.build())).toThrow(/byte length/);
    const badText = new List().u8(3).u8(0).u32(0).u32(0).color().u32(1).u8(255);
    expect(() => decodeDisplayList(badText.build())).toThrow();
  });
  it("does not resize or touch a canvas for a malformed frame", () => {
    const canvas = { width: 80, height: 60 };
    const context = { canvas } as unknown as CanvasRenderingContext2D;
    const fonts = { family: "test", metrics: () => ({ role: 0 as const, fontPx: 14, advance: 8, lineHeight: 20, ascent: 15 }), cssFont: () => "14px test" };
    const renderer = new OSRenderer(fonts);
    expect(() => renderer.render(context, 900, 700, 14, new List().u8(255).build())).toThrow();
    expect(canvas).toEqual({ width: 80, height: 60 });
  });
});
