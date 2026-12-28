# File Share CSI — Temporary-Code File Sharing App

## What This Is

A web application for sharing files up to 500 MiB via temporary, unique 8-character codes. Authenticated senders upload files directly from the browser to Backblaze B2 in 8 MiB multipart chunks with progress, retry, and cross-refresh resume; anonymous recipients enter the code on desktop or mobile to download the file directly via a short-lived signed URL.

## Core Value

A logged-in sender can reliably upload a file of up to 500 MiB over an unreliable network—with verified per-part integrity and resumability—and share a temporary code that lets a recipient download the exact, uncorrupted file while enforcing strict ownership, storage quotas, and revocation.

## Requirements

### Validated

- ✓ Email/password registration, login, session check (`GET /api/auth/me`), and logout with bcrypt (12 rounds) and PostgreSQL-backed `HttpOnly` sessions — existing
- ✓ PostgreSQL schema (`users`, `files`, `parts`, `transfer_history`, `session`) and migration script (`server/src/db/migrate.js`) — existing
- ✓ Authenticated file listing (`GET /api/files`) and baseline `/api/files/*` multipart upload routes scoped by `owner_id` — existing
- ✓ Cryptographically random 8-character unambiguous share code generation (`23456789ABCDEFGHJKMNPQRSTUVWXYZ`) — existing
- ✓ Public rate-limited share-code lookup (`GET /api/share/:code`) and 5-minute presigned attachment download (`POST /api/share/:code/download`) — existing
- ✓ Dark glassmorphic React/Vite/Tailwind UI (`LoginPage`, `DashboardPage`, `SharePage`, `GlassCard`, `ShareCodeInput`, `ParticleSphere`) — existing

### Active

- [ ] Document existing UI theme in `UI_THEME.md` before any UI edits and preserve the current design across all additions
- [ ] Verify Backblaze B2 bucket-scoped application key, CORS (`PUT`/`GET`, `Content-MD5`, `Content-Type`, expose `ETag`), `requestChecksumCalculation: "WHEN_REQUIRED"`, multipart upload/resume, signed download, and wrong-MD5 rejection
- [ ] Harden auth/input validation, JSON `429` rate-limit responses, centralized `HttpOnly`/`Secure`/`SameSite=Lax` cookies, and same-origin Express serving of `client/dist` in production
- [ ] Upgrade multipart upload to 8 MiB slices with up-front part MD5 manifest on `POST /api/files/init`, signed `Content-MD5` + `Content-Length` per part, and strict input/ID validation
- [ ] Build resilient browser uploader: 3 concurrent parts via `XMLHttpRequest` with live progress, up to 5 retries with jittered exponential backoff, expired-URL refresh, offline pause / online resume, safe early cancel, and post-refresh resume with full part-MD5 verification and B2 `ListParts` reconciliation (`GET /api/files/:id`)
- [ ] Make completion atomic (`uploading -> completing -> ready`) with B2 `HeadObject` size verification, duplicate/concurrent complete safety, crash repair on retry, and safe cancellation (`cancelled` status rejecting late requests and guarding `ready` files)
- [ ] Return uniform HTTP `404` (`{ error: "Share code is invalid or no longer available" }`) for invalid, expired, and revoked share codes, and fix double lookup / `429` handling in `SharePage.jsx`
- [ ] Implement access revocation (`POST /api/files/:id/revoke`), transactional quotas (`2 GiB` per user, `9.0 GiB` global across `uploading`/`completing`/`ready`), startup + 15-minute scheduled cleanup (24h abandoned aborts + expired/revoked B2 deletion), and owner-scoped transfer history (`GET /api/history` + compact dashboard view)
- [ ] Build automated and failure-mode tests validating the Definition of Done (500 MiB SHA-256 round-trip, network drop/reconnect, refresh resume, simultaneous users, tenant isolation, revoked code denial) and write a complete `README.md`

### Out of Scope

- Recipient authentication — recipients download purely with a temporary code
- UI redesign or restyling — existing dark glassmorphic theme is explicitly preserved (`UI_THEME.md`)
- Server-side file byte proxying or disk/DB file storage — bytes flow directly browser ↔ Backblaze B2
- Paid storage or payment methods — must stay within Backblaze B2's free tier (<10 GB)
- Malware scanning of uploaded content — explicitly documented limitation in `README.md`
- Invalidating already-issued 5-minute presigned download URLs on revocation — explicitly documented limitation
- Tracking download completion beyond link issuance, or resuming downloads past link expiry — explicitly documented limitations
- Render deployment blueprint (`render.yaml`) — deferred until later (owner plans Render + UptimeRobot pings on `/api/health`)

## Context

