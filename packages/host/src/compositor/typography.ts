/** A single font policy for each window's usable CSS width. */
export function windowFontPx(cssWidth: number, cssHeight = Number.POSITIVE_INFINITY): number {
  return Math.round(Math.min(18, Math.max(12, Math.min(10 + Math.max(0, cssWidth) / 140, 10 + Math.max(0, cssHeight) / 40))));
}
export function surfaceTypography(cssWidth: number, cssHeight: number, deviceDpr: number) {
  const dpr = Math.max(1, Math.min(2, Number.isFinite(deviceDpr) ? deviceDpr : 1));
  // Apply the4096limit uniformly before deriving either dimension, so wide
  // displays never get distorted glyphs or a different horizontal/vertical DPR.
  const effectiveDpr = Math.min(dpr, 4096 / Math.max(1, cssWidth), 4096 / Math.max(1, cssHeight));
  const width = Math.max(1, Math.min(4096, Math.round(cssWidth * effectiveDpr)));
  const height = Math.max(1, Math.min(4096, Math.round(cssHeight * effectiveDpr)));
  return { width, height, fontPx: Math.max(8, Math.round(windowFontPx(cssWidth, cssHeight) * effectiveDpr)), dpr: effectiveDpr };
}
