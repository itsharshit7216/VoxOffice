# VoxOffice (VoxBoard)

**VoxOffice** is a full-stack, **real-time collaborative meeting workspace** combining low-latency **WebRTC audio and video conferencing**, **screen sharing**, **CRDT-based collaborative editing**, a persistent **Meeting Files** library, and full tabbed **Word (`.docx`)** and **PowerPoint (`.pptx`)** editors. Engineered end-to-end with **TypeScript**, **React**, **Node.js**, **Express**, **WebSockets**, **Yjs**, **PostgreSQL (Supabase)**, **Deno Edge Functions**, and **Redis** for horizontal scalability and security.

---

## Tech Stack & Core Competencies

| Domain | Technologies & Concepts |
| --- | --- |
| **Languages** | TypeScript 5, JavaScript (ES Modules), SQL (PostgreSQL), HTML5, CSS3 |
| **Frontend** | React 18, Vite 6, Tailwind CSS, React Router v7, TipTap / ProseMirror, Lucide React, Responsive Design, Error Boundaries, Picture-in-Picture (PiP), Accessibility, Keyboard Shortcuts |
| **Real-Time & Media** | WebRTC (Mesh Audio & Video, Screen Sharing, STUN/ICE Signaling), Web Audio API, Web Speech API, WebSockets (`ws`), Yjs CRDT (`y-protocols`, `lib0`), Real-Time Presence & Awareness, Conflict Resolution |
| **Backend & Distributed Systems** | Node.js (>=20), Express.js, RESTful APIs, Supabase Edge Functions (Deno), Redis (`ioredis`, Pub/Sub Event Bus, Distributed Locks, Lua Rate Limiting, Caching), Graceful In-Memory Fallbacks |
| **Database & Cloud Storage** | PostgreSQL (Supabase), Row-Level Security (RLS), Relational Schema Design & Migrations, Supabase Auth, Supabase Realtime (Postgres Changes), Object Storage, Signed URLs, Audit Logging |
| **Document Engineering** | OOXML (`.docx` & `.pptx`), `mammoth`, `docx`, `pptxgenjs`, `JSZip`, `fast-xml-parser`, Multer, Bidirectional Import/Export & Layout Preservation |
| **Application Security** | JWT (HS256), Role-Based Access Control (RBAC), Per-File Controller Permissions, Single-Use WebSocket Tickets, CORS Allowlist, HTTP Security Headers, Secret Scanning, Zip-Bomb & Path Traversal Guards, Input Validation |
| **DevOps, Testing & CI/CD** | Git, GitHub Actions CI/CD, Automated Unit & Integration Testing (`node --test`), Pre-Commit Git Hooks, Type Checking (`tsc`), Docker, Vercel, Render |

---

## Architecture Highlights

- **Full-Stack Event-Driven Design**: React SPA frontend communicates over authenticated HTTPS REST endpoints, Supabase Edge Functions, and a persistent Node.js WebSocket server (`/ws`) with single-use ticket upgrades.
- **Glare-Free Bidirectional WebRTC Video & Audio**: Separate outgoing (`sendPeers`, `role: 'tx'`) and incoming (`recvPeers`, `role: 'rx'`) `RTCPeerConnection` maps isolate camera streaming from mesh voice (`VoiceEngine`) and screen sharing (`ScreenShareManager`), preventing SDP negotiation collisions and keeping remote videos active when toggling or switching local cameras.
- **Conflict-Free Collaborative Editing (CRDT)**: Yjs document synchronization (`docYdoc`, `slidesYdoc`) merges concurrent edits cleanly across connected clients and stores snapshots so file Controllers can execute deterministic cross-client **Undo** operations.
- **Multi-Instance Horizontal Scaling**: Optional Redis Pub/Sub relays room events, voice/camera presence updates (`PARTICIPANT_VOICE`, `PARTICIPANT_CAMERA`), and binary CRDT deltas (`DOC_YJS_UPDATE`, `SLIDES_YJS_UPDATE`) across Node.js server replicas with automatic in-memory fallback.
- **Least-Privilege Data Access**: PostgreSQL Row-Level Security policies, server-side authorization checks, isolated per-tab auth sessions, and snapshot redaction ensure invite links, waiting room admissions, emails, and audit logs remain restricted to authorized hosts.

---

## Key Features

