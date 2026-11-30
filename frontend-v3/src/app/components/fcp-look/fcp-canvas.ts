// Canvas drawing for the Final Cut look (see fcp-look.ts), ported from ContentStudio's timeline
// renderer: the rounded clip body with its top highlight and border, the waveform as a min/max
// envelope inside it, and text cut to fit with an ellipsis. Used by the Cut Room's renderer and
// by Scout's waveform. Pure functions over the context they are handed.

import { CLIP_RADIUS, CLIP_SHINE_H, FCP_LABEL_FONT, FCP_ORANGE, clipBody, clipBorder } from './fcp-look';
import { VideoWaveform, WaveSpan } from './video-waveform';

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
 * How far from the centre line a sample reaches, as a fraction of the half-height: decibels, the
 * loudest WAVE_DB_RANGE dB of them, the way Final Cut draws sound. Full scale fills it, -24 dB
 * reaches half way, anything under -48 dB lies on the line. On a linear scale the start of a
 * quiet word or a breath is a few pixels; in decibels it shows. Signs are kept, so a deep zoom
 * still shows each swing of the wave above and below the line.
 */
export const WAVE_DB_RANGE = 48;
export function waveReach(v: number): number {
  const a = Math.abs(v);
  if (!(a > 0)) return 0;
  const r = 1 + (20 * Math.log10(Math.min(1, a))) / WAVE_DB_RANGE;
  return r <= 0 ? 0 : v < 0 ? -r : r;
}

/**
 * The waveform of the source span `span` (seconds), drawn from x0 to x1 (CSS px, either may be
 * off the canvas) as a min/max envelope centred in [top, top + h]: one column per device pixel
 * of [0, W], each the min and max of the sound under it. Silence is a hairline; where there is
 * no sound (past its ends) nothing is drawn. While the waveform is still arriving a thin centre
 * line stands in for what hasn't. A failed waveform draws nothing (the caller says why).
 */
export function drawWaveEnvelope(ctx: CanvasRenderingContext2D, wave: VideoWaveform | null, span: WaveSpan,
                                 x0: number, x1: number, top: number, h: number, W: number,
                                 color: string, alpha: number): void {
  const mid = top + h / 2;
  const amp = (h / 2) * 0.9;
  const vx0 = Math.max(0, x0);
  const vx1 = Math.min(W, x1);
  if (!(vx1 > vx0) || !(x1 > x0) || !(span.out > span.in)) return;
  if (wave?.state.kind === 'failed') return;

  if (!wave || wave.state.kind === 'loading') {
    ctx.strokeStyle = color;
    ctx.globalAlpha = 0.4;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(vx0, mid + 0.5);
    ctx.lineTo(vx1, mid + 0.5);
    ctx.stroke();
    ctx.globalAlpha = 1;
  }
  if (!wave) return;

  const dpr = ctx.getTransform().a || 1;
  const n = Math.max(1, Math.round((vx1 - vx0) * dpr));
  const secPerPx = (span.out - span.in) / (x1 - x0);
  const t0 = span.in + (vx0 - x0) * secPerPx;
  const t1 = span.in + (vx1 - x0) * secPerPx;
  const cols = wave.columns(t0, t1, n);
  if (!cols) return;

  const colW = (vx1 - vx0) / n;
  const hair = 1 / dpr;
  const yTop = new Float32Array(n), yBot = new Float32Array(n);
  for (let j = 0; j < n; j++) {
    if (Number.isNaN(cols.max[j])) continue;
    let a = mid - waveReach(cols.max[j]) * amp;
    let b = mid - waveReach(cols.min[j]) * amp;
    if (b - a < hair) { const c = (a + b) / 2; a = c - hair / 2; b = c + hair / 2; }
    yTop[j] = a;
    yBot[j] = b;
  }
  ctx.fillStyle = color;
  ctx.globalAlpha = alpha;
  ctx.beginPath();
  // One closed shape per stretch of columns that have sound.
  for (let j = 0; j < n;) {
    if (Number.isNaN(cols.max[j])) { j++; continue; }
    let e = j;
    while (e + 1 < n && !Number.isNaN(cols.max[e + 1])) e++;
    ctx.moveTo(vx0 + j * colW, yTop[j]);
    for (let c = j; c <= e; c++) ctx.lineTo(vx0 + (c + 0.5) * colW, yTop[c]);
    ctx.lineTo(vx0 + (e + 1) * colW, yTop[e]);
    ctx.lineTo(vx0 + (e + 1) * colW, yBot[e]);
    for (let c = e; c >= j; c--) ctx.lineTo(vx0 + (c + 0.5) * colW, yBot[c]);
    ctx.lineTo(vx0 + j * colW, yBot[j]);
    ctx.closePath();
    j = e + 1;
  }
  ctx.fill();
  ctx.globalAlpha = 1;
}

/** Why there is no waveform, in the middle of the part of [x0, x1] on the canvas. */
export function drawWaveMessage(ctx: CanvasRenderingContext2D, text: string,
                                x0: number, x1: number, top: number, h: number, W: number, color: string): void {
  const vx0 = Math.max(0, x0) + 6;
  const vx1 = Math.min(W, x1) - 6;
  if (vx1 - vx0 < 24 || h < 10) return;
  ctx.save();
  ctx.font = FCP_LABEL_FONT;
  ctx.fillStyle = color;
  ctx.globalAlpha = 0.85;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(ellipsize(ctx, text, vx1 - vx0), (vx0 + vx1) / 2, top + h / 2);
  ctx.restore();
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