- Brownfield React/Vite + Node.js/Express + PostgreSQL + Backblaze B2 repository mapped in `.planning/codebase/` (commit `729c43b`).
- Product intent and clarified decisions are recorded in `brief.md`.
- Existing route structure (`/api/auth/*`, `/api/files/*`, `/api/share/*`, plus `GET /api/history`) and PostgreSQL schema (`server/src/db/schema.sql`) are retained; missing endpoints (`GET /api/files/:id`, `POST /api/files/:id/revoke`, `GET /api/history`) are added directly into the existing layout.
- Pre-existing modified/untracked working-tree files (`client/`, `server/`, `.agents/`, `brief.md`, `demo-sample.txt`) must remain untouched during planning commits.
- Owner learning goal: Yug Goyal must be able to explain every technical decision. Execution follows **plan-by-plan pacing** using `worker` (edits) and `reviewer` (read-only audit), plain-English before/after explanations + test steps, `UI_THEME.md` before UI edits, and waiting for `"next"` between plans.

## Constraints

- **Tech stack**: React + Vite, Node.js + Express (serving `client/dist` same-origin in production), PostgreSQL (`pg`), Backblaze B2 via AWS S3 SDK (`@aws-sdk/client-s3`, `@aws-sdk/s3-request-presigner`) — specified in `brief.md` and already wired in repo
- **Storage & cost**: Private B2 bucket with bucket-scoped normal application key, zero paid storage, `requestChecksumCalculation: "WHEN_REQUIRED"`, zero uploaded bytes on server disk or PostgreSQL — prevents billing and server memory/disk exhaustion
- **Size & quotas**: Max file `500 MiB` (`500 × 1024 × 1024` bytes); `2 GiB` per user; `9.0 GiB` global (~9.66 decimal GB, safely under B2's 10 decimal GB free tier) — transactionally reserved at upload start
- **Security**: `bcrypt` password hashing, `HttpOnly`/`Secure`/`SameSite=Lax` session cookies, 10 req/min/IP rate limits on login and share lookups, `404` on unauthorized file IDs, identical `404` on invalid/expired/revoked codes, secrets only in env vars
- **UI preservation**: Document existing styles in `UI_THEME.md` before UI changes; reuse existing components and styles; ask before adding UI libraries or modifying global CSS
- **Collaboration & pacing**: GSD `.planning/` artifacts with plan-by-plan pacing, plain-English explanations, `worker`/`reviewer` role separation, and `"next"` confirmation gates

## Key Decisions

| Decision | Rationale | Outcome |
|----------|-----------|---------|
| Keep existing `client/` + `server/src/` layout, PostgreSQL schema, and `/api/files/*` routes (add `GET /api/files/:id`, `POST /api/files/:id/revoke`, `GET /api/history`) | Schema already matches `brief.md` 100%; avoids pointless route-rename churn across working code so effort stays on integrity, resilience, and security | — Pending |
| Max upload `500 MiB`, per-user quota `2 GiB`, global quota `9.0 GiB` (~9.66 decimal GB) across `uploading`/`completing`/`ready` | Leaves ~340 MB safety buffer below Backblaze B2's 10 decimal GB free tier while preventing concurrent quota bypass | — Pending |
| Return uniform HTTP `404` `{ error: "Share code is invalid or no longer available" }` for invalid, expired, and revoked codes | Prevents code enumeration / existence leakage across `GET /api/share/:code` and `POST /api/share/:code/download` | — Pending |
| Log `upload` (`success`/`cancelled`/`failed`), `download` (`success`), and `revoke` (`success`); `GET /api/history` returns latest 50 owner-scoped events inside `DashboardPage.jsx` | Gives senders visibility into anonymous downloads of their files without adding new pages or breaking the existing theme | — Pending |
| Run cleanup on server startup and every 15 minutes in-process (overlap-guarded) + B2 lifecycle rule; defer `render.yaml` | Keeps storage clean on free hosting without paid cron jobs; owner will pair Render with UptimeRobot on `/api/health` later | — Pending |
| GSD planning + plan-by-plan execution pacing (`interactive`, `sequential`, `worker`/`reviewer`, `UI_THEME.md`, plain-English explanations, wait for `"next"`) | Balances GSD structure and verification with the owner's goal of understanding and explaining every decision | — Pending |

## Evolution

This document evolves at phase transitions and milestone boundaries.

**After each phase transition** (via `/gsd-transition`):
1. Requirements invalidated? → Move to Out of Scope with reason
2. Requirements validated? → Move to Validated with phase reference
3. New requirements emerged? → Add to Active
4. Decisions to log? → Add to Key Decisions
5. "What This Is" still accurate? → Update if drifted

**After each milestone** (via `/gsd-complete-milestone`):
1. Full review of all sections
2. Core Value check — still the right priority?
3. Audit Out of Scope — reasons still valid?
4. Update Context with current state

---
*Last updated: 2026-12-28 after initialization*