### Voice, Video & Real-Time Conferencing
- **Pre-join audio, video & device check**: Mirrored live camera preview, microphone/camera/audio toggle pills, input/output/camera device selectors, editable display name, and host-only meeting title/invite controls.
- **Adaptive live meeting stage**: `Auto`, `Tiled`, `Spotlight`, and `Sidebar` layouts; WebRTC mesh audio with Priority Host Audio Ducking; live camera video feeds (mirrored for self, avatar fallback when off, `640×360 @ 24fps` ideal); push-to-talk (`Space`); mute (`M`); camera toggle (`V`); hand raise (`H`); screen sharing; emoji reactions; live speech captions & translation; and Picture-in-Picture mini-window with live video.
- **Workspace video continuity**: Compact floating camera strip during Word, PPT, and Screen Share collaboration (up to 4 active tiles, auto-shifting beside the right drawer), `Start video` / `Stop video` beside Unmute/Mute in the bottom bar, live camera status badges in Participants, camera device selector & `"Join meetings with camera off by default"` in Settings, and camera status/`V` shortcut in Troubleshooting.
- **Focused meeting UI & resilience**: Auto-hidden navigation chrome during calls, **LoaderOne** loading states, shared empty states, **Rejoin** toast notifications, real-time presence tracking (`LEAVE_MEETING`, heartbeats, disconnect grace window, stale remote-presence pruning, automatic camera-off reset on disconnect), exponential backoff reconnects, and React `ErrorBoundary` recovery.

### Persistent Meeting Files Library (`Files`)
- **Database-backed file management**: Persisted in Supabase `public.meeting_files` with RLS and accessible from both the meeting bottom bar and editor ribbons.
- **Non-destructive autosave**: Creating or importing a Word/PPT file saves the previous active file automatically so no work is lost.
- **Shared visibility & lifecycle controls**: Filter by `All`, `Word`, or `PPT` with owner/Controller badges, access indicators (`You control`, `Approval needed`, `Direct edit`, `View only`), pending approval counts, inline rename, and safe deletion (owner/host only when multiple files of that type remain).
- **Automatic ownership**: File creators and importers become the **Controller** with `requireApproval: true` by default.

### Role-Based Access Control & Controller Collaboration
- **Per-file single-Controller isolation**: Word and Slides independently track their active Controller (by participant ID and persistent `authUserId`). Clicking **Share window** grants Controller ownership and synchronizes viewers to that file; clicking **Stop showing** releases control so another participant can take over.
- **Approval workflow & local drafting**: Controller edits sync immediately to all peers. When approval is required, non-controller participants edit in an isolated local draft and submit changes via **Request Permission**.
- **Granular commit policies**: Inside the **Showing to all** popover, Controllers toggle **All users** vs **Selected users** and set per-user radio-button rules (**No approval needed** vs **Ask every time**).
- **CRDT merge & revert**: Approved edits merge cleanly into the live Yjs document (or stored file bytes if inactive) and capture rollback snapshots for Controller **Undo**.
- **Host-only privacy & moderation**: Host controls, **Add others**, invite links, waiting room admissions, and audit logs are hidden from non-host participants.

### Tabbed Word Ribbon (`WordWorkspace`)
- **File**: Open meeting files, import `.docx`, Print / Save PDF, live word/character/paragraph/read-time statistics.
- **Home**: Undo/Redo, Cut/Copy/Paste, **Format Painter**, font family & size (`8pt`–`48pt`, `A+`/`A-`), Bold/Italic/Underline/Strikethrough, **Subscript**, **Superscript**, inline Code, text color & multi-color highlights, Change Case (`AA`/`aa`/`Aa`), Clear Formatting, bullet & numbered lists, Indent/Outdent, alignment (Left/Center/Right/Justify), line spacing (`1.0×`–`2.0×`), quick styles (`Normal`, `H1`, `H2`, `H3`, `Quote`), and inline **Find & Replace**.
- **Insert**: Page Break (with print styling), horizontal rule, Table size picker + contextual controls (add/delete rows & columns, merge, split, header row toggle, cell shading, delete table), Image upload (`<= 2 MB`), Hyperlink, Code Block, Date & Time, and Symbol picker (`Ω`).
- **Layout**: Page width (`narrow`, `standard`, `wide`, `full`), margins (`compact`, `normal`, `wide`), columns (`1`–`3`), Portrait / Landscape.
- **Design**: Paper themes (`Classic`, `Warm`, `Soft Slate`), page borders (`none`, `thin`, `accent`), default document font.
- **Review**: Spell check toggle, inline review notes (`[Note: ...]`), live stats, and approval status.
- **View**: Zoom (`75%`–`150%`), Ruler toggle, Print Layout.

