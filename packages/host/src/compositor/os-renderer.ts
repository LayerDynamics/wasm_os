/** The compositor's text/shape renderer. Every migrated guest submits the same
 * display list to this service; it cannot select a private font implementation. */
import { osFonts, type OSFontRegistry } from "./os-fonts.js";
import { decodeDisplayList, type RGBA } from "./render-protocol.js";
const cssColor = (c: RGBA) => `rgba(${c[0]}, ${c[1]}, ${c[2]}, ${c[3] / 255})`;
export interface RenderStats { commands: number; textCommands: number; fontFamily: string; fontPx: number }
export class OSRenderer {
  private bitmap?: HTMLCanvasElement;
  constructor(private readonly fonts: Pick<OSFontRegistry, "metrics" | "cssFont" | "family"> = osFonts) {}
  render(ctx: CanvasRenderingContext2D, width: number, height: number, bodyFontPx: number, bytes: Uint8Array): RenderStats {
    if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1 || width > 4096 || height > 4096) {
      throw new Error("Invalid OS render surface size");
    }
    const commands = decodeDisplayList(bytes);
    this.fonts.metrics(bodyFontPx, 0); // Reject invalid font state before painting.
    if (ctx.canvas.width !== width) ctx.canvas.width = width;
    if (ctx.canvas.height !== height) ctx.canvas.height = height;
    let textCommands = 0;
    ctx.save();
    try {
      ctx.resetTransform();
      ctx.globalAlpha = 1;
      ctx.globalCompositeOperation = "source-over";
      ctx.beginPath(); ctx.rect(0, 0, width, height); ctx.clip();
      for (const command of commands) {
        if (command.kind === "clear") {
          ctx.clearRect(0, 0, width, height); ctx.fillStyle = cssColor(command.color); ctx.fillRect(0, 0, width, height);
        } else if (command.kind === "fillRect") {
          ctx.fillStyle = cssColor(command.color); ctx.fillRect(command.x, command.y, command.w, command.h);
        } else if (command.kind === "strokeRect") {
          ctx.strokeStyle = cssColor(command.color); ctx.lineWidth = command.lineWidth; ctx.strokeRect(command.x, command.y, command.w, command.h);
        } else if (command.kind === "line") {
          ctx.strokeStyle = cssColor(command.color); ctx.lineWidth = command.lineWidth;
          ctx.beginPath(); ctx.moveTo(command.x, command.y); ctx.lineTo(command.x2, command.y2); ctx.stroke();
        } else if (command.kind === "text") {
          const metrics = this.fonts.metrics(bodyFontPx, command.role);
          ctx.font = this.fonts.cssFont(bodyFontPx, command.role);
          ctx.fontKerning = "none"; ctx.textBaseline = "alphabetic"; ctx.textAlign = "left";
          ctx.fillStyle = cssColor(command.color);
          ctx.fillText(command.text, command.x, command.y + metrics.ascent);
          textCommands += 1;
        } else {
          this.bitmap ??= document.createElement("canvas");
          this.bitmap.width = command.srcW; this.bitmap.height = command.srcH;
          const bitmapContext = this.bitmap.getContext("2d");
          if (!bitmapContext) throw new Error("OS bitmap rendering requires a 2D context");
          bitmapContext.putImageData(new ImageData(new Uint8ClampedArray(command.pixels), command.srcW, command.srcH), 0, 0);
          ctx.imageSmoothingEnabled = false;
          ctx.drawImage(this.bitmap, command.x, command.y, command.dstW, command.dstH);
        }
      }
    } finally { ctx.restore(); }
    if ("dataset" in ctx.canvas) {
      const canvas = ctx.canvas as HTMLCanvasElement;
      canvas.dataset.osRenderer = "central";
      canvas.dataset.renderFontPx = String(bodyFontPx);
      canvas.dataset.osFontFamily = this.fonts.family;
    }
    return { commands: commands.length, textCommands, fontFamily: this.fonts.family, fontPx: bodyFontPx };
  }
}
