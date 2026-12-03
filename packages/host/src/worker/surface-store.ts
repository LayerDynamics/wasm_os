import { decodeDisplayList } from "../compositor/render-protocol.js";
import type { FrameInfo } from "../surface-frame.js";
import { ERRNO } from "../ring/protocol.js";

/** Process-local ownership and resizable backing buffers. A resize never creates
 * a new kernel surface ID or a second compositor window. */
export class SurfaceStore {
  private owned = new Map<number, { width: number; height: number; pixels: Uint8Array }>();
  constructor(private emit: (message: Record<string, unknown>) => void, private pid: number) {}
  create(surfaceId: number, width: number, height: number): void {
    const pixels = new Uint8Array(new SharedArrayBuffer(width * height * 4));
    this.owned.set(surfaceId, { width, height, pixels });
    this.emit({ type: "surface", pid: this.pid, surfaceId, width, height, sab: pixels.buffer });
  }
  render(surfaceId: number, commands: Uint8Array, info: FrameInfo): number {
    if (!this.owned.has(surfaceId)) return ERRNO.NOTCAPABLE;
    const {width,height,fontPx}=info;
    if (!Number.isInteger(width)||!Number.isInteger(height)||!width||!height||width<1||height<1||width>4096||height>4096||!fontPx||fontPx<8||fontPx>96) return ERRNO.INVAL;
    try {decodeDisplayList(commands);} catch {return ERRNO.INVAL;}
    this.emit({type:"render",pid:this.pid,surfaceId,frame:{...info,width,height,commands:commands.slice()}});
    return ERRNO.SUCCESS;
  }
  present(surfaceId: number, src: Uint8Array, info: FrameInfo = {}): number {
    let surface = this.owned.get(surfaceId);
    if (!surface) return ERRNO.NOTCAPABLE;
    const width = info.width ?? surface.width;
    const height = info.height ?? surface.height;
    if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1 || width > 4096 || height > 4096 || src.length !== width * height * 4) return ERRNO.INVAL;
    if (width !== surface.width || height !== surface.height) {
      this.create(surfaceId, width, height);
      surface = this.owned.get(surfaceId)!;
    }
    surface.pixels.set(src);
    const progress = info.progress && info.progress.current >= 1 && info.progress.current <= info.progress.total
      ? info.progress : undefined;
    this.emit({ type: "present", pid: this.pid, surfaceId, frame: { width, height, progress, fontPx: info.fontPx } });
    return ERRNO.SUCCESS;
  }
}
