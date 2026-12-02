import { TestBed } from '@angular/core/testing';
import { VideoItem } from '../../../models/video.model';
import { LibraryRowComponent, rowSubline } from './library-row.component';

describe('LibraryRowComponent', () => {
  const video = (extra: Partial<VideoItem>) => ({ id: 'v1', name: '2026-12-02 joe rogan.mp4', ...extra }) as VideoItem;

  function render(v: VideoItem) {
    const fixture = TestBed.createComponent(LibraryRowComponent);
    fixture.componentRef.setInput('video', v);
    fixture.componentRef.setInput('title', 'joe rogan');
    fixture.detectChanges();
    return fixture;
  }

  it('a suggested title is offered with Edit, which opens the rename box without selecting the row', () => {
    const fixture = render(video({ suggestedTitle: 'joe rogan - odd that progressives accept islam' }));
    const edit = fixture.nativeElement.querySelector('.sub-edit') as HTMLButtonElement;
    expect(edit.textContent?.trim()).toBe('Edit');

    let opened = 0;
    fixture.componentInstance.editTitle.subscribe(() => opened++);
    const rowClick = jasmine.createSpy('row click');
    fixture.nativeElement.addEventListener('click', rowClick);
    edit.click();
    expect(opened).toBe(1);
    expect(rowClick).not.toHaveBeenCalled();
  });

  it('no Edit when the line is not a suggestion: the site, a problem, a duplicate warning', () => {
    for (const v of [
      video({ sourceUrl: 'https://www.reddit.com/r/x/comments/1/flying_nuns/' }),
      video({ errorMessage: 'Download failed', tags: ['download-failed'] }),
      video({ suggestedTitle: '⚠️ Duplicate of another video' }),
    ]) {
      expect(render(v).nativeElement.querySelector('.sub-edit')).toBeNull();
    }
    expect(rowSubline(video({ suggestedTitle: '⚠️ Duplicate of another video' }))).toEqual({ text: 'Duplicate of another video', tone: 'warn' });
  });
});
