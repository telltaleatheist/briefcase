// Ported from ContentStudio's editor (components/editor/timeline/timeline-renderer.ts): the FCP
// canvas timeline — dark lanes, rounded clips with a top highlight and a 1px border, the label
// along the clip's top, the waveform as a min/max envelope inside it, the ruler, the insertion
// seam of a drag, and the white playhead over everything.
//
// Adapted to the Cut Room: one clip lane holding the open project (each clip is a piece of its
// video with its audio, tinted by its category instead of FCP's fixed video violet / audio
// green), clips laid end to end in play order mid-height (Final Cut's primary storyline),
// footage trimmed in past the highlight's range hatched, a transition's chip over the seams that
// have one (a plain cut shows nothing), and the Blade's line. Connected clips sit in their lanes'
// rows above (drawn as the storyline's clips are: picture and sound) and below (Final Cut's audio
// look, in the app's audio orange FCP_AUDIO, all waveform), each with its connection line down or up to the storyline at its start.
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
import { RULER_H, JOIN_W, CUT_CLIP_LABEL_BASELINE, Rect, joinChipRect } from './timeline-metrics';
import {
  CLIP_RADIUS, MIN_WAVEFORM_PX, FCP_AUDIO, FCP_BG, FCP_LANE_BG, FCP_LABEL, FCP_LABEL_FONT, FCP_ORANGE as ORANGE,
  clipWave,
} from '../../fcp-look/fcp-look';
import { drawWaveEnvelope, drawWaveMessage, ellipsize, fillClipBody, roundRectPath, strokeClipBorder } from '../../fcp-look/fcp-canvas';
import { VideoWaveform } from '../../fcp-look/video-waveform';

export class TimelineRenderer {
  constructor(
    /** A clip's video's waveform, or null before there is one. */
    private wave: (videoId: string) => VideoWaveform | null,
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

    // The clip row's lane (gaps read as dark track), with a faint line along each side.
    const lane = scene.lane;
    ctx.fillStyle = FCP_LANE_BG;
    ctx.fillRect(0, lane.laneTop, W, lane.laneHeight);
    ctx.strokeStyle = '#000';
    ctx.globalAlpha = 0.35;
    ctx.beginPath();
    ctx.moveTo(0, lane.laneTop + 0.5);
    ctx.lineTo(W, lane.laneTop + 0.5);
    ctx.moveTo(0, lane.laneTop + lane.laneHeight - 0.5);
    ctx.lineTo(W, lane.laneTop + lane.laneHeight - 0.5);
    ctx.stroke();
    ctx.globalAlpha = 1;

    if (!scene.clips.length) {
      ctx.fillStyle = '#8a8a90';
      ctx.font = '12px -apple-system, "Segoe UI", sans-serif';
      ctx.textBaseline = 'middle';
      ctx.textAlign = 'center';
      ctx.fillText(scene.emptyText, W / 2, lane.laneTop + lane.laneHeight / 2);
      ctx.textAlign = 'start';
    }

    // Where a drag would put a connected clip: its row, lit, and the clip's span in it.
    this.drawGhost(ctx, scene, W);

    // The connection lines, under the clips: from each connected clip's start to the storyline.
    this.drawConnections(ctx, scene, W);

    // Clips, then the joins on their seams (a join sits over both clips' edges).
    // A project's clips touch: it is one joined file.
    for (const clip of [...scene.clips, ...scene.connected]) {
      const x0 = this.timeToX(scene, clip.start);
      let x1 = this.timeToX(scene, clip.end);
      if (x1 < 0 || x0 > W) continue; // off-screen
      if (x1 - x0 < 1) x1 = x0 + 1;
      this.drawClip(ctx, scene, clip, x0, x1, x0, x1, W);
    }
    scene.clips.forEach((clip, i) => {
      if (!clip.joinBefore || i === 0) return;
      const before = scene.clips[i - 1];
      const x = this.timeToX(scene, clip.start);
      const rect = joinChipRect(lane, clip.joinBefore, x, scene.pxPerSec,
        (before.end - before.start) * scene.pxPerSec, (clip.end - clip.start) * scene.pxPerSec);
      if (rect) this.drawJoin(ctx, rect, clip.joinBefore, before.color, clip.color, clip.joinSelected, W);
    });

    // A transition dragged from the browser: the seam it would land on.
    this.drawDropSeam(ctx, scene, W);

    // Ruler last-but-one so clips never bleed over it.
    this.drawRuler(ctx, scene, W);

    // Zoomed in: the words in the clips, where a snap would land.
    this.drawWordMarks(ctx, scene, W);

    // Where an in-flight drag would land — under the playhead.
    this.drawMoveInsertion(ctx, scene, W, H);

    // The skimmer, under the playhead...
    this.drawSkimmer(ctx, scene, W, H);

    // Playhead over everything (ruler + tracks)...
    this.drawPlayhead(ctx, scene, W, H);

    // ...but a trimmed edge snapped to a word, only while it is trimmed: the snap line.
    this.drawSnapLine(ctx, scene, W, H);

    // The Blade: where a click would cut.
    this.drawBlade(ctx, scene, W);
  }

