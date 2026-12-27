import { Component, EventEmitter, Output } from '@angular/core';
import { CommonModule } from '@angular/common';

interface ShortcutGroup {
  title: string;
  shortcuts: Shortcut[];
}

interface Shortcut {
  keys: string[];
  description: string;
}

@Component({
  selector: 'app-keyboard-shortcuts-dialog',
  standalone: true,
  imports: [CommonModule],
  template: `
    <div class="dialog-overlay" (click)="onOverlayClick($event)">
      <div class="dialog-container" (click)="$event.stopPropagation()">
        <div class="dialog-header">
          <h2>Keyboard Shortcuts</h2>
          <button class="close-btn" (click)="close.emit()">
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
              <path d="M18 6L6 18M6 6l12 12"/>
            </svg>
          </button>
        </div>

        <div class="dialog-content">
          <div class="shortcut-groups">
            @for (group of shortcutGroups; track group.title) {
              <div class="shortcut-group">
                <h3>{{ group.title }}</h3>
                <div class="shortcuts-list">
                  @for (shortcut of group.shortcuts; track shortcut.description) {
                    <div class="shortcut-row">
                      <div class="keys">
                        @for (key of shortcut.keys; track key; let last = $last) {
                          <kbd>{{ key }}</kbd>
                          @if (!last) {
                            <span class="separator">+</span>
                          }
                        }
                      </div>
                      <div class="description">{{ shortcut.description }}</div>
                    </div>
                  }
                </div>
              </div>
            }
          </div>
        </div>

        <div class="dialog-footer">
          <span class="hint">Press <kbd>?</kbd> or <kbd>Esc</kbd> to close</span>
        </div>
      </div>
    </div>
  `,
  styles: [`
    .dialog-overlay {
      position: fixed;
      top: 0;
      left: 0;
      right: 0;
      bottom: 0;
      background: var(--surface-scrim);
      display: flex;
      align-items: center;
      justify-content: center;
      z-index: 10000;
      backdrop-filter: blur(4px);
    }

    .dialog-container {
      background: var(--surface-pane);
      border: 1px solid var(--hairline-strong);
      border-radius: var(--radius-xl);
      max-width: 700px;
      width: 90%;
      max-height: 80vh;
      display: flex;
      flex-direction: column;
      box-shadow: var(--shadow-sheet);
    }

    .dialog-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      padding: 16px 20px;
      border-bottom: 1px solid var(--hairline);
    }

    .dialog-header h2 {
      margin: 0;
      font-size: var(--text-lg);
      font-weight: 600;
      color: var(--ink);
    }

    .close-btn {
      background: transparent;
      border: none;
      color: var(--ink-dim);
      cursor: default;
      padding: 4px;
      border-radius: 4px;
      display: flex;
      align-items: center;
      justify-content: center;
      transition: all 0.15s ease;
    }

    .close-btn:hover {
      color: var(--ink);
      background: var(--surface-hover);
    }

    .dialog-content {
      padding: 24px;
      overflow-y: auto;
      flex: 1;
    }

    .shortcut-groups {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(280px, 1fr));
      gap: 24px;
    }

    .shortcut-group h3 {
      margin: 0 0 12px 0;
      font-size: var(--text-xs);
      font-weight: 600;
      color: var(--ink-faint);
      text-transform: uppercase;
      letter-spacing: 0.08em;
    }

    .shortcuts-list {
      display: flex;
      flex-direction: column;
      gap: 8px;
    }

    .shortcut-row {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 16px;
      padding: 8px 0;
      border-bottom: 1px solid var(--hairline);
    }

    .shortcut-row:last-child {
      border-bottom: none;
    }

    .keys {
      display: flex;
      align-items: center;
      gap: 4px;
      flex-shrink: 0;
    }

    kbd {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      min-width: 24px;
      height: 22px;
      padding: 0 8px;
      background: var(--surface-raised);
      border: 1px solid var(--hairline-strong);
      border-radius: var(--radius-sm);
      font-family: var(--font-mono);
      font-size: var(--text-sm);
      font-weight: 500;
      color: var(--ink);
      box-shadow: var(--shadow-tab);
    }

    .separator {
      color: var(--ink-faint);
      font-size: var(--text-xs);
    }

    .description {
      color: var(--ink-dim);
      font-size: var(--text-md);
      text-align: right;
    }

    .dialog-footer {
      padding: 12px 20px;
      border-top: 1px solid var(--hairline);
      text-align: center;
    }

    .hint {
      color: var(--ink-faint);
      font-size: var(--text-sm);
    }

    .hint kbd {
      min-width: 24px;
      height: 22px;
      padding: 0 6px;
      font-size: 0.7rem;
    }
  `]
})
export class KeyboardShortcutsDialogComponent {
  @Output() close = new EventEmitter<void>();

  shortcutGroups: ShortcutGroup[] = [
    {
      title: 'Playback',
      shortcuts: [
        { keys: ['Space'], description: 'Play / Pause' },
        { keys: ['K'], description: 'Pause' },
        { keys: ['L'], description: 'Play forward (tap for speed)' },
        { keys: ['J'], description: 'Play backward (tap for speed)' },
        { keys: ['\u2190'], description: 'Skip back 5 seconds' },
        { keys: ['\u2192'], description: 'Skip forward 5 seconds' },
      ]
    },
    {
      title: 'Tools',
      shortcuts: [
        { keys: ['A'], description: 'Cursor tool (seek)' },
        { keys: ['R'], description: 'Range tool: drag a range to add a marker' },
        { keys: ['M'], description: 'Add marker at playhead' },
        { keys: ['Shift', 'M'], description: 'Add marker for selection' },
        { keys: ['Delete'], description: 'Remove the selected marker (also Backspace or \u2318X)' },
        { keys: ['N'], description: 'Snap to words on / off (Scout and the Cut Room)' },
        { keys: ['\u2325', 'drag'], description: 'Drag an edge with Snap to words the other way' },
      ]
    },
    {
      title: 'Selection',
      shortcuts: [
        { keys: ['Esc'], description: 'Clear selection / Close dialog' },
      ]
    },
    {
      title: 'Edit',
      shortcuts: [
        { keys: ['Ctrl', 'Z'], description: 'Undo (markers, sections, chapters, mutes, highlight)' },
        { keys: ['Ctrl', 'Shift', 'Z'], description: 'Redo' },
      ]
    },
    {
      title: 'View',
      shortcuts: [
        { keys: ['F'], description: 'Toggle fullscreen' },
        { keys: ['Ctrl', '+'], description: 'Zoom in timeline' },
        { keys: ['Ctrl', '-'], description: 'Zoom out timeline' },
        { keys: ['Ctrl', '0'], description: 'Reset zoom' },
      ]
    },
    {
      title: 'Export',
      shortcuts: [
        { keys: ['Ctrl', 'E'], description: 'Open export dialog' },
      ]
    },
    {
      title: 'Help',
      shortcuts: [
        { keys: ['?'], description: 'Show keyboard shortcuts' },
      ]
    }
  ];

  onOverlayClick(event: MouseEvent) {
    if (event.target === event.currentTarget) {
      this.close.emit();
    }
  }
}
