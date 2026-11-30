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
// The look itself (palette, clip body, waveform envelope, ellipsis) is shared with Scout's main
// timeline: components/fcp-look.
//
// All canvas drawing for the timeline. No Angular, no DOM refs beyond the canvas it is handed,
// no component state — everything it draws comes from the TimelineScene it is given, and the
// only outside call it makes is for the waveform it was constructed with.

import { JoinKind } from '../cut-room-model';
import { rulerTicks } from '../../../core/ruler-ticks';
import { TimelineScene, SceneClip } from './timeline-scene';
import { RULER_H, RIBBON_H, FILE_GAP_PX, JOIN_W, JOIN_H } from './timeline-metrics';
import {
  CLIP_INSET_Y, CLIP_RADIUS, CLIP_LABEL_H, MIN_WAVEFORM_PX, FCP_BG, FCP_LANE_BG, FCP_BAND_BG, FCP_LABEL, FCP_LABEL_FONT, FCP_ORANGE as ORANGE,
  clipWave,
} from '../../fcp-look/fcp-look';
import { drawWaveEnvelope, drawWaveMessage, ellipsize, fillClipBody, roundRectPath, strokeClipBorder } from '../../fcp-look/fcp-canvas';
import { VideoWaveform } from '../../fcp-look/video-waveform';

