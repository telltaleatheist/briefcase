import { VideoPlayerComponent } from './video-player.component';

/**
 * onVideoError: a video that errors is reloaded where it was, up to three
 * times a minute, each a moment later than the last (Owen, 2026-12-20: the
 * player died every few minutes on air while an analysis held the GPU).
 */
describe('VideoPlayerComponent: reloading a video that errors', () => {
  let player: any;
  let reloads: string[];
  let id: string;

  beforeEach(() => {
    jasmine.clock().install();
    jasmine.clock().mockDate(new Date('2026-12-20T20:40:00Z'));
    id = 'v1';
    reloads = [];
    player = Object.create(VideoPlayerComponent.prototype);
    player.errorReloads = [];
    player.API_BASE = 'http://x/api';
    player.videoId = () => id;
    player.reloadInPlace = (url: string) => reloads.push(url);
  });
  afterEach(() => jasmine.clock().uninstall());

  it('reloads three times in a minute, waiting longer each time, then leaves the error up', () => {
    player.onVideoError();
    jasmine.clock().tick(499);
    expect(reloads.length).toBe(0);
    jasmine.clock().tick(1);
    expect(reloads.length).toBe(1);
    expect(reloads[0]).toMatch(/^http:\/\/x\/api\/database\/videos\/v1\/stream\?t=\d+$/);

    player.onVideoError();
    jasmine.clock().tick(1000);
    player.onVideoError();
    jasmine.clock().tick(1500);
    expect(reloads.length).toBe(3);

    player.onVideoError();
    jasmine.clock().tick(5000);
    expect(reloads.length).toBe(3);
  });

  it('a minute later it tries again', () => {
    for (let i = 0; i < 3; i++) {
      player.onVideoError();
      jasmine.clock().tick(2000);
    }
    jasmine.clock().tick(60_000);
    player.onVideoError();
    jasmine.clock().tick(500);
    expect(reloads.length).toBe(4);
  });

  it('a video errors at the very start too (not only mid-playback)', () => {
    player.onVideoError();
    jasmine.clock().tick(500);
    expect(reloads.length).toBe(1);
  });

  it('switching to another video before the reload cancels it', () => {
    player.onVideoError();
    id = 'v2';
    jasmine.clock().tick(1000);
    expect(reloads.length).toBe(0);
  });
});
