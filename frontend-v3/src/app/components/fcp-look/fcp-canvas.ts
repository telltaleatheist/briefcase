// Canvas drawing for the Final Cut look (see fcp-look.ts), ported from ContentStudio's timeline
// renderer: the rounded clip body with its top highlight and border, the waveform as a min/max
// envelope inside it, and text cut to fit with an ellipsis. Used by the Cut Room's renderer and
// by Scout's waveform. Pure functions over the context they are handed.

import { CLIP_RADIUS, CLIP_SHINE_H, FCP_ORANGE, clipBody, clipBorder } from './fcp-look';
import { Peaks } from './waveform-cache';

export function roundRectPath(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number): void {
  const rr = Math.max(0, Math.min(r, Math.abs(w) / 2, Math.abs(h) / 2));
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.arcTo(x + w, y, x + w, y + h, rr);
  ctx.arcTo(x + w, y + h, x, y + h, rr);
  ctx.arcTo(x, y + h, x, y, rr);
  ctx.arcTo(x, y, x + w, y, rr);
  ctx.closePath();
}

/**
 * A clip's body in `color` (darkened, see clipBody) with the subtle top highlight, and the
 * context left clipped to its rounded rect so what is drawn next stays inside it. The caller
 * brackets it with save/restore.
 */
export function fillClipBody(ctx: CanvasRenderingContext2D, x0: number, top: number, w: number, h: number, color: string): void {
  roundRectPath(ctx, x0, top, w, h, CLIP_RADIUS);
  ctx.fillStyle = clipBody(color);
  ctx.fill();
  ctx.clip();
  ctx.fillStyle = 'rgba(255,255,255,0.10)';
  ctx.fillRect(x0, top, w, Math.min(CLIP_SHINE_H, h / 2));
}

/** A clip's border: 1px of its colour, or 2px orange when selected. */
export function strokeClipBorder(ctx: CanvasRenderingContext2D, x0: number, top: number, w: number, h: number,
                                 color: string, selected: boolean): void {
  if (selected) {
    roundRectPath(ctx, x0 + 1, top + 1, w - 2, h - 2, CLIP_RADIUS);
    ctx.strokeStyle = FCP_ORANGE;
    ctx.lineWidth = 2;
  } else {
    roundRectPath(ctx, x0 + 0.5, top + 0.5, w - 1, h - 1, CLIP_RADIUS);
    ctx.strokeStyle = clipBorder(color);
    ctx.lineWidth = 1;
  }
  ctx.stroke();
}

/**
 * The waveform of a span drawn from x0 to x1 (CSS px, either may be off the canvas), as a min/max
 * envelope band centred in [top, top + h]. Only [0, W] is drawn. Without peaks yet (the waveform
 * is still loading) a thin centre line stands in, so the clip doesn't look empty.
 */
export function drawWaveEnvelope(ctx: CanvasRenderingContext2D, peaks: Peaks | null,
                                 x0: number, x1: number, top: number, h: number, W: number,
                                 color: string, alpha: number): void {
  const mid = top + h / 2;
  const amp = (h / 2) * 0.82;
  const drawX0 = Math.max(0, Math.floor(x0));
  const drawX1 = Math.min(W, Math.ceil(x1));
  const onScreenW = x1 - x0;

  if (!peaks) {
    ctx.strokeStyle = color;
    ctx.globalAlpha = 0.4;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(drawX0, mid + 0.5);
    ctx.lineTo(drawX1, mid + 0.5);
    ctx.stroke();
    ctx.globalAlpha = 1;
    return;
  }

  const n = peaks.min.length;
  if (n === 0 || !(onScreenW > 0)) return;
  ctx.fillStyle = color;
  ctx.globalAlpha = alpha;
  ctx.beginPath();
  let started = false;
  for (let x = drawX0; x <= drawX1; x++) {
    const frac = (x - x0) / onScreenW;
    if (frac < 0 || frac >= 1) continue;
    const bi = Math.min(n - 1, Math.max(0, Math.floor(frac * n)));
    const yTop = mid - peaks.max[bi] * amp;
    if (!started) { ctx.moveTo(x + 0.5, yTop); started = true; }
    else ctx.lineTo(x + 0.5, yTop);
  }
  for (let x = drawX1; x >= drawX0; x--) {
    const frac = (x - x0) / onScreenW;
    if (frac < 0 || frac >= 1) continue;
    const bi = Math.min(n - 1, Math.max(0, Math.floor(frac * n)));
    const yBot = mid - peaks.min[bi] * amp;
    ctx.lineTo(x + 0.5, yBot);
  }
  if (started) { ctx.closePath(); ctx.fill(); }
  ctx.globalAlpha = 1;
}

/** `text` cut to fit `maxW` px in the context's font, with an ellipsis when it was cut. */
export function ellipsize(ctx: CanvasRenderingContext2D, text: string, maxW: number): string {
  if (maxW <= 0) return '';
  if (ctx.measureText(text).width <= maxW) return text;
  const dots = '…';
  let lo = 0, hi = text.length;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (ctx.measureText(text.slice(0, mid).trimEnd() + dots).width <= maxW) lo = mid;
    else hi = mid - 1;
  }
  return lo > 0 ? text.slice(0, lo).trimEnd() + dots : '';
}
