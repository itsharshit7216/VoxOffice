# VoxOffice (VoxBoard)

**VoxOffice** is a low-bandwidth, voice-first collaborative meeting workspace built with a **Mirror Liquid Glass** UI, **Controller-based real-time collaboration**, a persistent **Meeting Files** library, and full tabbed **Word (`.docx`)** and **PowerPoint (`.pptx`)** editors. Zero ML/AI — 100% deterministic TypeScript engineering.

---

## Key Features

### Voice & Live Meeting Experience
- **Pre-join audio & device check** with editable display name, host-only meeting title/invite controls, and microphone/headphone verification.
- **Live meeting stage** with `Auto`, `Tiled`, `Spotlight`, and `Sidebar` layouts, WebRTC mesh audio, Priority Host Audio Ducking, push-to-talk (`Space`), mute (`M`), hand raise (`H`), screen sharing, emoji reactions, live speech captions & translation, and Picture-in-Picture mini-window.
- **Clean meeting chrome**: Sidebar and navbar automatically hide when a meeting starts; minimal **LoaderOne** loading states and shared empty states appear across views; a **Rejoin** toast appears after leaving a call.
- **Real-time presence & resilience**: Accurate online/offline tracking (`LEAVE_MEETING`, heartbeat + disconnect grace window, stale remote-presence pruning), per-tab isolated Supabase auth sessions (so multiple accounts can run in separate browser tabs), exponential backoff reconnects, and React `ErrorBoundary` recovery around the meeting room and editors.

### Shared Meeting Files Library (`Files`)
- **Persistent per-meeting library** backed by Supabase `public.meeting_files` (with RLS) and accessible from the **Files** button in the meeting bottom bar and inside both editors.
- **Every created or imported file is saved automatically** (Word & PPT), preserving the previous active file so no work is lost.
- **Everyone in the meeting can see and open all meeting files**, filtered by `All`, `Word`, or `PPT`, with owner/Controller badges, access status (`You control`, `Approval needed`, `Direct edit`, `View only`), pending approval counts, inline rename, and safe deletion (owner/host only when more than one file of that type remains).
- **Automatic creator ownership**: Whoever creates or imports a file becomes its **Controller** with `requireApproval: true` by default.

### Controller-Based Real-Time Collaboration
- **Per-file Controller isolation**: Word and Slides each track their own single Controller (by participant ID and persistent `authUserId`). Clicking **Share window** makes you the Controller and syncs everyone to that file; clicking **Stop showing** releases control so another participant can take over.
- **Direct Controller sync & participant local drafts**: Edits by the Controller sync live to every participant. When approval is required, other participants work in a private local draft and click **Request Permission** to submit changes for review.
- **Flexible per-user approval controls**: Inside the **Showing to all** menu, the Controller chooses **All users** vs **Selected users** and sets radio-button commit rules per participant (**No approval needed** vs **Ask every time**).
- **CRDT Merge & Undo**: Approved changes merge cleanly into the live Yjs document (or directly into the stored file if another file is active) and record a snapshot so the Controller can **Undo** the latest committed change across all connected screens.
- **Host-only privacy**: Host controls, **Add others**, invite links, waiting room admissions, and audit logs are hidden from non-hosts.

### Tabbed Word Ribbon (`WordWorkspace`)
- **File**: Open meeting files, import `.docx`, Print / Save PDF, live word/character/paragraph/read-time stats.
- **Home**: Undo/Redo, Cut/Copy/Paste, **Format Painter**, font family & size (`8pt`–`48pt`, `A+`/`A-`), Bold/Italic/Underline/Strikethrough, **Subscript**, **Superscript**, inline Code, text color & multi-color highlights, Change Case (`AA`/`aa`/`Aa`), Clear Formatting, bullet & numbered lists, Indent/Outdent, alignment (Left/Center/Right/Justify), line spacing (`1.0×`–`2.0×`), quick styles (`Normal`, `H1`, `H2`, `H3`, `Quote`), and inline **Find & Replace**.
- **Insert**: Page Break (with print break styling), horizontal line, Table size picker + contextual tools (add/delete rows & columns, merge, split, toggle header row, cell shading, delete table), Image upload (`<= 2 MB`), Hyperlink, Code Block, Date & Time, and Symbol picker (`Ω`).
- **Layout**: Page width (`narrow`, `standard`, `wide`, `full`), margins (`compact`, `normal`, `wide`), columns (`1`–`3`), Portrait / Landscape.
- **Design**: Paper themes (`Classic`, `Warm`, `Soft Slate`), page border (`none`, `thin`, `accent`), default document font.
- **Review**: Spell check toggle, inline review note insertion (`[Note: ...]`), live stats, and approval status.
- **View**: Zoom (`75%`–`150%`), Ruler toggle, Print Layout.

