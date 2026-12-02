import { keepTextOutOfPick, setMarqueeTextLock } from './pick-text-selection';

describe('picking items never highlights text', () => {
  let row: HTMLElement;
  let input: HTMLInputElement;

  beforeEach(() => {
    // Start clean whatever ran before: a text field left focused owns the selection, so a range
    // added to the page reads back empty; a marquee lock left on would block selecting at all.
    (document.activeElement as HTMLElement | null)?.blur();
    setMarqueeTextLock(false);
    window.getSelection()?.removeAllRanges();
    row = document.createElement('div');
    row.textContent = 'Transcribe failed: word 5444 starts before the word before it';
    input = document.createElement('input');
    row.appendChild(input);
    document.body.appendChild(row);
  });

  afterEach(() => {
    row.remove();
    setMarqueeTextLock(false);
    window.getSelection()?.removeAllRanges();
  });

  function press(target: EventTarget, init: MouseEventInit): MouseEvent {
    const event = new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0, ...init });
    target.addEventListener('mousedown', e => keepTextOutOfPick(e as MouseEvent), { once: true });
    target.dispatchEvent(event);
    return event;
  }

  function highlightRow(): void {
    const range = document.createRange();
    range.selectNodeContents(row.firstChild!);
    window.getSelection()!.addRange(range);
  }

  it('a shift-, ⌘- or ctrl-click on a row starts no text selection and drops the highlight left over', () => {
    for (const mod of [{ shiftKey: true }, { metaKey: true }, { ctrlKey: true }]) {
      highlightRow();
      expect(press(row, mod).defaultPrevented).toBeTrue();
      expect(window.getSelection()!.toString()).toBe('');
    }
  });

  it('a plain click or drag still selects text, so an error can be copied', () => {
    highlightRow();
    expect(press(row, {}).defaultPrevented).toBeFalse();
    expect(window.getSelection()!.toString()).toContain('Transcribe failed');
  });

  it('a modified click in a text field keeps its own behaviour', () => {
    expect(press(input, { shiftKey: true }).defaultPrevented).toBeFalse();
  });

  it('a marquee drag locks text selection page-wide until it ends', () => {
    highlightRow();
    setMarqueeTextLock(true);
    expect(document.body.classList).toContain('marquee-selecting');
    expect(window.getSelection()!.toString()).toBe('');
    setMarqueeTextLock(false);
    expect(document.body.classList).not.toContain('marquee-selecting');
  });
});
