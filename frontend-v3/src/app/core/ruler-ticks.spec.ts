import { formatHmsHundredths } from './format';
import { rulerTicks } from './ruler-ticks';

describe('rulerTicks', () => {
  it('all the way in (a quarter second across 1200 px), ticks every hundredth, labelled every two, HH:MM:SS.mm', () => {
    const ticks = rulerTicks(2399.9, 2400.15, 1200 / 0.25);
    const labelled = ticks.filter(t => t.label);
    expect(ticks[0].time).toBeCloseTo(2399.9, 6);
    expect(ticks[1].time - ticks[0].time).toBeCloseTo(0.01, 6);
    expect(labelled[0].label).toBe('00:39:59.90');
    expect(labelled.map(t => t.label)).toContain('00:40:00.00');
    expect(labelled[1].time - labelled[0].time).toBeCloseTo(0.02, 6);
  });

  it('puts a tick exactly on a whole second however long the video, never a rounding off it', () => {
    const ticks = rulerTicks(4559.73, 4560.21, 2000);
    const at = ticks.find(t => t.label === '01:16:00.00');
    expect(at).toBeDefined();
    expect(at!.time).toBe(4560);
    expect(at!.major).toBe(true);
  });

  it('zoomed out, labels whole seconds and minutes as HH:MM:SS', () => {
    const ticks = rulerTicks(0, 4560, 1200 / 4560);
    const labels = ticks.filter(t => t.label).map(t => t.label);
    expect(labels[0]).toBe('00:00:00');
    expect(labels).toContain('00:30:00');
    expect(labels.every(l => /^\d\d:\d\d:\d\d$/.test(l!))).toBe(true);
  });

  it('keeps labels at least the spacing asked for apart', () => {
    for (const pps of [0.3, 3, 30, 300, 3000]) {
      const labelled = rulerTicks(100, 100 + 2000 / pps, pps, 90).filter(t => t.label);
      expect((labelled[1].time - labelled[0].time) * pps).toBeGreaterThanOrEqual(90);
    }
  });
});

describe('formatHmsHundredths', () => {
  it('shows hours always and rounds to the hundredth', () => {
    expect(formatHmsHundredths(2400.004)).toBe('00:40:00.00');
    expect(formatHmsHundredths(4559.996)).toBe('01:16:00.00');
    expect(formatHmsHundredths(65.25)).toBe('00:01:05.25');
  });
});