### Tabbed PowerPoint Ribbon & Slide Show (`SlideWorkspace`)
- **File**: Open meeting files, import `.pptx`, Print / PDF, slide & object counts.
- **Home**: New Slide layouts (`Title`, `Title + Content`, `Two Columns`, `Section Header`, `Blank`), Duplicate/Move/Delete Slide, font family/size/bold/italic/underline/color, alignment, vertical alignment, bullet toggle, fill/border colors, rotate (`±15°`), Bring to Front / Send to Back, Duplicate/Delete Element.
- **Insert**: Heading, Text Box, Date & Time, Slide Number, shapes (`Rect`, `Callout`, `Circle`, `Line`), Image upload, Table size picker + contextual `+Row`/`-Row`/`+Col`/`-Col`, Symbol picker (`Ω`).
- **Design**: Built-in themes (White, Slate, Cream, Sky, Emerald, Midnight, Deep Indigo), custom background color, **Apply to All Slides**, **Number All Slides**.
- **Transitions**: Per-slide `none`, `fade`, `slide`, and `zoom` transitions (Yjs-synced), Preview, and Apply to All.
- **Slide Show**: Fullscreen presentation overlay (**From Beginning** or **From Current Slide**) with slide transitions, click-to-advance, and `Arrow`/`Space`/`Esc` controls.
- **Review**: Laser pointer toggle, Speaker Notes toggle, and Controller/pending status.
- **View**: Zoom (`Fit`, `75%`, `100%`, `125%` with zoom-aware drag/resize and laser coords), Grid overlay, Filmstrip toggle, Notes toggle.

### Faithful `.docx` & `.pptx` Import / Export
- **Word (`.docx`)**: Parses OOXML (`word/styles.xml` + `word/document.xml`) alongside `mammoth` to preserve underlines, highlights, strikethrough, alignment (`w:jc`), explicit run color/size/font, `colspan`/`rowspan`, shading, vertical alignment, borderless tables, and proportional column widths scaled to fit the page (`<= 760px`) with auto-compaction for wide tables. Smart header detection keeps body rows as normal `tableCell`s even when Word/Google Docs mark every row with `<w:tblHeader/>`.
- **PowerPoint (`.pptx`)**: Uniform aspect-preserving centering into `1280×720` (no 4:3 stretching or clipping), recursive `p:grpSp` group transforms, `slideLayout`/`slideMaster` background & placeholder inheritance, `theme1.xml` color transforms (`lumMod`/`lumOff`/`tint`/`shade`) and fonts, per-element mixed-bold accuracy, `normAutofit` font scaling, explicit `a:ln` borders, `p:cxnSp` connectors, table column widths & cell styles, and dynamic thumbnail scaling.
- **Cross-instance sync**: Imports return self-contained Yjs state updates (`docUpdateBase64` / `slidesUpdateBase64`), apply immediately on the uploader's client, and relay via Redis (`DOC_YJS_UPDATE` / `SLIDES_YJS_UPDATE`).

---

## Security & Architecture

- **Server-side authority via Supabase Edge Functions (`supabase/functions/`)**:
  - `voxboard-profile` — profile reads and audio preference updates.
  - `voxboard-workspace` — workspace files, meeting history, contacts, host presets, and speech translation.
  - `voxboard-rooms` — room listing, creation, passcode verification, joining, session validation, and signed export URLs.
- **Hardened Postgres & RLS**: Row-Level Security enabled on all `public.*` tables (`profiles`, `rooms`, `participants`, `room_documents`, `meeting_files`, `chat_messages`, `audit_logs`, `host_presets`), private secrets/tickets/rate-limits schema (`private.*`), and host-protected governance triggers.
- **Node Realtime Server (`server/`)**: Express + `ws` + Yjs handling WebRTC signaling, collaborative CRDT sync, multi-file management, `.docx`/`.pptx` import/export, strict CORS allowlist, security headers, single-use 60-second opaque WebSocket tickets (`POST /api/rooms/ws-ticket`), and header-only auth.
- **Redis Scaling & Fallbacks**: Optional `ioredis` Pub/Sub cross-instance event sync, Lua distributed rate limiting, distributed room locks, and caching — automatically falling back to in-memory mode when Redis env vars are omitted.
- **Upload & Archive Guards**: ZIP signature validation, CRC/entry-count/uncompressed-size zip-bomb checks, path traversal rejection, SVG rejection, `10 MB` doc limit, `2 MB` inline image limit, `1 MB` JSON limit, and `512 KB` pending-change / WS frame guards.

---

## Environment Setup

