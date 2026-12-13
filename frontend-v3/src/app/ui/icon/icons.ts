/**
 * The app's line icons: drawn on a 16 × 16 grid with a 1.5 stroke, round caps
 * and joins (the redesign's icon set; ui-icon draws them). Data only, so a new
 * icon is one entry here, in the same style: strokes on whole or half pixels,
 * no fills except a solid glyph like Play.
 *
 * Briefcase uses no emoji as icons; an icon that is missing is added here.
 */

/** One stroke of an icon (or a solid shape, with `fill`). */
export interface IconPath {
  readonly d: string;
  readonly fill?: boolean;
}

/** A circle as a path. */
function circle(cx: number, cy: number, r: number): string {
  return `M${cx - r} ${cy}a${r} ${r} 0 1 0 ${2 * r} 0a${r} ${r} 0 1 0 ${-2 * r} 0`;
}

/** A rounded rectangle as a path. */
function rect(x: number, y: number, w: number, h: number, r = 0): string {
  if (r <= 0) return `M${x} ${y}h${w}v${h}h${-w}z`;
  return (
    `M${x + r} ${y}h${w - 2 * r}a${r} ${r} 0 0 1 ${r} ${r}v${h - 2 * r}a${r} ${r} 0 0 1 ${-r} ${r}` +
    `h${-(w - 2 * r)}a${r} ${r} 0 0 1 ${-r} ${-r}v${-(h - 2 * r)}a${r} ${r} 0 0 1 ${r} ${-r}z`
  );
}

const p = (...d: string[]): IconPath[] => d.map(path => ({ d: path }));

