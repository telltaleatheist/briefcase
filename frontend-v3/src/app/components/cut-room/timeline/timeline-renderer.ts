// Ported from ContentStudio's editor (components/editor/timeline/timeline-renderer.ts): the FCP
// canvas timeline — dark lanes, rounded clips with a top highlight and a 1px border, the label
// along the clip's top, the waveform as a min/max envelope inside it, the ruler, the stories
// ribbon under the ruler, the insertion seam of a drag, and the white playhead over everything.
//
// Adapted to the Cut Room: one clip lane (each clip is a piece of the source video with its
// audio, tinted by its category instead of FCP's fixed video violet / audio green), clips laid end
// to end in play order with a gap between files, footage trimmed in past the analysis box hatched,
// and the join control drawn at each seam inside a story.
//
// All canvas drawing for the timeline. No Angular, no DOM refs beyond the canvas it is handed,
// no component state — everything it draws comes from the TimelineScene it is given, and the
// only outside call it makes is the peaks lookup it was constructed with.

import { JoinKind } from '../cut-room-model';
import { chooseTickStep, formatRulerLabel } from './editor-format';
import { TimelineScene, SceneClip } from './timeline-scene';
import {
  RULER_H, RIBBON_H, CLIP_INSET_Y, CLIP_RADIUS, CLIP_LABEL_H, FILE_GAP_PX, MIN_WAVEFORM_PX, JOIN_W, JOIN_H,
} from './timeline-metrics';
import { Peaks, PeaksSpan } from './waveform-cache';

const ORANGE = '#ff6b35';

/** `a` mixed toward `b` by t (0 = a, 1 = b), both #rrggbb. */
export function mixHex(a: string, b: string, t: number): string {
  const pa = parseHex(a), pb = parseHex(b);
  const ch = (i: number) => Math.round(pa[i] + (pb[i] - pa[i]) * t).toString(16).padStart(2, '0');
  return `#${ch(0)}${ch(1)}${ch(2)}`;
}

function parseHex(hex: string): [number, number, number] {
  const m = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return [108, 117, 125]; // Scout's default category gray
  const h = m[1].length === 3 ? m[1].split('').map(c => c + c).join('') : m[1];
  return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
}

export class TimelineRenderer {
  constructor(
    /** Peaks for a clip's source span at its on-screen width, or null while there is no waveform. */
    private peaks: (span: PeaksSpan, onScreenW: number) => Peaks | null,
  ) {}

  private timeToX(scene: TimelineScene, t: number): number {
    return (t - scene.scrollOffset) * scene.pxPerSec;
  }