Copy the template and fill in your credentials in a root `.env` file (never commit `.env`):

```bash
cp .env.example .env
```

Required variables:
- `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY`
- `VITE_SUPABASE_URL`, `VITE_SUPABASE_PUBLISHABLE_KEY`
- `VOXBOARD_SECRET` (strong random secret, min 32 chars)
- Optional: `REDIS_URL` (or `REDIS_HOST` / `REDIS_PASSWORD` / `REDIS_TLS=true`)

---

## Quick Start

```bash
npm install
npm run install:all
npm run dev
```

- Frontend (Vite): `http://localhost:5173`
- Backend API & WebSocket: `http://localhost:4000`

Production build & start:

```bash
npm run build
npm start
```

---

## Testing, Pre-Commit Hooks & CI/CD

| Script | Description |
| --- | --- |
| `npm run typecheck` | Type-check `client` and `server` TypeScript projects |
| `npm run test:client` | Run client permission & UI component tests |
| `npm run test:server` | Run server security, CORS, WS ticket, controller/undo, presence, meeting-files, `.docx` & `.pptx` tests |
| `npm run test:build` | Run build verification tests |
| `npm run scan:secrets` | Scan repository files for leaked secrets |
| `npm run verify` | Run secret scan + fast builds + all tests (`34+` tests across client/server suites) |

- **Local Git Hook (`.githooks/pre-commit`)**: Enabled automatically via `npm run prepare`. Scans staged files for secrets and conditionally typechecks/builds/tests only the workspace (`client/` or `server/`) that changed so commits stay fast while blocking broken builds.
- **GitHub Actions (`.github/workflows/ci.yml`)**: Runs `npm run verify` on pushes/PRs to `main` and `develop` (Node 22), and conditionally runs `deno check` + `deno test` when `supabase/functions/` changes.

---

## Project Structure

```text
voxboard/
├── .githooks/pre-commit             # Fast secret scan + targeted build/test hook
├── .github/workflows/ci.yml         # CI verification workflow
├── client/                          # React + TypeScript + Vite + Tailwind
│   ├── src/
│   │   ├── pages/                   # Auth, Home, History, System, PreJoin, Architecture
│   │   ├── components/
│   │   │   ├── layout/              # AppSidebar
│   │   │   ├── meeting/             # MeetingRoom, MeetingBottomBar, MeetingFilesPanel,
│   │   │   │                        # WordWorkspace, WordRibbon, docFormattingExtensions,
│   │   │   │                        # SlideWorkspace, SlideRibbon, ShareFileButton,
│   │   │   │                        # PendingChangesBanner, UsersStageGrid, Chat/Host/People panels
│   │   │   └── ui/                  # LoaderOne, EmptyState, ErrorBoundary, sidebar primitives
│   │   ├── services/                # Edge/REST API client, Supabase, RoomRealtimeClient, Voice, ScreenShare
│   │   ├── lib/                     # Shared permissions helpers
│   │   └── types/
│   └── tests/                       # Client permission & UI tests
├── server/                          # Node.js + Express + ws + Yjs + Supabase + Redis
│   ├── src/
│   │   ├── config/                  # Env, Supabase, Redis Pub/Sub
│   │   ├── middleware/              # Auth & distributed rate limiting
│   │   ├── repositories/            # Supabase Postgres & Storage repository (incl. meeting_files)
│   │   ├── routes/                  # Health, Auth, Rooms, Import/Export, Workspace
│   │   ├── services/                # room, office (.docx/.pptx), templates, yjsRevert, wsTicket, redisCache
│   │   └── ws/                      # WebSocket upgrade handler
│   └── tests/                       # Security, collaboration, presence, files, docx & pptx tests
├── supabase/
│   ├── functions/                   # Deno Edge Functions (profile, workspace, rooms) + shared helpers & tests
│   └── README.md                    # Security migration notes
├── scripts/secret-scan.mjs          # Pre-commit & CI secret scanner
├── tests/build.test.mjs             # Build sanity checks
├── Dockerfile
├── render.yaml
└── vercel.json
```

---

## Deployment

- **Frontend (Vercel)**: Deploys `client/` automatically from `main` using [`vercel.json`](vercel.json).
- **Realtime Server (Render / Railway / Fly.io / Docker)**: Deploy `server/` as a persistent Node container using [`render.yaml`](render.yaml) or [`Dockerfile`](Dockerfile) so WebSockets (`/ws`), Yjs collaboration, and `.docx`/`.pptx` import/export run without serverless limits. Redeploy the backend whenever `server/` changes.
- **Supabase**: Host database migrations (including `public.meeting_files` RLS) and deploy Edge Functions from `supabase/functions/`.
