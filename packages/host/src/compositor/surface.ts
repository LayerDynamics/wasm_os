/**
 * Surface manager (L3 / desktop compositor) — presents process-owned framebuffers.
 *
 * A process requests a surface (`win_surface`); the host process worker allocates
 * a `width*height*4` RGBA `SharedArrayBuffer` and the kworker relays it here. We
 * open a canvas window and, on each present signal, blit the shared framebuffer
 * to the `<canvas>` on the next animation frame (coalesced, so a flood of presents
 * costs at most one blit per frame). Pixels never traverse the kernel ring.
 */
import { OSRenderer } from "./os-renderer.js";
import { osFonts } from "./os-fonts.js";
import type { FrameInfo, RenderFrame } from "../surface-frame.js";
import type { Compositor } from "./compositor.js";
import type { Win } from "./window.js";
import type { SurfaceInfo } from "../boot.js";

interface ManagedSurface {
  ownerPid: number;
  win: Win;
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
  image: ImageData;
  view: Uint8Array;
  dirty: boolean;
  frame?: FrameInfo;
}

export class SurfaceManager {
  private surfaces = new Map<number, ManagedSurface>();
  /** surface_id -> the window id, so a window close can drop the surface. */
  private byWindow = new Map<number, number>();
  private rafScheduled = false;
  private renderer = new OSRenderer(osFonts);

  constructor(
    private compositor: Compositor,
    /** Bind pointer input on a new canvas to its owning process (brokered input). */
    private bindInput: (canvas: HTMLCanvasElement, ownerPid: number) => void = () => {},
    /** Title for a process-owned window, by owning pid (overridden in launcher and window lifecycle). */
    private titleFor: (pid: number, processName?: string) => string = (pid) => `App (pid ${pid})`,
    /** Whether a process-owned window should open centered (e.g. the Welcome guide). */
    private centeredFor: (pid: number) => boolean = () => false,
    /** Extra content height reserved below the canvas for host-provided controls. */
    private extraContentHeightFor: (pid: number) => number = () => 0,
    /** Add host controls to a process window after its canvas has been mounted. */
    private decorate: (win: Win, canvas: HTMLCanvasElement, ownerPid: number) => void = () => {},
    /** Called after the shared framebuffer has been copied to the visible canvas. */
    private onBlit: (pid: number, canvas: HTMLCanvasElement, frame?: FrameInfo) => void = () => {},
  ) {}

  /** A process created a surface: open its canvas window and bind the framebuffer. */
  onSurface(info: SurfaceInfo): void {
    const existing = this.surfaces.get(info.surfaceId);
    if (existing) {
      if (existing.ownerPid !== info.pid) return;
      existing.canvas.width = info.width;
      existing.canvas.height = info.height;
      existing.image = existing.ctx.createImageData(info.width, info.height);
      existing.view = new Uint8Array(info.sab);
      existing.dirty = false;
      return;
    }
    const win = this.compositor.open({
      title: this.titleFor(info.pid, info.name),
      width: info.width + 2,
      height: info.height + 30 + this.extraContentHeightFor(info.pid), // + titlebar + host controls
      ownerPid: info.pid,
      surface: "canvas",
      centered: this.centeredFor(info.pid),
    });
    const canvas = document.createElement("canvas");
    canvas.width = info.width;
    canvas.height = info.height;
    const viewport = document.createElement("div");
    viewport.className = "wasmos-surface-viewport";
    viewport.appendChild(canvas);
    win.content.appendChild(viewport);
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("2d canvas context unavailable");
    const image = ctx.createImageData(info.width, info.height);
    this.surfaces.set(info.surfaceId, {
      ownerPid: info.pid,
      win,
      canvas,
      ctx,
      image,
      view: new Uint8Array(info.sab),
      dirty: false,
    });
    this.decorate(win, canvas, info.pid);
    this.byWindow.set(win.id, info.surfaceId);
    // Route this canvas's pointer input to the owning process (brokered input, FR-25).
    this.bindInput(canvas, info.pid);
  }

  onRender(surfaceId:number,frame:RenderFrame):void {
    const surface=this.surfaces.get(surfaceId);if(!surface)return;
    const stats=this.renderer.render(surface.ctx,frame.width,frame.height,frame.fontPx!,frame.commands);
    surface.dirty=false;
    surface.canvas.style.width="100%";surface.canvas.style.height="100%";surface.canvas.style.imageRendering="auto";
    surface.canvas.dataset.surfaceId=String(surfaceId);
    surface.canvas.dataset.fontPx=String(stats.fontPx);
    surface.canvas.dataset.renderer="os";surface.canvas.dataset.fontFamily=stats.fontFamily;
    surface.canvas.dataset.textCommands=String(stats.textCommands);
    surface.canvas.dataset.fontLoadCount=String(osFonts.loadCount);
    this.onBlit(surface.ownerPid,surface.canvas,frame);
  }

  /** A process published a frame: schedule a blit. */
  onPresent(surfaceId: number, frame?: FrameInfo): void {
    const s = this.surfaces.get(surfaceId);
    if (!s) return;
    s.frame = frame;
    s.dirty = true;
    if (frame?.fontPx) {
      s.canvas.style.width = "100%";
      s.canvas.style.height = "100%";
      s.canvas.style.imageRendering = "auto";
      s.canvas.dataset.fontPx = String(frame.fontPx);
      s.canvas.dataset.surfaceId = String(surfaceId);
    }
    this.scheduleBlit();
  }

  /** Drop the surface backing a closed window (launcher and window lifecycle owner reaping). */
  closeByWindow(windowId: number): number | undefined {
    const surfaceId = this.byWindow.get(windowId);
    if (surfaceId === undefined) return undefined;
    this.byWindow.delete(windowId);
    this.surfaces.delete(surfaceId);
    return surfaceId;
  }

  /** The owning pid of a surface's window (brokered input routes input to it). */
  ownerOfWindow(windowId: number): number | undefined {
    const surfaceId = this.byWindow.get(windowId);
    if (surfaceId === undefined) return undefined;
    return this.surfaces.get(surfaceId)?.win.ownerPid;
  }

  private scheduleBlit(): void {
    if (this.rafScheduled) return;
    this.rafScheduled = true;
    requestAnimationFrame(() => {
      this.rafScheduled = false;
      for (const s of this.surfaces.values()) {
        if (!s.dirty) continue;
        s.dirty = false;
        // RGBA bytes from the shared framebuffer → the canvas backing store.
        s.image.data.set(s.view);
        s.ctx.putImageData(s.image, 0, 0);
        this.onBlit(s.ownerPid, s.canvas, s.frame);
      }
    });
  }
}