  draw(canvas: HTMLCanvasElement, scene: TimelineScene): void {
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    // Match backing store to CSS size (devicePixelRatio-aware), then work in CSS px.
    const cssW = canvas.clientWidth || 1000;
    const cssH = canvas.clientHeight || 200;
    const dpr = window.devicePixelRatio || 1;
    if (canvas.width !== Math.round(cssW * dpr) || canvas.height !== Math.round(cssH * dpr)) {
      canvas.width = Math.round(cssW * dpr);
      canvas.height = Math.round(cssH * dpr);
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const W = cssW, H = cssH;
    // App/timeline background.
    ctx.clearRect(0, 0, W, H);
    ctx.fillStyle = '#1b1b1e';
    ctx.fillRect(0, 0, W, H);

    // The clip lane's background (gaps read as dark track), with a faint separator.
    ctx.fillStyle = '#202024';
    ctx.fillRect(0, scene.laneTop, W, scene.laneHeight);
    ctx.strokeStyle = '#000';
    ctx.globalAlpha = 0.35;
    ctx.beginPath();
    ctx.moveTo(0, scene.laneTop + 0.5);
    ctx.lineTo(W, scene.laneTop + 0.5);
    ctx.stroke();
    ctx.globalAlpha = 1;

    if (!scene.clips.length) {
      ctx.fillStyle = '#8a8a90';
      ctx.font = '12px -apple-system, "Segoe UI", sans-serif';
      ctx.textBaseline = 'middle';
      ctx.textAlign = 'center';
      ctx.fillText('Drag highlights here from the left, or tick them in Scout.', W / 2, scene.laneTop + scene.laneHeight / 2);
      ctx.textAlign = 'start';
    }

    // Clips, then the joins on their seams (a join sits over both clips' edges).
    scene.clips.forEach((clip, i) => {
      const next = scene.clips[i + 1];
      let x0 = this.timeToX(scene, clip.start);
      let x1 = this.timeToX(scene, clip.end);
      if (x1 < 0 || x0 > W) return; // off-screen
      // A gap between pieces; a merged group's clips touch.
      if (clip.startsPiece && i > 0) x0 += FILE_GAP_PX / 2;
      if (next?.startsPiece) x1 -= FILE_GAP_PX / 2;
      if (x1 - x0 < 1) x1 = x0 + 1;
      this.drawClip(ctx, scene, clip, x0, x1, W);
    });
    scene.clips.forEach((clip, i) => {
      if (clip.joinBefore && i > 0) this.drawJoin(ctx, scene, clip.joinBefore, scene.clips[i - 1].color, clip.color, this.timeToX(scene, clip.start), W);
    });

    // Ruler last-but-one so clips never bleed over it.
    this.drawRuler(ctx, scene, W);

    // The ribbon in its band directly under the ruler: merged groups and files being edited.
    this.drawRibbon(ctx, scene, W);

    // Where an in-flight drag would land — under the playhead.
    this.drawMoveInsertion(ctx, scene, W, H);

    // Playhead over everything (ruler + tracks).
    this.drawPlayhead(ctx, scene, W, H);
  }

  private roundRectPath(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number): void {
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
   * One clip: its category colour, darkened, as the FCP clip body with the top highlight; the
   * label band along the top; the waveform of exactly the source it plays below that; hatching
   * over footage outside its analysis box; and a 1px border (2px orange when selected).
   */
  private drawClip(ctx: CanvasRenderingContext2D, scene: TimelineScene, clip: SceneClip,
                   x0: number, x1: number, W: number): void {
    const top = scene.laneTop + CLIP_INSET_Y;
    const h = scene.laneHeight - 2 * CLIP_INSET_Y;
    const w = x1 - x0;
    const body = mixHex(clip.color, '#1b1b1e', 0.42);

    ctx.save();
    if (clip.lifted) ctx.globalAlpha = 0.35;
    this.roundRectPath(ctx, x0, top, w, h, CLIP_RADIUS);
    ctx.fillStyle = body;
    ctx.fill();
    ctx.clip();
    // Subtle top highlight.
    ctx.fillStyle = 'rgba(255,255,255,0.10)';
    ctx.fillRect(x0, top, w, Math.min(10, h / 2));
    // The label band.
    ctx.fillStyle = 'rgba(0,0,0,0.22)';
    ctx.fillRect(x0, top, w, CLIP_LABEL_H);

    // Footage trimmed in past the analysis box: hatched, at its place in the clip.
    const pps = scene.pxPerSec;
    const addedIn = Math.max(0, Math.min(clip.boxStart, clip.out) - clip.in);
    const addedOut = Math.max(0, clip.out - Math.max(clip.boxEnd, clip.in));
    if (addedIn > 0) this.drawHatch(ctx, x0, top, Math.min(w, addedIn * pps), h);
    if (addedOut > 0) this.drawHatch(ctx, Math.max(x0, x1 - addedOut * pps), top, Math.min(w, addedOut * pps), h);

    // Waveform inside the clip, under the label band, clipped to its rounded rect.
    this.drawWaveInside(ctx, clip, x0, x1, top + CLIP_LABEL_H, h - CLIP_LABEL_H, W, mixHex(clip.color, '#ffffff', 0.45));
    ctx.restore();

    ctx.save();
    if (clip.lifted) ctx.globalAlpha = 0.35;
    if (clip.selected) {
      this.roundRectPath(ctx, x0 + 1, top + 1, w - 2, h - 2, CLIP_RADIUS);
      ctx.strokeStyle = ORANGE;
      ctx.lineWidth = 2;
    } else {
      this.roundRectPath(ctx, x0 + 0.5, top + 0.5, w - 1, h - 1, CLIP_RADIUS);
      ctx.strokeStyle = mixHex(clip.color, '#000000', 0.2);
      ctx.lineWidth = 1;
    }
    ctx.stroke();
    ctx.restore();

    this.drawClipLabel(ctx, clip.label, x0, top, w, h, '#f4f4f6', clip.lifted);

    // The side being trimmed (or under the pointer): a lit bar on that edge.
    const edge = scene.activeEdge;
    if (edge && edge.clipId === clip.id) {
      ctx.save();
      ctx.fillStyle = ORANGE;
      const ex = edge.side === 'in' ? x0 : x1 - 3;
      ctx.fillRect(ex, top, 3, h);
      ctx.restore();
    }
  }

  /** Diagonal hatching over [x, x+w]: footage outside the analysis box. */
  private drawHatch(ctx: CanvasRenderingContext2D, x: number, top: number, w: number, h: number): void {
    if (w <= 0.5) return;
    ctx.save();
    ctx.beginPath();
    ctx.rect(x, top, w, h);
    ctx.clip();
    ctx.fillStyle = 'rgba(0,0,0,0.18)';
    ctx.fillRect(x, top, w, h);
    ctx.strokeStyle = 'rgba(255,255,255,0.18)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    for (let sx = x - h; sx < x + w; sx += 7) {
      ctx.moveTo(sx, top + h);
      ctx.lineTo(sx + h, top);
    }
    ctx.stroke();
    ctx.restore();
  }

  /** The clip's text along its top, cut with an ellipsis where it doesn't fit. */
  private drawClipLabel(ctx: CanvasRenderingContext2D, label: string,
                        x0: number, top: number, w: number, h: number, color: string, faint: boolean): void {
    if (w < 22 || !label) return;
    ctx.save();
    this.roundRectPath(ctx, x0, top, w, h, CLIP_RADIUS);
    ctx.clip();
    ctx.fillStyle = color;
    ctx.font = '11px -apple-system, "Segoe UI", sans-serif';
    ctx.textBaseline = 'alphabetic';
    ctx.globalAlpha = faint ? 0.4 : 0.95;
    const lx = Math.max(x0, 0) + 6;
    ctx.fillText(ellipsize(ctx, label, x0 + w - lx - 6), lx, top + 13);
    ctx.restore();
  }

  /**
   * Draw a clip's waveform inside it as a min/max envelope band, of exactly the source it plays
   * (so trimming it longer shows more of the wave). Until the video's waveform has loaded a flat
   * placeholder line is drawn.
   */
  private drawWaveInside(ctx: CanvasRenderingContext2D, clip: SceneClip,
                         x0: number, x1: number, top: number, h: number, W: number, color: string): void {
    const mid = top + h / 2;
    const amp = (h / 2) * 0.82;
    const drawX0 = Math.max(0, Math.floor(x0));
    const drawX1 = Math.min(W, Math.ceil(x1));
    const onScreenW = x1 - x0;

    // Too narrow for a visible waveform: plain fill only.
    if (onScreenW < MIN_WAVEFORM_PX) return;

    const peaks = this.peaks({ in: clip.in, out: clip.out }, onScreenW);
    if (!peaks) {
      // Placeholder: a thin center line so the clip doesn't look empty.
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
    if (n === 0) return;
    ctx.fillStyle = color;
    ctx.globalAlpha = clip.lifted ? 0.3 : 0.9;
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

  /**
   * The join control on a seam inside a story: a small pill showing how the two clips meet.
   * Fade to black dips through black, a cut is a hard line, a crossfade blends the two colours.
   */
  private drawJoin(ctx: CanvasRenderingContext2D, scene: TimelineScene, kind: JoinKind,
                   fromColor: string, toColor: string, x: number, W: number): void {
    if (x < -JOIN_W || x > W + JOIN_W) return;
    const y = scene.laneTop + scene.laneHeight / 2 - JOIN_H / 2 + CLIP_LABEL_H / 2;
    const x0 = x - JOIN_W / 2;
    ctx.save();
    this.roundRectPath(ctx, x0, y, JOIN_W, JOIN_H, 4);
    if (kind === 'fade') {
      const g = ctx.createLinearGradient(0, y, 0, y + JOIN_H);
      g.addColorStop(0, fromColor);
      g.addColorStop(0.35, '#000000');
      g.addColorStop(0.65, '#000000');
      g.addColorStop(1, toColor);
      ctx.fillStyle = g;
    } else if (kind === 'crossfade') {
      const g = ctx.createLinearGradient(x0, 0, x0 + JOIN_W, 0);
      g.addColorStop(0, fromColor);
      g.addColorStop(1, toColor);
      ctx.fillStyle = g;
    } else {
      ctx.fillStyle = '#141416';
    }
    ctx.fill();
    ctx.strokeStyle = 'rgba(255,255,255,0.7)';
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.clip();
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    if (kind === 'cut') {
      ctx.moveTo(x, y + 5);
      ctx.lineTo(x, y + JOIN_H - 5);
    } else if (kind === 'crossfade') {
      ctx.moveTo(x0 + 3, y + 8);
      ctx.lineTo(x0 + JOIN_W - 3, y + JOIN_H - 8);
      ctx.moveTo(x0 + JOIN_W - 3, y + 8);
      ctx.lineTo(x0 + 3, y + JOIN_H - 8);
    }
    ctx.stroke();
    ctx.restore();
  }

  private drawRuler(ctx: CanvasRenderingContext2D, scene: TimelineScene, W: number): void {
    ctx.fillStyle = '#2a2a2d';
    ctx.fillRect(0, 0, W, RULER_H);
    ctx.strokeStyle = '#000';
    ctx.globalAlpha = 0.5;
    ctx.beginPath();
    ctx.moveTo(0, RULER_H + 0.5);
    ctx.lineTo(W, RULER_H + 0.5);
    ctx.stroke();
    ctx.globalAlpha = 1;

    const step = chooseTickStep(scene.pxPerSec);
    const first = Math.max(0, Math.ceil(scene.scrollOffset / step) * step);
    ctx.strokeStyle = '#4a4a50';
    ctx.fillStyle = '#8a8a90';
    ctx.font = '10px -apple-system, "Segoe UI", sans-serif';
    ctx.textBaseline = 'alphabetic';
    for (let t = first; ; t += step) {
      const x = this.timeToX(scene, t);
      if (x > W) break;
      if (x < 0) continue;
      ctx.beginPath();
      ctx.moveTo(x + 0.5, RULER_H - 8);
      ctx.lineTo(x + 0.5, RULER_H);
      ctx.stroke();
      ctx.fillText(formatRulerLabel(t), x + 4, RULER_H - 10);
    }
  }

  /**
   * Draw the ribbon in its band directly under the ruler: each merged group as one orange block
   * over its clips, carrying its name, and each piece back from a file as "Editing File N" (a
   * loose clip's block outlined rather than filled). The piece under the playhead is outlined
   * white.
   */
  private drawRibbon(ctx: CanvasRenderingContext2D, scene: TimelineScene, W: number): void {
    const top = RULER_H;
    const h = RIBBON_H;
    // Band background + bottom hairline separating it from the tracks.
    ctx.fillStyle = '#161618';
    ctx.fillRect(0, top, W, h);
    ctx.strokeStyle = '#000';
    ctx.globalAlpha = 0.5;
    ctx.beginPath();
    ctx.moveTo(0, top + h + 0.5);
    ctx.lineTo(W, top + h + 0.5);
    ctx.stroke();
    ctx.globalAlpha = 1;

    const by = top + 2;
    const bh = h - 4;
    for (const s of scene.ribbon) {
      if (s.storyId && s.storyId === scene.renamingStoryId) continue; // the name input sits there
      const x0 = this.timeToX(scene, s.start) + FILE_GAP_PX / 2;
      const x1 = this.timeToX(scene, s.end) - FILE_GAP_PX / 2;
      if (x1 <= x0) continue;
      if (x1 < 0 || x0 > W) continue;              // off-screen
      const bx0 = Math.max(0, x0);
      const bx1 = Math.min(W, x1);
      const bw = bx1 - bx0;
      if (bw <= 0.5) continue;                     // collapsed at this zoom
      ctx.save();
      this.roundRectPath(ctx, bx0, by, bw, bh, 3);
      const filled = !!s.storyId;
      if (filled) {
        ctx.fillStyle = ORANGE;
        ctx.globalAlpha = s.focused ? 1 : 0.72;
        ctx.fill();
        ctx.globalAlpha = 1;
      } else {
        ctx.fillStyle = 'rgba(255, 107, 53, 0.14)';
        ctx.fill();
      }
      ctx.strokeStyle = s.focused ? '#ffffff' : ORANGE;
      ctx.lineWidth = s.focused || !filled ? 1.5 : 0;
      if (ctx.lineWidth) ctx.stroke();
      if (bw > 22 && s.label) {
        ctx.clip();
        ctx.fillStyle = filled ? '#1a0e08' : '#ff9a6e';
        ctx.font = '600 10.5px -apple-system, "Segoe UI", sans-serif';
        ctx.textBaseline = 'middle';
        ctx.fillText(ellipsize(ctx, s.label, bw - 10), bx0 + 5, by + bh / 2 + 0.5);
      }
      ctx.restore();
    }
  }

  /**
   * An in-flight drag (from the bin, or a clip moved along the timeline): a hard insertion seam
   * at the drop point with caps, so it reads as an insertion point rather than a second playhead.
   */
  private drawMoveInsertion(ctx: CanvasRenderingContext2D, scene: TimelineScene, W: number, H: number): void {
    if (scene.dropAt === null) return;
    const x = this.timeToX(scene, scene.dropAt);
    if (x < -1 || x > W + 1) return;
    ctx.save();
    ctx.strokeStyle = '#4a9eff';
    ctx.lineWidth = 2;
    ctx.beginPath(); ctx.moveTo(x, RULER_H); ctx.lineTo(x, H); ctx.stroke();
    ctx.fillStyle = '#4a9eff';
    ctx.beginPath(); ctx.moveTo(x - 5, RULER_H); ctx.lineTo(x + 5, RULER_H); ctx.lineTo(x, RULER_H + 8); ctx.closePath(); ctx.fill();
    ctx.beginPath(); ctx.moveTo(x - 5, H); ctx.lineTo(x + 5, H); ctx.lineTo(x, H - 8); ctx.closePath(); ctx.fill();
    ctx.restore();
  }

  private drawPlayhead(ctx: CanvasRenderingContext2D, scene: TimelineScene, W: number, H: number): void {
    const x = this.timeToX(scene, scene.playheadTime);
    if (x < -1 || x > W + 1) return;
    ctx.save();
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(x + 0.5, 0);
    ctx.lineTo(x + 0.5, H);
    ctx.stroke();
    // Downward triangle head in the ruler.
    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    ctx.moveTo(x - 5, 0);
    ctx.lineTo(x + 6, 0);
    ctx.lineTo(x + 0.5, 9);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  }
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
