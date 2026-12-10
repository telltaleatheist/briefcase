# Briefcase - Project Overview for Claude

Briefcase is a professional media library manager desktop application with AI-powered video analysis capabilities. It's built as an Electron app with Angular frontend and NestJS backend.

## Tech Stack

- **Frontend**: Angular 17 (in `frontend-v3/`)
- **Backend**: NestJS with TypeScript (in `backend/`)
- **Desktop**: Electron with TypeScript (in `electron/`)
- **Database**: SQLite via better-sqlite3
- **AI Integration**: Crucible only (a local or LAN AI server: its own models, plus Claude / OpenAI / Ollama as upstreams it proxies). No Crucible, no AI; everything else still works

## Project Structure

```
Briefcase/
├── backend/             # NestJS API server
│   └── src/
│       ├── database/    # SQLite database service
│       ├── ffmpeg/      # Video processing with FFmpeg
│       ├── queue/       # Task queue management
│       ├── crucible/    # Crucible client: registry, readiness, llm, asr
│       ├── ai-analysis/ # AI video analysis
│       └── saved-links/ # Save-for-later feature
├── electron/            # Electron main process
│   ├── main.ts          # App entry point
│   ├── preload.ts       # Context bridge for renderer
│   ├── services/        # Window, Backend, Update services
│   └── ipc/             # IPC handlers
├── frontend-v3/         # Angular frontend
│   └── src/app/
│       ├── pages/       # Route pages (library, settings)
│       ├── components/  # UI components
│       ├── services/    # Angular services
│       └── models/      # TypeScript interfaces
├── utilities/           # Binaries (yt-dlp, ffmpeg)
├── scripts/             # Build and packaging scripts
└── shared/              # Shared TypeScript types
```

## Key Architecture

### Electron IPC Flow
1. **Preload script** (`electron/preload.ts`) exposes APIs to renderer via contextBridge
2. **IPC handlers** (`electron/ipc/ipc-handlers.ts`) handle main process operations
3. **ElectronService** (`frontend-v3/.../electron.service.ts`) wraps IPC calls in Angular

### Frontend Services (frontend-v3/src/app/services/)
- `library.service.ts` - Video library CRUD operations
- `video-processing.service.ts` - Queue video processing tasks
- `websocket.service.ts` - Real-time updates from backend
- `electron.service.ts` - Electron IPC wrapper
- `navigation.service.ts` - App navigation state

### Backend Services (backend/src/)
- `database/` - SQLite operations, video metadata, libraries
- `ffmpeg/ffmpeg.service.ts` - Video encoding, thumbnails, waveforms
- `queue/` - Task queue with progress tracking
- `crucible/` - The Crucible client: server registry and pairing, `readiness.service.ts` (ready / starting / unreachable / not-installed / not-configured, pushed on Socket.IO), `llm/` (chat), `asr/` (transcription)
- `analysis/` - LLM-based video content analysis (chapters on the snap engine in `scorer/`, flags in `flag-highlights.ts`), all through Crucible

### Key Components (frontend-v3/src/app/components/)
- `cascade/` - Grid/list view for video library
- `video-editor/` - Full video editor with timeline
- `queue-tab/` - Processing queue management
- `save-for-later-tab/` - Bookmarked links
- `library-manager-modal/` - Library settings
- `crucible-readiness/` - Crucible prompt and status indicator; AI actions are gated on readiness

## Development Commands

```bash
# Install all dependencies
npm run install:all

# Development mode
npm run dev              # Build and start Electron
npm run dev:backend      # Just backend with hot reload
npm run dev:frontend     # Just frontend with watch

# Building
npm run build:all        # Full production build
npm run build:fast       # Quick dev build

# Packaging
npm run package:mac-arm64  # macOS ARM64 DMG
npm run package:mac-x64    # macOS Intel DMG
npm run package:win-x64    # Windows installer
```

## Database Schema

Videos are stored per-library in SQLite databases at:
`~/Library/Application Support/briefcase/libraries/{library_id}/library.db`

