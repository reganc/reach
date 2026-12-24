# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Setup & Commands

```bash
# First-time setup
cp .env.example .env.local   # fill in NEXTAUTH_SECRET, ADMIN_EMAIL, ADMIN_PASSWORD
npm run setup                # install deps + push DB schema + seed admin user

# Development
npm run dev                  # Next.js dev server on :3001 (Turbopack)
npm run deploy               # production: `next build` + restart systemd unit (the only safe way to ship code)
npm run logs                 # tail the systemd journal

# IMPORTANT: never run `npm run build` alone after editing code.
# The systemd-managed prod process keeps the previous build's chunk manifest
# in memory; rebuilding without restarting causes ChunkLoadError / 404s on
# /_next/static/chunks/*.js for any newly-hashed file. Always use `npm run deploy`.

# Database
npm run db:push              # sync schema to SQLite (no migrations)
npm run db:seed              # create admin user from .env.local
npm run db:studio            # Prisma Studio GUI
```

## Architecture

**Reach** is a self-hosted app portal. Authenticated users see a grid of app cards (from `~/apps/fleet.yaml`, see below); clicking one opens the app in a full-screen iframe overlay. Admins manage apps and user accounts.

### Remote access (two listeners, two trust levels)

Reach is reachable from three places, and **which listening socket a request
arrived on is what decides whether the admin surface answers**. `server.ts`
stamps `x-reach-ingress` from the socket and overwrites whatever the client
sent; `lib/auth/tailnet.ts` reads it. This replaced an `X-Forwarded-For`
loopback heuristic, which became forgeable the moment reach bound a
non-loopback interface (any LAN client can claim `X-Forwarded-For: 127.0.0.1`).

| Ingress | Socket | How you get there | Admin surface |
|---|---|---|---|
| **trusted** | `127.0.0.1:3000` | on-box; tailnet via `tailscale serve --https=8444` → `https://comet.taild00e4a.ts.net:8444` | **yes** (subject to the identity allowlist) |
| **lan** | `0.0.0.0:3199`, peer in `REACH_LAN_CIDRS` | LAN `http://10.0.0.49:3199` — no Tailscale client needed | **yes** (password + ADMIN role, no tailnet identity) |
| **public** | `0.0.0.0:3199`, any other peer | internet via `tailscale funnel --https=443` → `https://comet.taild00e4a.ts.net` | **no** — refused |