  /**
   * One clip: its category colour, darkened, as the FCP clip body with the top highlight; the
   * label band along the top; the waveform of exactly the source it plays below that; hatching
   * over footage outside its analysis box; and a 1px border (2px orange when selected).
   */
  private drawClip(ctx: CanvasRenderingContext2D, scene: TimelineScene, clip: SceneClip,
                   x0: number, x1: number, wx0: number, wx1: number, W: number): void {
    const lane = clip.geo;
    const top = lane.clipTop;
    const h = lane.clipHeight;
    const w = x1 - x0;
    // Below the storyline: Final Cut's audio clip, in FCP_AUDIO, whatever its category.
    const color = clip.audioOnly ? FCP_AUDIO : clip.color;

    ctx.save();
    if (clip.lifted) ctx.globalAlpha = 0.35;
    fillClipBody(ctx, x0, top, w, h, color);
    // The label band.
    ctx.fillStyle = 'rgba(0,0,0,0.22)';
    ctx.fillRect(x0, top, w, lane.labelH);

    // Footage trimmed in past the analysis box: hatched, at its place in the clip.
    const pps = scene.pxPerSec;
    const addedIn = Math.max(0, Math.min(clip.boxStart, clip.out) - clip.in);
    const addedOut = Math.max(0, clip.out - Math.max(clip.boxEnd, clip.in));
    if (addedIn > 0) this.drawHatch(ctx, x0, top, Math.min(w, addedIn * pps), h);
    if (addedOut > 0) this.drawHatch(ctx, Math.max(x0, x1 - addedOut * pps), top, Math.min(w, addedOut * pps), h);

    // Waveform inside the clip, under the label band, clipped to its rounded rect.
    this.drawWaveInside(ctx, clip, x0, x1, wx0, wx1, lane.waveTop, lane.waveHeight, W, clipWave(color));

    // Past the storyline's end: not in the file (the export ends with the storyline).
    if (clip.lane !== 0 && clip.end > scene.storylineEnd) {
      const cut = Math.max(x0, this.timeToX(scene, scene.storylineEnd));
      ctx.fillStyle = 'rgba(0,0,0,0.5)';
      ctx.fillRect(cut, top, x1 - cut, h);
    }
    ctx.restore();

    ctx.save();
    if (clip.lifted) ctx.globalAlpha = 0.35;
    strokeClipBorder(ctx, x0, top, w, h, color, clip.selected);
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

  /**
   * Final Cut's connection: a thin line at each connected clip's start from its row to the
   * storyline's clips, with a dot where it meets them.
   */
  private drawConnections(ctx: CanvasRenderingContext2D, scene: TimelineScene, W: number): void {
    if (!scene.connected.length) return;
    const story = scene.lane;
    ctx.save();
    for (const clip of scene.connected) {
      const x = Math.round(this.timeToX(scene, clip.start)) + 1.5;
      if (x < -2 || x > W + 2) continue;
      const above = clip.lane > 0;
      const from = above ? clip.geo.clipBottom : clip.geo.clipTop;
      const to = above ? story.clipTop : story.clipBottom;
      ctx.globalAlpha = clip.lifted ? 0.35 : 1;
      ctx.strokeStyle = clip.selected ? ORANGE : 'rgba(255,255,255,0.75)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(x, from);
      ctx.lineTo(x, to);
      ctx.stroke();
      ctx.fillStyle = ctx.strokeStyle;
      ctx.beginPath();
      ctx.arc(x, to + (above ? 2 : -2), 2, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }

  /** A connected clip being dragged or dropped: where it would land, as an outlined box in its row. */
  private drawGhost(ctx: CanvasRenderingContext2D, scene: TimelineScene, W: number): void {
    const g = scene.ghost;
    if (!g) return;
    ctx.save();
    ctx.fillStyle = 'rgba(74,158,255,0.06)';
    ctx.fillRect(0, g.geo.laneTop, W, g.geo.laneHeight);
    const x0 = this.timeToX(scene, g.start);
    const x1 = Math.max(x0 + 2, this.timeToX(scene, g.end));
    roundRectPath(ctx, x0, g.geo.clipTop, x1 - x0, g.geo.clipHeight, CLIP_RADIUS);
    ctx.fillStyle = 'rgba(74,158,255,0.22)';
    ctx.fill();
    ctx.strokeStyle = '#4a9eff';
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.restore();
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
    ctx.fillText(ellipsize(ctx, label, x0 + w - lx - 6), lx, top + CUT_CLIP_LABEL_BASELINE);
    ctx.restore();
  }

  /**
   * Draw a clip's waveform inside it as a min/max envelope band, of exactly the source it plays
   * (so trimming it longer shows more of the wave), from wx0 to wx1: where its in and out are on
   * the timeline, so the wave lines up with the ruler and the playhead (the body, x0 to x1,
   * clips the wave). Until the clip's video's waveform has loaded a flat placeholder line is
   * drawn; when it can't be read, why.
   */
  private drawWaveInside(ctx: CanvasRenderingContext2D, clip: SceneClip, x0: number, x1: number,
                         wx0: number, wx1: number, top: number, h: number, W: number, color: string): void {
    // Too narrow for a visible waveform: plain fill only.
    if (x1 - x0 < MIN_WAVEFORM_PX) return;
    const wave = this.wave(clip.videoId);
    if (wave?.state.kind === 'failed') {
      drawWaveMessage(ctx, `No waveform: ${wave.state.message}`, x0, x1, top, h, W, FCP_LABEL);
      return;
    }
    drawWaveEnvelope(ctx, wave, { in: clip.in, out: clip.out }, wx0, wx1, top, h, W, color, clip.lifted ? 0.3 : 0.9);
  }

  /**
   * A transition's chip over its seam (`rect`, from joinChipRect): Final Cut's dark box with a
   * bow tie. A fade to black dips through black between the two clips' colours; a crossfade
   * blends them. Selected: the orange border.
   */
  private drawJoin(ctx: CanvasRenderingContext2D, rect: Rect, kind: JoinKind,
                   fromColor: string, toColor: string, selected: boolean, W: number): void {
    const { x: x0, y, w, h } = rect;
    if (x0 + w < 0 || x0 > W) return;
    ctx.save();
    roundRectPath(ctx, x0, y, w, h, 3);
    const g = ctx.createLinearGradient(x0, 0, x0 + w, 0);
    if (kind === 'fade') {
      g.addColorStop(0, fromColor);
      g.addColorStop(0.4, '#000000');
      g.addColorStop(0.6, '#000000');
      g.addColorStop(1, toColor);
    } else {
      g.addColorStop(0, fromColor);
      g.addColorStop(1, toColor);
    }
    ctx.fillStyle = g;
    ctx.fill();
    // Darken it toward Final Cut's transition grey, so it reads over the clips.
    ctx.fillStyle = 'rgba(20,20,22,0.45)';
    ctx.fill();
    ctx.strokeStyle = selected ? ORANGE : 'rgba(255,255,255,0.7)';
    ctx.lineWidth = selected ? 2 : 1;
    ctx.stroke();
    ctx.clip();
    // The bow tie: two triangles meeting at the seam.
    const cx = x0 + w / 2, cy = y + h / 2;
    const bw = Math.min(w / 2 - 2, 6), bh = Math.min(h / 2 - 2, 5);
    if (bw > 1 && bh > 1) {
      ctx.fillStyle = 'rgba(255,255,255,0.9)';
      ctx.beginPath();
      ctx.moveTo(cx - bw, cy - bh); ctx.lineTo(cx, cy); ctx.lineTo(cx - bw, cy + bh); ctx.closePath();
      ctx.moveTo(cx + bw, cy - bh); ctx.lineTo(cx, cy); ctx.lineTo(cx + bw, cy + bh); ctx.closePath();
      ctx.fill();
    }
    ctx.restore();
  }

  /** The seam a dragged transition would land on: a lit bar over both clips' edges (dim where it can't go). */
  private drawDropSeam(ctx: CanvasRenderingContext2D, scene: TimelineScene, W: number): void {
    const seam = scene.dropSeam;
    if (!seam) return;
    const x = this.timeToX(scene, seam.time);
    if (x < -JOIN_W || x > W + JOIN_W) return;
    const lane = scene.lane;
    ctx.save();
    ctx.globalAlpha = seam.ok ? 1 : 0.45;
    ctx.fillStyle = seam.ok ? 'rgba(255,107,53,0.28)' : 'rgba(255,255,255,0.12)';
    ctx.fillRect(x - JOIN_W, lane.clipTop, 2 * JOIN_W, lane.clipHeight);
    ctx.strokeStyle = seam.ok ? ORANGE : '#8a8a90';
    ctx.lineWidth = 2;
    ctx.strokeRect(x - JOIN_W + 1, lane.clipTop + 1, 2 * JOIN_W - 2, lane.clipHeight - 2);
    ctx.restore();
  }

  /** The Blade's line through the row of the clip it would cut, where a click would cut (dim where it can't). */
  private drawBlade(ctx: CanvasRenderingContext2D, scene: TimelineScene, W: number): void {
    const b = scene.blade;
    if (!b) return;
    const x = Math.round(this.timeToX(scene, b.time)) + 0.5;
    if (x < -1 || x > W + 1) return;
    const lane = b.geo ?? scene.lane;
    ctx.save();
    ctx.strokeStyle = b.ok ? '#ffffff' : 'rgba(255,255,255,0.35)';
    ctx.lineWidth = 1;
    if (!b.ok) ctx.setLineDash([3, 3]);
    ctx.beginPath();
    ctx.moveTo(x, lane.clipTop - 3);
    ctx.lineTo(x, lane.clipBottom + 3);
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
   * An in-flight drag (a highlight, or a clip moved along the timeline): a hard insertion seam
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
    ctx.save();
    ctx.font = '10px -apple-system, "Segoe UI", sans-serif';
    ctx.textBaseline = 'alphabetic';
    marks.forEach((m, i) => {
      const x = Math.round(this.timeToX(scene, m.t)) + 0.5;
      if (x < -1 || x > W + 1) return;
      const { top, bottom } = m;
      ctx.strokeStyle = 'rgba(255,255,255,0.4)';
      ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(x, top); ctx.lineTo(x, bottom); ctx.stroke();
      if (!m.text) return;
      const next = marks[i + 1]?.top === top ? marks[i + 1] : undefined;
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
    const top = scene.lane.laneTop, bottom = scene.lane.laneTop + scene.lane.laneHeight;
    ctx.beginPath(); ctx.moveTo(x - 5, top); ctx.lineTo(x + 5, top); ctx.lineTo(x, top + 7); ctx.closePath(); ctx.fill();
    ctx.beginPath(); ctx.moveTo(x - 5, bottom); ctx.lineTo(x + 5, bottom); ctx.lineTo(x, bottom - 7); ctx.closePath(); ctx.fill();
    ctx.restore();
  }

  /** The skimmer: a thin red line where the pointer is, as in Final Cut. */
  private drawSkimmer(ctx: CanvasRenderingContext2D, scene: TimelineScene, W: number, H: number): void {
    if (scene.skimTime === null) return;
    const x = this.timeToX(scene, scene.skimTime);
    if (x < -1 || x > W + 1) return;
    ctx.save();
    ctx.strokeStyle = '#ff453a';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(x + 0.5, 0);
    ctx.lineTo(x + 0.5, H);
    ctx.stroke();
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
