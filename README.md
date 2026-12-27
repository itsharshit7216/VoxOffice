# VoxOffice (VoxBoard) — Enterprise Voice-First Collaborative Meeting Platform

VoxOffice upgrades passive meetings into an **active, low-bandwidth, voice-first enterprise workspace** with a Mirror Liquid Glass interface, full **Host Controller** governance, and real-time collaborative **Word (`.docx`)** documents and **PowerPoint (`.pptx`)** slide decks. Zero ML/AI — 100% deterministic full-stack TypeScript engineering.

## Key Capabilities

- **Voice & Meeting Experience**: Pre-join audio/device check with live editable **Joined as** display name and Host **Meeting name**, participant grid stage (`Auto`, `Tiled`, `Spotlight`, `Sidebar`), WebRTC audio + Priority Host Audio Ducking, screen sharing, emoji reactions, live speech captions & translation, Picture-in-Picture mini-window, and upper-right **Rejoin** toast after leaving a call.
- **Real-Time Collaborative Tools**: CRDT-synchronized **Word (`WordWorkspace`)** via TipTap + Yjs and **Slides (`SlideWorkspace`)** with canvas editing, shapes, tables, images, laser pointer, and `.docx`/`.pptx` import & export.
- **Host Authorizations**: Waiting room admission, force-mute, role transfers, meeting duration end-time controls (`Till ended`, `1 hr`, `2 hr`, `3 hr`), room-wide & per-participant **Tools (`Word` & `PPT`)** permissions, lock controls, 30-minute idle room auto-close, and live Host audit log.
- **Production Persistence, Caching & Guardrails**: Supabase Auth/Postgres/Storage + Redis (`ioredis` TLS/TCP) distributed Lua rate limiting, profile/room/translation caching, cross-instance Pub/Sub event sync, distributed room finalization locks, and upload size guards (`10 MB` docs, `1 MB` JSON, `512 KB` WS frames).

## Environment Setup

A single root `.env` file configures both frontend (`VITE_*`) and backend workspaces:

```bash
cp .env.example .env
```

Fill in your Supabase (`SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY`, `VITE_SUPABASE_URL`, `VITE_SUPABASE_PUBLISHABLE_KEY`), `VOXBOARD_SECRET`, and optional Redis credentials (`REDIS_URL` or `REDIS_HOST`/`REDIS_PASSWORD`/`REDIS_TLS`). When Redis variables are empty, the server falls back seamlessly to local in-memory rate limits and caching.

## Project Structure

```text
voxboard/
├── .env.example                  # Documented environment template
├── .gitignore
├── package.json                  # Workspace scripts (dev, build, start)
├── README.md
├── client/                       # React + TypeScript + Vite + Tailwind
│   ├── vite.config.ts
│   └── src/
│       ├── pages/                # Auth, Home, History, System, PreJoin, Architecture
│       ├── components/
│       │   ├── layout/           # AppSidebar navigation
│       │   ├── meeting/          # MeetingRoom, UsersStageGrid, MeetingBottomBar, MeetingModals, Word/Slide workspaces, AddPeopleDialog, Host/Participants/Chat panels
│       │   ├── animate-ui/
│       │   └── ui/
│       ├── services/             # API client, Supabase, RoomRealtimeClient (Yjs/WS), VoiceEngine, ScreenShareManager
│       ├── lib/                  # Shared role & Tools permissions
│       └── types/
├── server/                       # Node.js + Express + ws + Yjs + Supabase + Redis
│   └── src/
│       ├── config/               # Root env loader, Supabase client, ioredis Pub/Sub manager
│       ├── middleware/           # Auth & distributed Lua rate limiter
│       ├── repositories/         # Supabase Postgres & Storage repository
│       ├── routes/               # Health/Telemetry, Auth, Rooms, Workspace & Translate APIs
│       ├── services/             # Room/Yjs runtime, Redis cache/locks, Office (.docx/.pptx) export/import
│       ├── ws/                   # WebSocket upgrade handler with payload & rate limits
│       ├── types/
│       ├── app.ts
│       └── index.ts
└── supabase/                     # Schema notes
```

## Quick Start (All-in-One Production Mode)

```bash
npm run build
npm start
```

Or run development servers with hot reload (`Vite` on `:5173`, API/WS on `:4000`):

```bash
npm install
npm run dev
```

Open `http://localhost:4000` (production) or `http://localhost:5173` (development).

## All-in-One Cloud Deployment (Render / Railway / Docker)

VoxOffice serves the React SPA (`client/dist`), REST API (`/api/*`), and real-time Yjs + Voice WebSockets (`/ws`) from a **single unified Node process** (`server/dist/index.js`). Because `/ws` relies on persistent WebSocket connections and room timers, deploy on a persistent Node/container host rather than serverless functions:

- **Render (`render.yaml` included)**: Create a **Web Service** (or Blueprint) pointing to repo root (`VoxOffice`), **Build Command:** `npm run build`, **Start Command:** `npm start`, **Health Check:** `/api/health`.
- **Railway / Fly.io / Docker (`Dockerfile` included)**: Deploy from the root [`Dockerfile`](Dockerfile) or with `npm run build` + `npm start`.
- Set your environment variables (`SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY`, `VITE_SUPABASE_URL`, `VITE_SUPABASE_PUBLISHABLE_KEY`, `VOXBOARD_SECRET`, `REDIS_URL`, `REDIS_TLS=true`).
