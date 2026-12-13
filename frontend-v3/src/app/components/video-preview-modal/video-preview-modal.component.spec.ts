import { TestBed } from '@angular/core/testing';
import { PreviewItem, VideoPreviewModalComponent } from './video-preview-modal.component';

const item = (id: string): PreviewItem => ({ id, name: `${id}.mp4`, videoId: id, mediaType: 'video/mp4' });

describe('VideoPreviewModalComponent', () => {
  it('shows the video asked for, even when its list arrives after it (Collections after the Library)', () => {
    const modal = TestBed.createComponent(VideoPreviewModalComponent).componentInstance;
    modal.previewItems = [item('lib1'), item('lib2')];
    modal.selectedId = 'lib2';
    expect(modal.currentItem()?.id).toBe('lib2');

    // Space in a collection: its video is not in the Library's list yet...
    modal.selectedId = 'coll1';
    // ...and the collection's list comes next: the preview moves to it, not the last video shown.
    modal.previewItems = [item('coll0'), item('coll1')];
    expect(modal.currentItem()?.id).toBe('coll1');
  });
});
