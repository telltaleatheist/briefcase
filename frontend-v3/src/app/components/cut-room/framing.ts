// Where a clip's picture sits in the project's frame, by its framing: the Cut Room's preview places
// the video by this, and the export by the same rule in pixels (backend story-filtergraph.ts
// framedBox), so the file looks as the preview did. Pure.

import { ClipFraming, MAX_ZOOM, MIN_ZOOM } from './cut-room-model';

/** A picture's place in the frame, in shares of the frame's width and height (0..1 inside it). */
export interface FrameBox {
  left: number;
  top: number;
  width: number;
  height: number;
}

/**
 * Where a picture of `sourceRatio` (width / height) sits in a frame of `frameRatio` with this
 * framing: fitted whole at zoom 1, scaled by the zoom about its centre, its centre moved by x and y
 * (shares of the frame).
 */
export function frameBox(sourceRatio: number, frameRatio: number, framing: ClipFraming | undefined): FrameBox {
  const f = framing ?? { zoom: 1, x: 0, y: 0 };
  // Fitted whole: the full width when the picture is the wider shape, else the full height.
  const width = Math.min(1, sourceRatio / frameRatio) * f.zoom;
  const height = Math.min(1, frameRatio / sourceRatio) * f.zoom;
  return { width, height, left: (1 - width) / 2 + f.x, top: (1 - height) / 2 + f.y };
}

/** The zoom that fills the frame with the picture (no black at any side). */
export function fillZoom(sourceRatio: number, frameRatio: number): number {
  return Math.max(sourceRatio / frameRatio, frameRatio / sourceRatio);
}

/** A zoom held to what the export takes. */
export function clampZoom(zoom: number): number {
  return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, zoom));
}

/**
 * A framing held so some of the picture is always in the frame (a tenth of it, at least), however
 * far it is dragged: a picture dragged right out would leave nothing to grab.
 */
export function keepInFrame(sourceRatio: number, frameRatio: number, framing: ClipFraming): ClipFraming {
  const zoom = clampZoom(framing.zoom);
  const box = frameBox(sourceRatio, frameRatio, { zoom, x: 0, y: 0 });
  const reachX = (1 + box.width) / 2 - Math.min(0.1, box.width / 2);
  const reachY = (1 + box.height) / 2 - Math.min(0.1, box.height / 2);
  const round = (n: number) => Math.round(n * 10000) / 10000;
  return {
    zoom: round(zoom),
    x: round(Math.max(-reachX, Math.min(reachX, framing.x))),
    y: round(Math.max(-reachY, Math.min(reachY, framing.y))),
  };
}