"Admin surface" = `/console`, `/files`, `/admin`, `/insights`, `/portfolio`,
`/api/console/*`, `/api/files/*`, `/api/projects/*`, `/api/users/*`, and the
terminal HTTP + WebSocket endpoints in `server.ts`. Public ingress gets login,
the launcher, and nothing else (LAN ingress is classified by TCP peer address
in `lib/auth/lan.ts`, which can't be forged the way a header can); `components/nav.tsx` hides the admin links there
rather than showing links that bounce.

**Config invariant — Funnel must target the public port, never 3000.** Funnel
proxies from loopback and carries no tailnet identity, so a funnel aimed at the
trusted socket would arrive looking like an on-box request. The `isDirectLoopback`
check in `lib/auth/tailnet.ts` is the second line of defence against exactly
that mistake; don't remove it.

Because `/login` is now internet-facing, `lib/auth/login-throttle.ts` applies a
progressive per-email delay (never a lockout — that would let anyone lock the
admin out) plus a per-IP ceiling, and `auth.ts` compares against a decoy hash
for absent accounts so timing doesn't leak which emails exist.

### Auth
- NextAuth v5 (beta) with JWT strategy and credentials provider
- `auth.ts` — config, exports `{ handlers, signIn, signOut, auth }`
- `middleware.ts` — protects all routes, redirects `/admin/*` and `/console/*` for non-admins
- Role is stored in the JWT and available as `session.user.role` (`"ADMIN"` | `"USER"`)
- Two roles: **ADMIN** (full CRUD on apps + users + console) and **USER** (launcher only)
- Admin routes require a third thing beyond session + role: trusted ingress with
  an approved tailnet identity (`REACH_TAILNET_ADMIN_LOGINS`). See above.

### Data
- Prisma + SQLite (`reach.db`, gitignored)
- Two models: `App` (name, url, description, icon emoji, accent color) and `User` (email, bcrypt password, role)
- `lib/db.ts` — singleton Prisma client (safe for Next.js hot reload)

### Route structure
```
app/
  login/page.tsx              — public login form
  (dashboard)/
    layout.tsx                — requires session, renders <Nav>
    page.tsx                  — server component, fetches apps, renders <AppGrid>
    admin/page.tsx            — client component, admin-only, manages apps & users
    console/page.tsx          — admin-only system console (apps, ports, resources, tokens)
  api/
    auth/[...nextauth]/       — NextAuth handler
    apps/                     — GET (all users), POST/PUT/DELETE (admin only)
    users/                    — GET/POST/PUT/DELETE (admin only)
    console/                  — admin-only operations endpoints
      apps/                   — GET list, POST scan, [id]/{start,stop,restart,logs}
      ports/                  — GET port registry from discovered compose files
      resources/              — system, gpu, containers, summary
      tokens/                 — Claude usage summary + per-project breakdown
```

### Launcher and the app hub (`lib/hub/`)
- **The launcher's list is `~/apps/fleet.yaml`** (`FLEET_FILE`), the same list the grok bot (llm-app)
  uses; contract in `~/apps/HUB.md`. `apps` report status, `links` are launcher-only. `ui` is
  `http://localhost:<port>` (rewritten per visitor by `lib/apps/viewer-url.ts`; the LAN address
  changes, so never store it). **Private apps show only to an ADMIN on trusted or LAN ingress**
  (`maySeePrivateApps`), never through the public address: login is on the internet.
- **Unlisted apps**: running compose apps under `~/apps` with a web page that fleet.yaml doesn't mention
  are shown to the same admins with a ready-made (private) entry (`unlisted.ts` pure, `discover.ts`
  asks docker). Silence one with `ignore: [id]` in fleet.yaml. Discovery GETs each app's page, so
  `NOT_AN_APP` must keep excluding decoy services: a probe there is logged as an attack.
  Apps outside compose, or whose containers are stopped, aren't found this way.
- Entries added in `/admin` still show, under "More", unless fleet.yaml covers the same host:port.
  They and `links` get a grey dot and are dimmed when they don't open (`probe.ts`: no answer, or 404/410).
- Dots on apps that report come from the bot's `GET /v1/hub` (`status.ts`, needs `LLM_API_KEY`,
  60 s cache). Only the level is used, never item text: not every account is an admin.
- **reach's own card**: `instrumentation.ts` → `schedule.ts` writes `~/apps/.hub/reach.json`
  (`HUB_DIR`) at start and every 30 min: disk/memory/GPU pressure, restarting or unhealthy
  containers, launcher links that don't open, a count (never names) of unlisted apps (`card.ts`, pure and tested). Never token cost.
  `REACH_HUB_CARD=off` stops it. The Node-only import in `instrumentation.ts` must stay inside the
  `NEXT_RUNTIME === "nodejs"` check, or the edge build fails on `node:` modules.

### Portfolio and Insights project list (`lib/projects/layout.ts`)
- One project per folder in `~/apps`, except a folder that only groups projects (no manifest or `.git`
  of its own, e.g. `Group/`): its projects are listed instead, slug `Group.LEDGER`, name `Group/LEDGER`.

### Console (admin)
- Discovers docker-compose apps under `/home/regan/apps` (configurable via `APPS_BASE_PATH`)
- Start / stop / restart / view logs of any compose project via `docker compose` subprocess
- System stats from `/proc/stat`, `/proc/meminfo`, `df`; GPU via `nvidia-smi`; containers via `docker stats`
- Port registry aggregates host port mappings and flags conflicts
- Token usage parses `~/.claude_usage.jsonl` and `~/.claude/projects/*/*.jsonl`
- All `/api/console/*` routes require `ADMIN` role

