/** OS-owned font loading and metrics. Guests receive these metrics; they never
 * load or rasterize a font. DOM chrome and xterm use this same registered face. */
export const OS_FONT_FAMILY = "WASM OS UI";
export const OS_FONT_URL = "/assets/fonts/JetBrainsMono-Regular.ttf";
export type FontRole = 0 | 1;
export interface OSFontMetrics {
  readonly role: FontRole;
  readonly fontPx: number;
  readonly advance: number;
  readonly lineHeight: number;
  readonly ascent: number;
}
export class OSFontRegistry {
  readonly family: string = OS_FONT_FAMILY;
  private loading?: Promise<void>;
  private context?: CanvasRenderingContext2D;
  private readonly cache = new Map<string, OSFontMetrics>();
  private loads = 0;
  get loadCount(): number { return this.loads; }
  ready(): Promise<void> {
    if (!this.loading) this.loading = this.load().catch((error: unknown) => { this.loading = undefined; throw error; });
    return this.loading;
  }
  private async load(): Promise<void> {
    const face = new FontFace(this.family, `url("${OS_FONT_URL}")`, { style: "normal", weight: "400" });
    await face.load();
    document.fonts.add(face);
    const context = document.createElement("canvas").getContext("2d");
    if (!context) throw new Error("OS font measurement requires a 2D canvas");
    this.context = context;
    this.loads += 1;
  }
  cssFont(bodyFontPx: number, role: FontRole = 0): string {
    const size = this.roleSize(bodyFontPx, role);
    return `${role === 1 ? 600 : 400} ${size}px "${this.family}"`;
  }
  private roleSize(bodyFontPx: number, role: FontRole): number {
    if (!Number.isFinite(bodyFontPx) || bodyFontPx < 8 || bodyFontPx > 96 || (role !== 0 && role !== 1)) {
      throw new Error("Invalid OS font size or role");
    }
    return role === 1 ? Math.round(bodyFontPx * 1.25) : bodyFontPx;
  }
  metrics(bodyFontPx: number, role: FontRole = 0): OSFontMetrics {
    const fontPx = this.roleSize(bodyFontPx, role);
    const key = `${bodyFontPx}:${role}`;
    const cached = this.cache.get(key);
    if (cached) return cached;
    const context = this.context;
    if (!context) throw new Error("OS fonts must be ready before layout");
    context.font = this.cssFont(bodyFontPx, role);
    context.fontKerning = "none";
    const measured = context.measureText("Mg");
    const advance = Math.round(context.measureText("M").width * 64) / 64;
    const fontAscent = Math.ceil(measured.fontBoundingBoxAscent ?? measured.actualBoundingBoxAscent);
    const descent = Math.ceil(measured.fontBoundingBoxDescent ?? measured.actualBoundingBoxDescent);
    const lineHeight = Math.ceil(Math.max(fontPx * 1.4, fontAscent + descent));
    const ascent = fontAscent + Math.floor((lineHeight - fontAscent - descent) / 2);
    const result = Object.freeze({ role, fontPx, advance, lineHeight, ascent });
    this.cache.set(key, result);
    return result;
  }
}
export const osFonts = new OSFontRegistry();