### Tabbed PowerPoint Ribbon & Slide Show (`SlideWorkspace`)
- **File**: Open meeting files, import `.pptx`, Print / PDF, slide & object counts.
- **Home**: New Slide layouts (`Title`, `Title + Content`, `Two Columns`, `Section Header`, `Blank`), Duplicate/Move/Delete Slide, typography & color controls, horizontal/vertical alignment, bullet toggle, fill/border colors, rotate (`±15°`), z-order (Bring to Front / Send to Back), Duplicate/Delete Element.
- **Insert**: Heading, Text Box, Date & Time, Slide Number, shapes (`Rect`, `Callout`, `Circle`, `Line`), Image upload, Table size picker + contextual `+Row`/`-Row`/`+Col`/`-Col`, Symbol picker (`Ω`).
- **Design**: Built-in themes (White, Slate, Cream, Sky, Emerald, Midnight, Deep Indigo), custom background color, **Apply to All Slides**, **Number All Slides**.
- **Transitions**: Per-slide `none`, `fade`, `slide`, and `zoom` transitions (Yjs-synced), Preview, and Apply to All.
- **Slide Show**: Fullscreen presentation mode (**From Beginning** / **From Current Slide**) with transitions, click-to-advance, and `Arrow`/`Space`/`Esc` navigation.
- **Review**: Laser pointer toggle, Speaker Notes toggle, and Controller/pending status.
- **View**: Zoom (`Fit`, `75%`, `100%`, `125%` with zoom-aware drag/resize and laser coordinates), Grid overlay, Filmstrip toggle, Notes toggle.

### Faithful `.docx` & `.pptx` Import / Export
- **Word (`.docx`)**: Combines OOXML (`word/styles.xml`, `word/document.xml`) parsing with `mammoth` to preserve underlines, highlights, strikethrough, alignment (`w:jc`), explicit run color/size/font, `colspan`/`rowspan`, shading, vertical alignment, borderless tables, and proportional column widths (`<= 760px`) with auto-compaction for wide tables. Smart header detection prevents body rows from being promoted to `tableHeader` when every row includes `<w:tblHeader/>`.
- **PowerPoint (`.pptx`)**: Uniform aspect-preserving centering into `1280×720` (no 4:3 stretching or clipping), recursive `p:grpSp` group transforms, `slideLayout`/`slideMaster` inheritance, `theme1.xml` color transforms (`lumMod`/`lumOff`/`tint`/`shade`) and fonts, per-element mixed-bold fidelity, `normAutofit` scaling, explicit `a:ln` borders, `p:cxnSp` connectors, table column widths & cell styles, and dynamic thumbnail scaling.
- **Cross-instance sync**: Imports produce self-contained Yjs state updates (`docUpdateBase64` / `slidesUpdateBase64`), apply immediately on the uploader's client, and broadcast across instances via Redis.

---

## Security & Hardening

- **Serverless Authorization (`supabase/functions/`)**:
  - `voxboard-profile` — authenticated profile retrieval and audio preference updates.
  - `voxboard-workspace` — workspace files, meeting history, contacts, host presets, and speech translation.
  - `voxboard-rooms` — room listing, creation, passcode verification, joining, session validation, and signed export URLs.
- **PostgreSQL & RLS**: Row-Level Security enabled across all `public.*` tables (`profiles`, `rooms`, `participants`, `room_documents`, `meeting_files`, `chat_messages`, `audit_logs`, `host_presets`), isolated `private.*` schema for secrets/tickets/rate limits, and governance triggers.
- **API & WebSocket Security (`server/`)**: Strict CORS origin allowlist, header-only authentication, single-use 60-second opaque WebSocket tickets (`POST /api/rooms/ws-ticket`), distributed rate limiting, and hardened HTTP headers: `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`, `Cross-Origin-Resource-Policy: same-origin`, and `Permissions-Policy: camera=(self), geolocation=(), payment=()`.
- **Upload & Input Validation**: ZIP magic-byte checks, CRC/entry-count/uncompressed-size zip-bomb mitigation, path traversal blocking, SVG rejection, `10 MB` document limit, `2 MB` inline image limit, `1 MB` JSON body limit, and `512 KB` WebSocket frame / pending-change limits.

---

## Environment Setup

Copy the template into a root `.env` file (never commit secrets):

```bash
cp .env.example .env
```

Required variables:
- `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY`
- `VITE_SUPABASE_URL`, `VITE_SUPABASE_PUBLISHABLE_KEY`
- `VOXBOARD_SECRET` (cryptographically strong random secret, min 32 characters)
- Optional: `REDIS_URL` (or `REDIS_HOST` / `REDIS_PASSWORD` / `REDIS_TLS=true`)

