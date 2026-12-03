/** Bound complete window chrome to the current workspace, including restored
 * desktop sessions on phones and viewports shortened by the software keyboard. */
export interface WindowGeometry { x: number; y: number; w: number; h: number }
export function fitWindow(g: WindowGeometry, ws: { w: number; h: number }): WindowGeometry {
  const maxW = Math.max(1, ws.w);
  const maxH = Math.max(1, ws.h);
  const w = Math.min(maxW, Math.max(160, g.w));
  const h = Math.min(maxH, Math.max(96, g.h));
  return { x: Math.max(0, Math.min(g.x, maxW - w)), y: Math.max(0, Math.min(g.y, maxH - h)), w, h };
}