export const ICONS = {
  // ── Places ───────────────────────────────────────────────────────────────
  library: p(rect(2, 2.5, 12, 11, 1.5), 'M2 6h12M5.5 2.5v3.5M10.5 2.5v3.5'),
  queue: p('M3 4h10M3 8h10M3 12h6', circle(12.5, 12, 1.5)),
  archive: p(circle(8, 8, 5.5), 'M2.5 8h11M8 2.5c1.8 2 1.8 9 0 11M8 2.5c-1.8 2-1.8 9 0 11'),
  collection: p('M3 4.5h10M3 8h10M3 11.5h10', 'M1.5 4.5h.01M1.5 8h.01M1.5 11.5h.01'),
  gear: p(circle(8, 8, 2.2), 'M8 1.8v1.6M8 12.6v1.6M14.2 8h-1.6M3.4 8H1.8M12.4 3.6l-1.1 1.1M4.7 11.3l-1.1 1.1M12.4 12.4l-1.1-1.1M4.7 4.7 3.6 3.6'),
  sidebar: p(rect(1.8, 2.8, 12.4, 10.4, 1.5), 'M6 2.8v10.4'),
  menu: p('M2.5 4h11M2.5 8h11M2.5 12h11'),

  // ── Actions ──────────────────────────────────────────────────────────────
  plus: p('M8 3v10M3 8h10'),
  /** Add to the end of the open project: a clip with a plus after it. */
  append: p(rect(1.5, 5, 7.5, 6, 1), 'M11 8h3.5M12.75 6.25v3.5'),
  minus: p('M3 8h10'),
  close: p('M4 4l8 8M12 4l-8 8'),
  bolt: p('M9 1.8 3.8 9h4l-1 5.2L12.2 7h-4z'),
  scout: p(rect(1.8, 3, 12.4, 10, 1.5), 'M6.8 6v4l3.2-2z'),
  cut: p(circle(4.5, 11.5, 2), circle(11.5, 11.5, 2), 'M5.8 10 12 2.5M10.2 10 4 2.5'),
  export: p('M8 10V2.5M5 5.5 8 2.5l3 3M3 9.5V13h10V9.5'),
  import: p('M8 2.5V10M5 7l3 3 3-3M3 9.5V13h10V9.5'),
  popout: p('M9.5 2.5h4v4M13.5 2.5 8 8M11 9.5V13H3V5h3.5'),
  /** Pop in: the arrow back into the frame (undoes popout). */
  popin: p('M12.5 3.5 8 8M8 4.5V8h3.5M11 9.5V13H3V5h3.5'),
  fullscreen: p('M2.5 6V2.5H6M10 2.5h3.5V6M13.5 10v3.5H10M6 13.5H2.5V10'),
  link: p('M6.8 9.2a2.5 2.5 0 0 0 3.5 0l2.2-2.2a2.5 2.5 0 0 0-3.5-3.5l-.8.8M9.2 6.8a2.5 2.5 0 0 0-3.5 0L3.5 9a2.5 2.5 0 0 0 3.5 3.5l.8-.8'),
  trash: p('M2.8 4.2h10.4M6.2 4.2V2.8h3.6v1.4M4 4.2l.7 9h6.6l.7-9M6.6 6.6v4.4M9.4 6.6v4.4'),
  edit: p('M10.8 2.6l2.6 2.6-7.6 7.6H3.2v-2.6z', 'M9.4 4l2.6 2.6'),
  copy: p(rect(5.5, 5.5, 8, 8, 1.2), 'M10.5 5.5v-2a1 1 0 0 0-1-1h-6a1 1 0 0 0-1 1v6a1 1 0 0 0 1 1h2'),
  folder: p('M1.8 4.2a1 1 0 0 1 1-1h3.4l1.4 1.6h5.6a1 1 0 0 1 1 1v6.9a1 1 0 0 1-1 1H2.8a1 1 0 0 1-1-1z'),
  refresh: p('M13 8a5 5 0 1 1-1.5-3.6M13 2.8v3h-3'),
  check: p('M3.2 8.4 6.4 11.5 12.8 4.8'),
  more: p('M3.5 8h.01M8 8h.01M12.5 8h.01'),
  /** Download: an arrow down onto a line (a link's download, the Download N button). */
  download: p('M8 2.5v8M4.8 7.3 8 10.5l3.2-3.2M3 13.5h10'),

  // ── Media & content ──────────────────────────────────────────────────────
  film: p(rect(1.8, 2.5, 12.4, 11, 1.5), 'M5 2.5v11M11 2.5v11M1.8 6h3.2M1.8 10h3.2M11 6h3.2M11 10h3.2'),
  doc: p('M4 1.8h5.2L12.5 5v9.2H4z', 'M9 1.8V5h3.5M6 8h4.5M6 10.5h4.5'),
  text: p('M3 4h10M3 7h10M3 10h7M3 13h5'),
  spark: p('M8 2v3M8 11v3M2 8h3M11 8h3M4 4l2 2M10 10l2 2M12 4l-2 2M6 10l-2 2'),
  magnet: p('M3.5 3v5a4.5 4.5 0 0 0 9 0V3h-3v5a1.5 1.5 0 0 1-3 0V3z', 'M3.5 5.5h3M9.5 5.5h3'),
  volume: p('M2.5 6v4h2.5l3.5 3V3L5 6z', 'M11 5.5a3.5 3.5 0 0 1 0 5M12.8 3.8a6 6 0 0 1 0 8.4'),
  aspect: p(rect(1.8, 3.5, 12.4, 9, 1.5), 'M4.5 6v4M11.5 6v4'),
  play: [{ d: 'M5 3.2v9.6L12.5 8z', fill: true }],
  pause: [{ d: 'M4.2 3h2.6v10H4.2zM9.2 3h2.6v10H9.2z', fill: true }],
  /** Stop: a solid square (end a recording, cancel a running job). */
  stop: [{ d: 'M4 4h8v8H4z', fill: true }],
  prev: p('M4 3.5v9M12 3.5 6 8l6 4.5z'),
  next: p('M12 3.5v9M4 3.5 10 8l-6 4.5z'),
  arrow: p('M4 2.5v10l3-2.6 1.8 3.8 1.8-.8-1.8-3.8H13z'),
  /** The timeline's Blade tool: a razor blade on the line it cuts. */
  blade: p(rect(3, 5, 10, 6, 1), 'M6.5 8h3', 'M8 1.5v3.5M8 11v3.5'),
  range: p('M2.5 4v8M13.5 4v8M5 8h6M5 8l2-2M5 8l2 2M11 8 9 6M11 8l-2 2'),

  // ── Controls & chrome ────────────────────────────────────────────────────
  search: p(circle(7, 7, 4.3), 'm10.2 10.2 3.3 3.3'),
  filter: p('M2.5 3.5h11L9.2 8.6v4l-2.4 1V8.6z'),
  /** Follow: a crosshair, for "keep the playing item in view". */
  target: p(circle(8, 8, 4.5), 'M8 1.5v3M8 11.5v3M1.5 8h3M11.5 8h3'),
  sliders: p('M3 4h6M12 4h1M3 8h1M7 8h6M3 12h7M13 12h0', circle(10.5, 4, 1.5), circle(5.5, 8, 1.5), circle(11.5, 12, 1.5)),
  'chevron-down': p('m4 6 4 4 4-4'),
  'chevron-right': p('m6 4 4 4-4 4'),
  back: p('M10 3.5 5.5 8l4.5 4.5'),
  info: p(circle(8, 8, 6), 'M8 7.2V11M8 5h.01'),
  help: p(circle(8, 8, 6), 'M6.3 6.2a1.8 1.8 0 0 1 3.5.6c0 1.2-1.8 1.5-1.8 2.6M8 11.3h.01'),
  warning: p('M8 2.2 14.2 13H1.8z', 'M8 6.5v3M8 11.2h.01'),
  bell: p('M4 11V7.5a4 4 0 0 1 8 0V11l1 1.2H3z', 'M6.8 13.8a1.3 1.3 0 0 0 2.4 0'),
  moon: p('M13 9.5A5.5 5.5 0 0 1 6.5 3a5.5 5.5 0 1 0 6.5 6.5z'),
  sun: p(circle(8, 8, 2.6), 'M8 1.8v1.4M8 12.8v1.4M14.2 8h-1.4M3.2 8H1.8M12.4 3.6l-1 1M4.6 11.4l-1 1M12.4 12.4l-1-1M4.6 4.6l-1-1'),
  logs: p('M5.5 3H4.5a1 1 0 0 0-1 1v9.5a1 1 0 0 0 1 1h7a1 1 0 0 0 1-1V4a1 1 0 0 0-1-1h-1', rect(5.5, 1.8, 5, 2.4, 0.6), 'M6 8h4M6 10.5h4'),
  clock: p(circle(8, 8, 6), 'M8 4.8V8l2.2 1.4'),
  drive: p(rect(1.8, 4, 12.4, 8, 1.5), 'M4.5 9.5h.01M7 9.5h4.5'),
} satisfies Record<string, readonly IconPath[]>;

export type IconName = keyof typeof ICONS;