export class TimelineRenderer {
  constructor(
    /** The source video's waveform, or null before there is one. */
    private wave: () => VideoWaveform | null,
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
    ctx.fillStyle = FCP_BG;
    ctx.fillRect(0, 0, W, H);

    // The clip lane's background (gaps read as dark track), with a faint separator.
    ctx.fillStyle = FCP_LANE_BG;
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
      // Its sound is drawn where its time is, before the gap is taken off the body's sides.
      const wx0 = x0, wx1 = x1;
      // A gap between pieces; a merged group's clips touch.
      if (clip.startsPiece && i > 0) x0 += FILE_GAP_PX / 2;
      if (next?.startsPiece) x1 -= FILE_GAP_PX / 2;
      if (x1 - x0 < 1) x1 = x0 + 1;
      this.drawClip(ctx, scene, clip, x0, x1, wx0, wx1, W);
    });
    scene.clips.forEach((clip, i) => {
      if (clip.joinBefore && i > 0) this.drawJoin(ctx, scene, clip.joinBefore, scene.clips[i - 1].color, clip.color, this.timeToX(scene, clip.start), W);
    });

    // Ruler last-but-one so clips never bleed over it.
    this.drawRuler(ctx, scene, W);

    // The ribbon in its band directly under the ruler: merged groups and files being edited.
    this.drawRibbon(ctx, scene, W);

    // Zoomed in: the words in the clips, where a snap would land.
    this.drawWordMarks(ctx, scene, W);

    // Where an in-flight drag would land — under the playhead.
    this.drawMoveInsertion(ctx, scene, W, H);

    // Playhead over everything (ruler + tracks)...
    this.drawPlayhead(ctx, scene, W, H);

    // ...but a trimmed edge snapped to a word, only while it is trimmed: the snap line.
    this.drawSnapLine(ctx, scene, W, H);
  }

  /**
   * One clip: its category colour, darkened, as the FCP clip body with the top highlight; the
   * label band along the top; the waveform of exactly the source it plays below that; hatching
   * over footage outside its analysis box; and a 1px border (2px orange when selected).
   */
  private drawClip(ctx: CanvasRenderingContext2D, scene: TimelineScene, clip: SceneClip,
                   x0: number, x1: number, wx0: number, wx1: number, W: number): void {
    const top = scene.laneTop + CLIP_INSET_Y;
    const h = scene.laneHeight - 2 * CLIP_INSET_Y;
    const w = x1 - x0;

    ctx.save();
    if (clip.lifted) ctx.globalAlpha = 0.35;
    fillClipBody(ctx, x0, top, w, h, clip.color);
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
    this.drawWaveInside(ctx, clip, x0, x1, wx0, wx1, top + CLIP_LABEL_H, h - CLIP_LABEL_H, W, clipWave(clip.color));
    ctx.restore();

    ctx.save();
    if (clip.lifted) ctx.globalAlpha = 0.35;
    strokeClipBorder(ctx, x0, top, w, h, clip.color, clip.selected);
    ctx.restore();

    this.drawClipLabel(ctx, clip.label, x0, top, w, h, FCP_LABEL, clip.lifted);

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
    roundRectPath(ctx, x0, top, w, h, CLIP_RADIUS);
    ctx.clip();
    ctx.fillStyle = color;
    ctx.font = FCP_LABEL_FONT;
    ctx.textBaseline = 'alphabetic';
    ctx.globalAlpha = faint ? 0.4 : 0.95;
    const lx = Math.max(x0, 0) + 6;
    ctx.fillText(ellipsize(ctx, label, x0 + w - lx - 6), lx, top + 13);
    ctx.restore();
  }

  /**
   * Draw a clip's waveform inside it as a min/max envelope band, of exactly the source it plays
   * (so trimming it longer shows more of the wave), from wx0 to wx1: where its in and out are on
   * the timeline, so the wave lines up with the ruler and the playhead (the body, x0 to x1, is
   * inset from that by the gap between files, and clips the wave). Until the video's waveform
   * has loaded a flat placeholder line is drawn; when it can't be read, why.
   */
  private drawWaveInside(ctx: CanvasRenderingContext2D, clip: SceneClip, x0: number, x1: number,
                         wx0: number, wx1: number, top: number, h: number, W: number, color: string): void {
    // Too narrow for a visible waveform: plain fill only.
    if (x1 - x0 < MIN_WAVEFORM_PX) return;
    const wave = this.wave();
    if (wave?.state.kind === 'failed') {
      drawWaveMessage(ctx, `No waveform: ${wave.state.message}`, x0, x1, top, h, W, FCP_LABEL);
      return;
    }
    drawWaveEnvelope(ctx, wave, { in: clip.in, out: clip.out }, wx0, wx1, top, h, W, color, clip.lifted ? 0.3 : 0.9);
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
    roundRectPath(ctx, x0, y, JOIN_W, JOIN_H, 4);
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

    ctx.strokeStyle = '#4a4a50';
    ctx.fillStyle = '#8a8a90';
    ctx.font = '10px -apple-system, "Segoe UI", sans-serif';
    ctx.textBaseline = 'alphabetic';
    const end = scene.scrollOffset + W / scene.pxPerSec;
    for (const tick of rulerTicks(scene.scrollOffset, end, scene.pxPerSec)) {
      const x = Math.round(this.timeToX(scene, tick.time)) + 0.5;
      ctx.beginPath();
      ctx.moveTo(x, RULER_H - (tick.major ? 8 : 4));
      ctx.lineTo(x, RULER_H);
      ctx.stroke();
      if (tick.label) ctx.fillText(tick.label, x + 3.5, RULER_H - 10);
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
    ctx.fillStyle = FCP_BAND_BG;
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
      roundRectPath(ctx, bx0, by, bw, bh, 3);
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

  /** A hairline at each word's start down the clip lane, its text along the bottom, cut at the next word. */
  private drawWordMarks(ctx: CanvasRenderingContext2D, scene: TimelineScene, W: number): void {
    const marks = scene.wordMarks;
    if (!marks.length) return;
    const top = scene.laneTop + CLIP_INSET_Y + CLIP_LABEL_H;
    const bottom = scene.laneTop + scene.laneHeight - CLIP_INSET_Y;
    ctx.save();
    ctx.font = '10px -apple-system, "Segoe UI", sans-serif';
    ctx.textBaseline = 'alphabetic';
    marks.forEach((m, i) => {
      const x = Math.round(this.timeToX(scene, m.t)) + 0.5;
      if (x < -1 || x > W + 1) return;
      ctx.strokeStyle = 'rgba(255,255,255,0.4)';
      ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(x, top); ctx.lineTo(x, bottom); ctx.stroke();
      if (!m.text) return;
      const next = marks[i + 1];
      const room = (next ? this.timeToX(scene, next.t) : W) - x - 5;
      if (room < 8) return;
      ctx.fillStyle = 'rgba(255,255,255,0.75)';
      ctx.fillText(ellipsize(ctx, m.text, room), x + 3, bottom - 3);
    });
    ctx.restore();
  }

  /** Final Cut's snap line: yellow, through the ruler and the lane, where an edge snapped. */
  private drawSnapLine(ctx: CanvasRenderingContext2D, scene: TimelineScene, W: number, H: number): void {
    if (scene.snapAt === null) return;
    const x = this.timeToX(scene, scene.snapAt);
    if (x < -1 || x > W + 1) return;
    ctx.save();
    ctx.strokeStyle = '#ffd60a';
    ctx.lineWidth = 2;
    ctx.shadowColor = 'rgba(255,214,10,0.7)';
    ctx.shadowBlur = 4;
    ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, H); ctx.stroke();
    // Caps at the clip lane's top and bottom, so it reads beside the playhead too.
    ctx.shadowBlur = 0;
    ctx.fillStyle = '#ffd60a';
    const top = scene.laneTop, bottom = scene.laneTop + scene.laneHeight;
    ctx.beginPath(); ctx.moveTo(x - 5, top); ctx.lineTo(x + 5, top); ctx.lineTo(x, top + 7); ctx.closePath(); ctx.fill();
    ctx.beginPath(); ctx.moveTo(x - 5, bottom); ctx.lineTo(x + 5, bottom); ctx.lineTo(x, bottom - 7); ctx.closePath(); ctx.fill();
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
