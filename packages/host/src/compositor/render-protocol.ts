/** Versioned GPU display lists. Decode fully before painting so a malformed
 * app frame cannot partly replace its last valid frame. All scalar values are LE. */
import type { FontRole } from "./os-fonts.js";
export const MAX_DRAW_BYTES = 16 * 1024 * 1024;
export const MAX_DRAW_COMMANDS = 16_384;
export const MAX_TEXT_BYTES = 65_536;
export type RGBA = readonly [number, number, number, number];
export type DrawCommand =
  | { kind: "clear"; color: RGBA }
  | { kind: "fillRect"; x: number; y: number; w: number; h: number; color: RGBA }
  | { kind: "strokeRect"; x: number; y: number; w: number; h: number; lineWidth: number; color: RGBA }
  | { kind: "text"; role: FontRole; x: number; y: number; color: RGBA; text: string }
  | { kind: "line"; x: number; y: number; x2: number; y2: number; lineWidth: number; color: RGBA }
  | { kind: "image"; x: number; y: number; srcW: number; srcH: number; dstW: number; dstH: number; pixels: Uint8Array };
export function decodeDisplayList(bytes: Uint8Array): DrawCommand[] {
  if (bytes.byteLength < 4 || bytes.byteLength > MAX_DRAW_BYTES || bytes[0] !== 87 || bytes[1] !== 68 || bytes[2] !== 82 || bytes[3] !== 49) {
    throw new Error("Invalid OS display-list header or size");
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let cursor = 4;
  const need = (n: number) => { if (n < 0 || cursor + n > bytes.length) throw new Error("Truncated OS display list"); };
  const u8 = () => { need(1); return view.getUint8(cursor++); };
  const u16 = () => { need(2); const v = view.getUint16(cursor, true); cursor += 2; return v; };
  const u32 = () => { need(4); const v = view.getUint32(cursor, true); cursor += 4; return v; };
  const i32 = () => { need(4); const v = view.getInt32(cursor, true); cursor += 4; return v; };
  const color = (): RGBA => [u8(), u8(), u8(), u8()];
  const size = () => { const w = i32(), h = i32(); if (w < 0 || h < 0) throw new Error("Negative draw size"); return { w, h }; };
  const lineWidth = () => { const n = u16(); if (n < 1 || n > 256) throw new Error("Invalid line width"); return n; };
  const dimension = () => { const n = u32(); if (n < 1 || n > 4096) throw new Error("Invalid image dimension"); return n; };
  const decoder = new TextDecoder("utf-8", { fatal: true });
  const commands: DrawCommand[] = [];
  while (cursor < bytes.length) {
    if (commands.length >= MAX_DRAW_COMMANDS) throw new Error("Too many draw commands");
    switch (u8()) {
      case 0: commands.push({ kind: "clear", color: color() }); break;
      case 1: { const x = i32(), y = i32(), s = size(); commands.push({ kind: "fillRect", x, y, ...s, color: color() }); break; }
      case 2: { const x = i32(), y = i32(), s = size(), width = lineWidth(); commands.push({ kind: "strokeRect", x, y, ...s, lineWidth: width, color: color() }); break; }
      case 3: {
        const role = u8(); if (role !== 0 && role !== 1) throw new Error("Unknown OS font role");
        const x = i32(), y = i32(), ink = color(), length = u32();
        if (length > MAX_TEXT_BYTES) throw new Error("Draw text is too large");
        need(length); const text = decoder.decode(bytes.subarray(cursor, cursor + length)); cursor += length;
        commands.push({ kind: "text", role, x, y, color: ink, text }); break;
      }
      case 4: {
        const x = i32(), y = i32(), x2 = i32(), y2 = i32(), width = lineWidth();
        commands.push({ kind: "line", x, y, x2, y2, lineWidth: width, color: color() }); break;
      }
      case 5: {
        const x = i32(), y = i32(), srcW = dimension(), srcH = dimension(), dstW = dimension(), dstH = dimension(), length = u32();
        if (length !== srcW * srcH * 4) throw new Error("Image byte length does not match dimensions");
        need(length); const pixels = bytes.subarray(cursor, cursor + length); cursor += length;
        commands.push({ kind: "image", x, y, srcW, srcH, dstW, dstH, pixels }); break;
      }
      default: throw new Error("Unknown OS draw command");
    }
  }
  return commands;
}
