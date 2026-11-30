/**
 * The sound word-snap.ts refines edges against, read through the waveform
 * service (database/waveform.service.ts): the same 48 kHz mono decode and
 * sample grid Scout's waveform is drawn from, a short window around each edge
 * at ENVELOPE_BUCKET_S, never a second decoder.
 */
import { Logger } from '@nestjs/common';
import { WAVEFORM_HEADER_BYTES, WAVEFORM_RATE, decodeHeader } from '../database/waveform-peaks';
import type { WaveformService, WaveformSource } from '../database/waveform.service';
import { ENVELOPE_BUCKET_S, WordSnapper, type Envelope, type ReadEnvelope, type SnapWord } from './word-snap';
import type { RankedSentence } from './flag-windows';

const logger = new Logger('WordSnap');

/** A window's bytes (header, then (min, max) Int16 pairs) as an Envelope of absolute peaks, 0 to 1. */
export function envelopeOf(bytes: Buffer): Envelope {
  const header = decodeHeader(bytes);
  const pairs = Math.floor((bytes.length - WAVEFORM_HEADER_BYTES) / 4);
  const peaks = new Float32Array(pairs);
  for (let k = 0; k < pairs; k++) {
    const min = bytes.readInt16LE(WAVEFORM_HEADER_BYTES + k * 4);
    const max = bytes.readInt16LE(WAVEFORM_HEADER_BYTES + k * 4 + 2);
    peaks[k] = Math.max(Math.abs(min), Math.abs(max)) / 32768;
  }
  return {
    start: header.start + header.firstSample / header.rate,
    bucketSeconds: header.samplesPerBucket / header.rate,
    peaks,
  };
}

/**
 * Reads the video's sound around an edge. The first failure (no sound, no
 * ffmpeg, a file gone) is logged once and every later read is null: the
 * edges then sit on the words' own times, which is what the words say.
 */
export function waveformEnvelopeReader(waveform: WaveformService, videoPath: string): ReadEnvelope {
  let source: Promise<WaveformSource> | null = null;
  let failed = false;
  const samplesPerBucket = Math.round(ENVELOPE_BUCKET_S * WAVEFORM_RATE);
  return async (from, to) => {
    if (failed) return null;
    try {
      source ??= waveform.describe(videoPath);
      const src = await source;
      const firstSample = Math.max(0, Math.round((from - src.start) * WAVEFORM_RATE));
      const buckets = Math.max(1, Math.ceil(((to - from) * WAVEFORM_RATE) / samplesPerBucket));
      return envelopeOf(await waveform.window(src, firstSample, samplesPerBucket, buckets));
    } catch (error) {
      failed = true;
      logger.warn(`The sound of ${videoPath} could not be read to refine edges (${(error as Error).message}); edges stay on the words' own times`);
      return null;
    }
  };
}

/** What a video brings to snapping: its words (none: cue times), its frame rate, and where its file is. */
export interface WordSnapSource {
  words: readonly SnapWord[];
  fps: number | null;
  videoPath: string | null;
}

/** A snapper over `sentences` for a video, reading its sound through `waveform`. */
export function wordSnapperFor(sentences: ReadonlyArray<Pick<RankedSentence, 'start' | 'end' | 'text'>>, source: WordSnapSource, waveform: WaveformService | null): WordSnapper {
  return new WordSnapper(sentences, source.words, {
    fps: source.fps,
    readEnvelope: waveform && source.videoPath && source.words.length > 0 ? waveformEnvelopeReader(waveform, source.videoPath) : null,
  });
}