---

## Quick Start

```bash
npm install
npm run install:all
npm run dev
```

- Frontend (Vite dev server): `http://localhost:5173`
- Backend API & WebSocket server: `http://localhost:4000`

Production build & start:

```bash
npm run build
npm start
```

---

## Testing, Pre-Commit Hooks & CI/CD

| Script | Description |
| --- | --- |
| `npm run typecheck` | Run TypeScript static type checks for `client` and `server` |
| `npm run test:client` | Run client RBAC/permission and UI component unit tests |
| `npm run test:server` | Run server security, CORS, WebSocket ticket, Controller/Undo, presence, meeting-files, `.docx` & `.pptx` tests |
| `npm run test:build` | Run production build sanity tests |
| `npm run scan:secrets` | Scan repository files for leaked credentials or API keys |
| `npm run verify` | Run secret scan + fast builds + full test suite (`34` automated tests) |

- **Git Pre-Commit Hook (`.githooks/pre-commit`)**: Installed via `npm run prepare`. Scans staged files for secrets and conditionally typechecks, builds, and tests only modified workspaces (`client/` or `server/`) to keep commits fast while preventing regressions.
- **GitHub Actions (`.github/workflows/ci.yml`)**: Runs `npm run verify` on pushes and pull requests to `main` and `develop` (Node 22), and conditionally runs `deno check` + `deno test` when `supabase/functions/` changes.

---

## Project Structure

```text
voxboard/
├── .githooks/pre-commit             # Secret scanning + targeted build/test hook
├── .github/workflows/ci.yml         # Continuous Integration pipeline
├── client/                          # React 18 + TypeScript + Vite + Tailwind CSS
│   ├── src/
│   │   ├── pages/                   # Auth, Home, History, System, PreJoin, Architecture
│   │   ├── components/
│   │   │   ├── layout/              # AppSidebar
│   │   │   ├── meeting/             # MeetingRoom, MeetingBottomBar, MeetingFilesPanel,
│   │   │   │                        # WordWorkspace, WordRibbon, docFormattingExtensions,
│   │   │   │                        # SlideWorkspace, SlideRibbon, ShareFileButton,
│   │   │   │                        # PendingChangesBanner, UsersStageGrid, Chat/Host/People panels
│   │   │   └── ui/                  # LoaderOne, EmptyState, ErrorBoundary, sidebar primitives
│   │   ├── services/                # Edge/REST API client, Supabase, RoomRealtimeClient, Voice, Camera, ScreenShare
│   │   ├── lib/                     # Shared RBAC & permission helpers
│   │   └── types/
│   └── tests/                       # Client permission & UI tests
├── server/                          # Node.js + Express + ws + Yjs + Supabase + Redis
│   ├── src/
│   │   ├── config/                  # Environment, Supabase client, Redis Pub/Sub
│   │   ├── middleware/              # Authentication & distributed rate limiting
│   │   ├── repositories/            # Supabase PostgreSQL & Storage repository (incl. meeting_files)
│   │   ├── routes/                  # Health, Auth, Rooms, Import/Export, Workspace
│   │   ├── services/                # room, office (.docx/.pptx), templates, yjsRevert, wsTicket, redisCache
│   │   └── ws/                      # WebSocket upgrade handler
│   └── tests/                       # Security, collaboration, presence, files, docx & pptx tests
├── supabase/
│   ├── functions/                   # Deno Edge Functions (profile, workspace, rooms) + shared helpers & tests
│   └── README.md                    # Database & Edge Function security notes
├── scripts/secret-scan.mjs          # Automated secret scanner for hooks & CI
├── tests/build.test.mjs             # Build verification tests
├── Dockerfile
├── render.yaml
└── vercel.json
```

---

## Deployment

- **Frontend (Vercel)**: Automatically builds and deploys `client/` from `main` via [`vercel.json`](vercel.json).
- **Realtime Server (Render / Railway / Fly.io / Docker)**: Deploy `server/` as a persistent Node.js container using [`render.yaml`](render.yaml) or [`Dockerfile`](Dockerfile) so WebSockets (`/ws`), Yjs CRDT collaboration, WebRTC signaling, and `.docx`/`.pptx` import/export run without serverless timeouts. Redeploy `server/` whenever backend files change.
- **Supabase**: Manage PostgreSQL migrations (including `public.meeting_files` RLS) and deploy Deno Edge Functions from `supabase/functions/`.
