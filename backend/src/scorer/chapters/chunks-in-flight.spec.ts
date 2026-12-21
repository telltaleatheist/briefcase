import { beforeAll, describe, expect, it } from '@jest/globals';
import { Logger } from '@nestjs/common';

import type { ChoiceAnswer, ChoiceQuestion, DecideResponse, GenerateResult } from '../scorer.types';
import { PLUG } from './snap-prompts';
import { inFlight, runSnapChapters, turns, type ChapterScorer } from './snap-chapter.service';

describe('inFlight', () => {
  it('runs at most `limit` at once and returns results in task order', async () => {
    let running = 0;
    let most = 0;
    const tasks = [30, 5, 20, 1, 10, 2].map((ms, i) => async () => {
      running++;
      most = Math.max(most, running);
      await new Promise((r) => setTimeout(r, ms));
      running--;
      return i;
    });
    expect(await inFlight(tasks, 3)).toEqual([0, 1, 2, 3, 4, 5]);
    expect(most).toBe(3);
  });

  it('the first failure rejects, and no task starts after it', async () => {
    const started: number[] = [];
    const tasks = [0, 1, 2, 3].map((i) => async () => {
      started.push(i);
      if (i === 0) throw new Error('boom');
      await new Promise((r) => setTimeout(r, 5));
      return i;
    });
    await expect(inFlight(tasks, 1)).rejects.toThrow('boom');
    expect(started).toEqual([0]);
  });
});

describe('turns', () => {
  it('one holder at a time, in the order asked', async () => {
    const t = turns();
    const log: string[] = [];
    const hold = async (name: string, ms: number) => {
      const giveBack = await t.take();
      log.push(`${name} in`);
      await new Promise((r) => setTimeout(r, ms));
      log.push(`${name} out`);
      giveBack();
    };
    await Promise.all([hold('a', 15), hold('b', 1), hold('c', 5)]);
    expect(log).toEqual(['a in', 'a out', 'b in', 'b out', 'c in', 'c out']);
  });
});

describe('chunks chaptered side by side', () => {
  beforeAll(() => Logger.overrideLogger(false));

  // Three chunks of 20 sentences; each chunk is cooking then travel.
  const units = Array.from({ length: 60 }, (_, i) => ({
    start: i * 10, end: i * 10 + 10, text: i % 20 < 10 ? `now the cooking step ${i}` : `on the travel leg ${i}`,
  }));
  const chunkPlan = [0, 20, 40].map((start) => ({ start, end: start + 20, coreStart: start, coreEnd: start + 20 })) as never;

  function scorer(): { s: ChapterScorer; live: () => number } {
    let live = 0;
    let most = 0;
    const slow = async <T>(v: T): Promise<T> => {
      live++;
      most = Math.max(most, live);
      await new Promise((r) => setTimeout(r, 5));
      live--;
      return v;
    };
    const s: ChapterScorer = {
      generate: async (): Promise<GenerateResult> => slow({ text: 'Cooking\nTravel', promptTokens: 0, completionTokens: 0, finishReason: 'stop', model: 'fake' }),
      decide: async (req) => {
        const answers: DecideResponse['answers'] = {};
        for (const q of req.questions as ChoiceQuestion[]) {
          const cooking = /cooking/.test(q.instructions) ? 0.9 : 0.05;
          const probs = q.options.map((o) => (o.name === 'Cooking' ? cooking : o.name === 'Travel' ? 1 - cooking : 0.001));
          const options = q.options.map((o) => o.name);
          answers[q.name] = {
            type: 'choice', options, probabilities: Object.fromEntries(options.map((o, i) => [o, probs[i]])),
            logProbs: probs.map(Math.log), rawLogProbs: probs.map(Math.log), labelMass: 0.95, choice: options[probs.indexOf(Math.max(...probs))], confidence: Math.max(...probs),
          } as ChoiceAnswer;
        }
        return slow({ model: 'fake', answers, timingMs: { total: 1, perQuestion: {} }, tokens: { perQuestion: {}, images: 0 } });
      },
    };
    return { s, live: () => most };
  }

  it('the chapters are the same as one chunk after another, and progress never goes back', async () => {
    const one = scorer();
    const serial = await runSnapChapters(one.s, units, { detectAds: false, chunkPlan, chunksInFlight: 1 });
    expect(one.live()).toBe(1);

    const three = scorer();
    const fractions: number[] = [];
    const parallel = await runSnapChapters(three.s, units, { detectAds: false, chunkPlan, onProgress: (p) => fractions.push(p.fraction) });
    expect(three.live()).toBeGreaterThan(1);
    expect(parallel.chapters).toEqual(serial.chapters);
    expect(parallel.chunks.map((c) => c.start)).toEqual([0, 20, 40]);
    expect(fractions).toEqual([...fractions].sort((a, b) => a - b));
    expect(fractions[fractions.length - 1]).toBe(1);
  });

  it("a chunk's ad checks follow its assign with no other chunk's question between (they reuse its read)", async () => {
    // Every chunk has a stretch the fake calls an ad, so each gets an ad check.
    const adUnits = units.map((u, i) => (i % 20 >= 8 && i % 20 < 12 ? { ...u, text: `buy our sponsor now ${i}` } : u));
    const order: string[] = [];
    const s: ChapterScorer = {
      generate: async (): Promise<GenerateResult> => {
        await new Promise((r) => setTimeout(r, 2));
        return { text: 'Cooking\nTravel', promptTokens: 0, completionTokens: 0, finishReason: 'stop', model: 'fake' };
      },
      decide: async (req) => {
        order.push(req.state as string);
        await new Promise((r) => setTimeout(r, 3));
        const answers: DecideResponse['answers'] = {};
        for (const q of req.questions) {
          if (q.type === 'yesno') {
            answers[q.name] = { type: 'yesno', p: 0.9, options: ['Yes', 'No'], probabilities: { Yes: 0.9, No: 0.1 }, logProbs: [Math.log(0.9), Math.log(0.1)], rawLogProbs: [Math.log(0.9), Math.log(0.1)], labelMass: 1, choice: 'Yes', confidence: 0.9 } as never;
            continue;
          }
          const c = q as ChoiceQuestion;
          const ad = /sponsor/.test(c.instructions);
          const cooking = /cooking/.test(c.instructions);
          const probs: number[] = c.options.map((o) => (o.description === PLUG ? (ad ? 0.998 : 1e-6) : o.description === 'Cooking' ? (ad ? 1e-3 : cooking ? 0.9 : 0.05) : ad ? 1e-3 : cooking ? 0.1 : 0.9));
          const options = c.options.map((o) => o.name);
          answers[q.name] = {
            type: 'choice', options, probabilities: Object.fromEntries(options.map((o, i) => [o, probs[i]])),
            logProbs: probs.map(Math.log), rawLogProbs: probs.map(Math.log), labelMass: 0.95, choice: options[probs.indexOf(Math.max(...probs))], confidence: Math.max(...probs),
          } as ChoiceAnswer;
        }
        return { model: 'fake', answers, timingMs: { total: 1, perQuestion: {} }, tokens: { perQuestion: {}, images: 0 } };
      },
    };
    await runSnapChapters(s, adUnits, { detectAds: true, chunkPlan });
    // Each chunk's state (its text) appears as one unbroken run: assign, then its ad checks.
    const runs = order.filter((state, i) => i === 0 || order[i - 1] !== state);
    expect(runs.length).toBe(3);
    expect(new Set(runs).size).toBe(3);
    expect(order.length).toBeGreaterThan(3);
  });
});