Key tables:
- `videos` - Video metadata (filePath, duration, title, etc.)
- `analysis` - AI analysis results (JSON in `content` column)
- `chips` - Tags/categories for videos
- `tabs` - Custom video collections

## Common Tasks

### Adding a new IPC handler
1. Add handler in `electron/ipc/ipc-handlers.ts`
2. Expose in `electron/preload.ts` interface and contextBridge
3. Add method to `frontend-v3/.../electron.service.ts`

### Adding a new backend endpoint
1. Create/update controller in `backend/src/{module}/`
2. Add service method if needed
3. Call from frontend via HttpClient

### Adding a new component
1. Generate with `npx ng generate component components/{name}`
2. Components are standalone by default
3. Import into parent component's imports array

## Video Editor

The video editor (`components/video-editor/`) supports:
- Timeline with waveform visualization
- Section markers from AI analysis
- Custom markers with categories
- Export clips/selections
- Fullscreen mode
- Opens in a separate window (popout mode)

## AI Analysis Flow

1. Video added to queue with `ai-analyze` task
2. Transcription runs as a Crucible `asr` job (no local whisper)
3. Chapters come from the snap scorer; flags are the clip-worthy moments the flags model marks, one ~15-minute stretch per question (`analysis/flag-highlights.ts`); text tasks run on Crucible (its own model, or Claude/OpenAI/Ollama upstreams through it)
4. Analysis stored in `analysis` table as JSON
5. Frontend displays sections on video timeline

If Crucible is not ready, AI actions are refused (409 `crucible_required`) and queued AI tasks park until it is back; see `docs/crucible-migration-plan.md` (P7 as built).

## Code Conventions

### Dialogs
No `window.confirm`, `alert` or `prompt`, and no native Electron message boxes for questions (Owen, 2026-12-07: "we use custom modals, no js alerts"). Ask with `ConfirmDialogService.confirm({...})` from `ui/confirm/` (the delete-items modal's look: icon, title, message, Cancel beside the action; `tone: 'danger'` for destructive actions). Report failures with `NotificationService`, not an alert.

### Time Formatting
All timestamps in the UI must use the `HH:MM:SS` format (always showing hours with leading zeros). Example: `00:05:32` for 5 minutes and 32 seconds.

For components that require millisecond precision (like the video editor timeline), use `HH:MM:SS.mm` format. Example: `00:05:32.45`.

The standard `formatTime` function signature:
```typescript
formatTime(seconds: number): string {
  const hours = Math.floor(seconds / 3600);
  const mins = Math.floor((seconds % 3600) / 60);
  const secs = Math.floor(seconds % 60);
  return `${hours.toString().padStart(2, '0')}:${mins.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')}`;
}
```

## Notes

- The app runs backend on a dynamic port (finds available port)
- Frontend served from backend in packaged app
- Binaries (ffmpeg, yt-dlp) downloaded into `utilities/` by the first-run wizard; AI runtimes come from Crucible
- Settings stored via electron-store (not in SQLite)
- Briefcase updates itself with `@owen/app-updater` (vendored in `vendor/`; wiring in `electron/update/`, the title bar's "Check for updates" / "Update X" button). Releases live wherever the catalog says (`app-updater.json`), and nothing installs until a person presses Update. To ship a change: commit, then `npm run deploy` on the Mac (`docs/RELEASING.md`)
- yt-dlp is a component, not part of the app: `npm run binaries:ytdlp` publishes a newer one and every copy installs it at its next start (`docs/RELEASING.md`). YouTube downloads walk the attempts in `backend/src/downloader/youtube-attempts.ts`; never pin a single client
- **Versions are counted from commit subjects, never edited by hand**: `<major>.<features>.<fixes>` (`scripts/app-version.js`). package.json `"version"` stays `"<major>.0.0"` and changes only when Owen says to iterate. A commit whose subject starts `feat:` or `feat(<area>):` is a feature (something a person can now do that they couldn't before) and raises the middle number; every other commit (fixes, style, refactors, docs, tooling) raises the last. When in doubt, it is not `feat`
