/** Optional guest-authored information attached to a presented framebuffer. */
export interface FrameInfo {
  width?: number;
  height?: number;
  progress?: { current: number; total: number };
  /** Canonical OS body font size used for the presented frame, in backing pixels. */
  fontPx?: number;
}

export interface RenderFrame extends FrameInfo { width: number; height: number; commands: Uint8Array; }
