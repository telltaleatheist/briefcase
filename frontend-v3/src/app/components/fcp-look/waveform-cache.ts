// Ported from ContentStudio's editor (components/editor/timeline/waveform-cache.ts): per-clip
// waveform peaks, bucketed to the clip's on-screen width and cached by a power-of-two bucket count.
//
// The host differs in where the audio comes from. ContentStudio extracts each clip's peaks with
// its own ffmpeg run; Briefcase already has the whole video's waveform (the backend's
// waveform.service.ts, loaded by Scout for its own timeline), so a clip's peaks are that array
// sliced to the clip's in/out and bucketed here. Nothing is extracted twice, and there is no
// queue: slicing is synchronous.
//
// Shared by the Cut Room (a cached slice per clip) and Scout's main waveform (a slice of whatever
// stretch of the video is in view, rebuilt as the view scrolls, so not cached).

import { WaveformData } from '../../models/video-editor.model';

/** A clip's waveform envelope, one value per bucket (-1..1 for min, 0..1 for max). */
export interface Peaks { min: number[]; max: number[]; }

/** The source span a clip shows: source seconds. */
export interface PeaksSpan { in: number; out: number; }

// Waveform bucketing: ~2 buckets per CSS px of the span's on-screen width, capped.
const BUCKETS_PER_PX = 2;
const MAX_BUCKETS = 4000;
const MIN_BUCKETS = 8;

/** How many peaks to take for a span drawn `onScreenW` px wide. */
export function bucketCount(onScreenW: number): number {
  return Math.min(MAX_BUCKETS, Math.max(MIN_BUCKETS, Math.round(onScreenW * BUCKETS_PER_PX)));
}

export class WaveformCache {
  private peaksCache = new Map<string, Peaks>();
  private data: WaveformData | null = null;

  /**
   * The video's waveform. A new array (another video, or the server's full-resolution waveform
   * replacing the quick one) drops every cached slice.
   */
  setData(data: WaveformData | null | undefined): void {
    if (data === this.data) return;
    this.data = data ?? null;
    this.peaksCache.clear();
  }

  private peaksKey(span: PeaksSpan, buckets: number): string {
    return `${span.in}|${span.out}|${buckets}`;
  }

  /** Peaks for `span` drawn `onScreenW` px wide, or null while there is no waveform yet. */
  getOrBuild(span: PeaksSpan, onScreenW: number): Peaks | null {
    const data = this.data;
    if (!data || !data.samples.length || !(data.duration > 0) || !(span.out > span.in)) return null;
    // Quantize the bucket count to a power of two: continuous zooming then produces a
    // small bounded set of cache keys (~10 per clip) instead of a fresh slice for every
    // intermediate zoom level.
    const buckets = Math.min(MAX_BUCKETS, Math.pow(2, Math.ceil(Math.log2(bucketCount(onScreenW)))));
    const key = this.peaksKey(span, buckets);
    const cached = this.peaksCache.get(key);
    if (cached) return cached;
    const peaks = slicePeaks(data, span, buckets);
    this.peaksCache.set(key, peaks);
    return peaks;
  }
}

/**
 * The loudest sample in each of `buckets` equal parts of [span.in, span.out]. Briefcase's samples
 * are amplitudes (0..1), so the envelope is symmetric: min is -max. A bucket narrower than one
 * sample takes the sample it falls in; time outside the waveform reads as silence.
 */
export function slicePeaks(data: WaveformData, span: PeaksSpan, buckets: number): Peaks {
  const samples = data.samples;
  const perSec = samples.length / data.duration;
  const min: number[] = new Array(buckets);
  const max: number[] = new Array(buckets);
  const step = (span.out - span.in) / buckets;
  for (let b = 0; b < buckets; b++) {
    const t0 = span.in + b * step;
    const lo = Math.floor(t0 * perSec);
    const hi = Math.max(lo + 1, Math.floor((t0 + step) * perSec));
    let peak = 0;
    for (let i = Math.max(0, lo); i < Math.min(samples.length, hi); i++) {
      const v = Math.abs(samples[i]);
      if (v > peak) peak = v;
    }
    max[b] = Math.min(1, peak);
    min[b] = -max[b];
  }
  return { min, max };
}
