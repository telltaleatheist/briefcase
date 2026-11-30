import { aspectSummary, loudnessSummary, recipeHint, recipeNumbers, recipeSteps } from './recipe';

describe('recipeSteps', () => {
  it('offers the steps in the order they run', () => {
    expect(recipeSteps('library', { offerAlignWords: true })).toEqual(['fix-aspect-ratio', 'normalize-audio', 'transcribe', 'align-words', 'ai-analyze']);
  });

  it('never offers Align Words to a new download, and the library only when a video needs it', () => {
    expect(recipeSteps('add', { offerAlignWords: true })).not.toContain('align-words');
    expect(recipeSteps('library')).toEqual(['fix-aspect-ratio', 'normalize-audio', 'transcribe', 'ai-analyze']);
    expect(recipeSteps('queued', { offerAlignWords: true })).toContain('align-words');
  });

  it('narrows to the steps one video has not had, still in run order', () => {
    expect(recipeSteps('library', { only: ['ai-analyze', 'normalize-audio'] })).toEqual(['normalize-audio', 'ai-analyze']);
    expect(recipeSteps('library', { only: [] })).toEqual([]);
  });
});

describe('recipeNumbers', () => {
  it('numbers the cards in run order, after a Trim card when there is one', () => {
    expect(recipeNumbers(['normalize-audio', 'transcribe'], true)).toEqual(['1', '2']);
    expect(recipeNumbers(['normalize-audio', 'transcribe'], true, 2)).toEqual(['2', '3']);
  });

  it('marks steps to add to a video with +', () => {
    expect(recipeNumbers(['align-words'], false)).toEqual(['+']);
  });
});

describe('recipeHint', () => {
  it('says how many are already transcribed or analyzed', () => {
    expect(recipeHint('transcribe', 5, 2)).toBe('3 of 5 already transcribed');
    expect(recipeHint('ai-analyze', 5, 0)).toBe('5 of 5 already analyzed');
    expect(recipeHint('transcribe', 5, 5)).toBeNull();
  });

  it('says how many need the other steps, and none', () => {
    expect(recipeHint('normalize-audio', 5, 3)).toBe('3 need it');
    expect(recipeHint('align-words', 4, 0)).toBe('none need it');
    expect(recipeHint('fix-aspect-ratio', 4, 4)).toBeNull();
  });

  it('says nothing for one video or an unknown count', () => {
    expect(recipeHint('transcribe', 1, 0)).toBeNull();
    expect(recipeHint('normalize-audio', 5, undefined)).toBeNull();
  });
});

describe('step summaries', () => {
  it('reads the aspect and loudness settings', () => {
    expect(aspectSummary({ targetRatio: 'auto', stripBlackBars: true })).toBe('Auto · strip black bars');
    expect(aspectSummary({ targetRatio: '9:16' })).toBe('9:16');
    expect(loudnessSummary({ targetLevel: -16 })).toBe('−16 LUFS');
    expect(loudnessSummary({})).toBe('−14 LUFS');
  });
});