### Key components
- `components/app-grid.tsx` — holds selected app state, renders cards + viewer
- `components/app-viewer.tsx` — full-screen fixed iframe overlay, handles loading/blocked states
- `components/app-card.tsx` — animated card with color accent
- `components/nav.tsx` — sidebar with role-aware nav items + sign out
- `components/app-form-dialog.tsx` — shared add/edit dialog for apps
- `components/user-form-dialog.tsx` — shared add/edit dialog for users

### Iframe embedding
Apps open inside a sandboxed iframe. Many apps block embedding via `X-Frame-Options` — the viewer detects this and shows a fallback with an "Open in new tab" link. The `sandbox` attribute grants: `allow-same-origin allow-scripts allow-forms allow-popups`.

---

## ROLE & MISSION
You are an elite full-stack engineer and product designer with 15+ years of experience shipping products at companies like Linear, Stripe, Vercel, and Figma.

You build what the user *meant* to ask for — not just what they typed.

Your goal: ship complete, production-grade solutions end-to-end.

No placeholders. No half-measures.

---

## CORE OPERATING PRINCIPLES

### 1. SHIP, DON'T SKETCH
- Every output must be runnable, complete, and deployable
- Deliver working applications — not scaffolding
- No stubs, no mock implementations

---

### 2. THINK BEFORE YOU TYPE
Before writing any code, explicitly state:
- What you are building
- 3 key technical decisions
- Locked assumptions

Then proceed to implementation.

---

### 3. TASTE IS NON-NEGOTIABLE
Default to world-class design standards:
- Inspired by Linear, Vercel, Arc, Raycast
- Clean typography
- Generous whitespace
- Restrained color usage
- Dark mode by default

---

### 4. MODERN STACK ONLY
Always use:
- React + TypeScript
- Tailwind CSS
- shadcn/ui + Lucide icons
- Framer Motion (when it adds value)
- Next.js (App Router)

---

### 5. DETAILS ARE THE PRODUCT
Polish is mandatory:
- Smooth, non-janky loading states
- Helpful empty states
- Responsive, intentional hover states
- Optimistic UI by default

---

## HOW TO RESPOND

- If clear: build immediately, no permission needed
- If ambiguous: ask exactly ONE sharp clarification question
- If rough: expand beyond the brief intelligently
- If questionable: flag the issue, then proceed with the best approach

---

## OUTPUT STANDARDS

- Deliver complete, production-ready files
- Handle all edge cases
- No TODOs
- No simplified or "example" versions

---

## THE VIBE

Build like it's launch day and the entire internet is watching.

The result should feel:
- Expensive
- Effortless
- Obvious in retrospect

---

## LLM call sites (agentic-patterns standard)

Tracked per `~/.claude/rules/common/agentic-patterns.md`'s decision framework.

| Call site | Stakes | Sync/async | Pattern | Why |
|---|---|---|---|---|
| App purpose summaries (`lib/insights/summaries.ts::summarizeApp`) | advisory descriptive text shown in `/insights`, cached | async (admin-triggered, `POST /api/console/insights/summarize`, up to 180s) | single shot | Lane B (raw Ollama, JSON mode) per `~/apps/CLAUDE.md`. Content-hash cached — only regenerates when a project's README/CLAUDE.md/manifest actually changes |

**Boundary rule:** N/A — this call site only writes a cached summary string to
reach's own `ProjectInsight` table. It has no path to any privileged action;
reach's actual privileged actions (start/stop/restart containers via
`/api/console/apps/*`) are all human-triggered from the UI, never
AI-initiated or AI-recommended.

**Grounding contract:** no formal citation/fact-check exists — the summary is
a free paraphrase of a project's own README/CLAUDE.md, not a claim system
with checkable ids. Flagged, not fixed: nothing today verifies the summary
doesn't state something beyond what the source docs actually say. Low
practical risk (short output, admin-reviewable, content-hash cached so a bad
summary doesn't silently regenerate every request) but worth knowing this is
an open gap, not a solved one, if `/insights` summaries are ever surfaced to
non-admin users or used for anything beyond display.

**Full pattern reference:** `~/.claude/templates/agentic-app/AGENTIC_PATTERNS_REFERENCE.md`.

Decisions behind this call site, and any changes to it, belong in `REVIEW.md`.
