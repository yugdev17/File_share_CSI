# Roadmap: File Share CSI

## Overview

Harden and complete the existing brownfield temporary-code file sharing application (`client/` React/Vite SPA, `server/` Express + PostgreSQL API, Backblaze B2 object storage) into a reliable, secure Vertical MVP. Execution progresses from theme documentation and B2/server foundations through verified `8 MiB` multipart uploads, resilient concurrent/resumable transfers, uniform temporary sharing and downloads, revocation/quotas/cleanup/history, and finally automated testing, failure-mode validation, and complete documentation.

## Execution Notes & Pacing

- **Plan-by-plan pacing (`interactive`, `sequential`):** Execute one plan at a time using `worker` for code edits and `reviewer` for read-only audits. Before and after each plan, provide plain-English explanations and concrete test steps, then wait for `"next"` before advancing.
- **UI preservation gate:** `UI_THEME.md` (`FOUND-01` in Phase 1) must be written and reviewed **before any UI edits** are made. Reuse existing components and styles; ask before adding UI libraries or modifying global CSS.
- **Brownfield preservation:** Retain the existing `client/` + `server/src/` layout, PostgreSQL schema (`users`, `files`, `parts`, `transfer_history`, `session`), and `/api/files/*` routes; add missing endpoints (`GET /api/files/:id`, `POST /api/files/:id/revoke`, `GET /api/history`) cleanly in place.

## Phases

**Phase Numbering:**
- Integer phases (1, 2, 3): Planned milestone work
- Decimal phases (2.1, 2.2): Urgent insertions (marked with INSERTED)

Decimal phases appear between their surrounding integers in numeric order.

- [x] **Phase 1: Foundation, Theme & Storage Verification** - Document the existing UI theme before any UI edits, verify Backblaze B2 multipart/CORS/checksum behavior end-to-end, and harden auth, cookies, rate limits, validation, and same-origin static serving.
- [x] **Phase 2: Verified Multipart Upload** - Upgrade multipart upload to `8 MiB` chunks with up-front MD5 manifests, idempotent init, signed `Content-MD5` + `Content-Length` part URLs, strict ownership `404` checks, and atomic completion with `HeadObject` size verification.
- [x] **Phase 3: Progress, Retry & Resume** - Add 3-way concurrent `XMLHttpRequest` uploads with live progress, jittered retries and URL refresh, offline pause/resume, B2 `ListParts` reconciliation (`GET /api/files/:id`), cross-refresh MD5-verified resume, and safe cancellation.
- [x] **Phase 4: Temporary Sharing & Download** - Harden CSPRNG 8-character share codes, 5-minute presigned attachment downloads with history logging, uniform HTTP `404` responses across invalid/expired/revoked codes, and `SharePage.jsx` lookup/`429` fixes.
- [x] **Phase 5: Revocation, Quotas, Cleanup & History** - Deliver owner-scoped revocation (`POST /api/files/:id/revoke`), transactional `2 GiB` / `9.0 GiB` quotas, startup + 15-minute overlap-guarded cleanup (plus B2 lifecycle guidance), and `GET /api/history` inside `DashboardPage.jsx`.
- [x] **Phase 6: Verification, Failure Testing & Documentation** - Add automated unit/integration tests, run end-to-end failure-mode checks for the Definition of Done (including `500 MiB` SHA-256 round-trip), and write a complete `README.md`.

## Phase Details

### Phase 1: Foundation, Theme & Storage Verification
**Goal:** Establish a verified Backblaze B2 setup, documented UI theme baseline, and hardened auth/validation/cookie/serving foundations so all later phases build cleanly without UI drift or crash paths.
**Mode:** mvp
**Depends on**: Nothing
**Requirements**: FOUND-01, FOUND-02, FOUND-03, FOUND-04
**Success Criteria** (what must be TRUE):
  1. `UI_THEME.md` exists documenting all existing colors, typography, spacing, radii, shadows, animations, dark mode, icons, and mobile behavior with source file references, and is reviewed before any UI edits begin.
  2. Backblaze B2 private bucket configuration (bucket-scoped key, CORS allowing `PUT`/`GET`, `Content-MD5`, `Content-Type`, exposing `ETag`, and `requestChecksumCalculation: "WHEN_REQUIRED"`) is verified end-to-end for multipart upload, resume, signed download, and wrong-MD5 rejection.
  3. Non-string auth inputs return `400` instead of `500`, rate-limited (`429`) responses return JSON `{ error }` payloads, session cookies use one centralized `getCookieOptions()` helper (`HttpOnly`, `Secure` in prod, `SameSite=Lax`), and production Express serves `client/dist` from the same origin.
  4. Invalid `:id` or numeric upload fields fail cleanly with `400`/`404` instead of `500`, `formatBytes` safely handles PostgreSQL `BIGINT` strings (including `"0"`), and `App.jsx` reuses `client/src/api/client.js` with no nested `<PageShell>` wrappers.
**Plans**: 4/4 complete (1.1–1.4)
**UI hint**: yes

### Phase 2: Verified Multipart Upload
**Goal:** Enable authenticated senders to upload files up to `500 MiB` in `8 MiB` integrity-verified multipart chunks with idempotent initialization, strict ownership isolation, and atomic completion.
**Mode:** mvp
**Depends on**: Phase 1
**Requirements**: UPLD-01, UPLD-02, UPLD-03, UPLD-04, UPLD-05
**Success Criteria** (what must be TRUE):
  1. Sender can select a file up to `500 MiB`, which slices into `8 MiB` chunks with per-chunk MD5 hashes computed without loading the full file into memory; `0`-byte files and files over `500 MiB` are rejected with clear messages.
  2. Starting an upload via `POST /api/files/init` stores the part MD5 manifest and expiry (`1h`, `24h` default, `7d`), and repeating the request with the same `(owner_id, idempotency_key)` returns the existing upload without creating duplicates.
  3. Each presigned URL from `POST /api/files/:id/part-url` enforces both `Content-MD5` and `Content-Length`, so altered or oversized chunk uploads are rejected by Backblaze B2.
  4. Accessing a missing or another user's file/upload ID returns HTTP `404`, and late part-URL or part-record requests on non-`uploading` files are rejected.
  5. Completing an upload atomically transitions `uploading → completing → ready`, verifies contiguous parts and B2 object size via `HeadObject`, returns the same share code for duplicate or concurrent completion calls, and repairs status if the server crashed mid-completion.
**Plans**: 3/3 complete (2.1–2.3)
**UI hint**: yes

### Phase 3: Progress, Retry & Resume
**Goal:** Make multipart uploads resilient to flaky networks, expired URLs, accidental double-drops, browser refreshes, and early cancellations without re-sending already uploaded chunks.
**Mode:** mvp
**Depends on**: Phase 2
**Requirements**: RESM-01, RESM-02, RESM-03, RESM-04, RESM-05
**Success Criteria** (what must be TRUE):
  1. Sender sees live aggregate progress while up to 3 chunks upload concurrently via `XMLHttpRequest`, and starting another file selection/drop cannot overwrite an active upload's state.
  2. Transient part failures retry up to 5 times with jittered exponential backoff, and expired presigned part URLs refresh automatically via `POST /api/files/:id/part-url`.
  3. Going offline pauses active uploads automatically, and coming back online resumes without losing completed parts.
  4. `GET /api/files/:id` returns upload status and part manifest reconciled against Backblaze B2 `ListParts`, so parts whose HTTP response was lost are not re-sent.
  5. After a browser refresh, the sender can choose an unfinished upload and re-select the file; mismatched part MD5s reject the wrong file, matching MD5s upload only missing parts, and cancelling mid-upload (including before `init` completes) moves status to `cancelled` without ever corrupting `ready` files.
**Plans**: 2/2 complete (3.1–3.2)
**UI hint**: yes

### Phase 4: Temporary Sharing & Download
**Goal:** Deliver reliable, enumeration-resistant temporary share links so anonymous recipients can look up a valid code once and download the file directly via a short-lived signed attachment URL.
**Mode:** mvp
**Depends on**: Phase 2
**Requirements**: SHAR-01, SHAR-02, SHAR-03
**Success Criteria** (what must be TRUE):
  1. Every completed upload receives a unique, never-reused 8-character code from `23456789ABCDEFGHJKMNPQRSTUVWXYZ` generated with a CSPRNG, retrying automatically on collision.
  2. Anonymous recipient clicking download on a valid active code receives a 5-minute presigned `GetObjectCommand` attachment URL, and link issuance is recorded in `transfer_history`.
  3. Invalid, expired, and revoked codes return the identical HTTP `404` `{ error: "Share code is invalid or no longer available" }` on both `GET /api/share/:code` and `POST /api/share/:code/download`; entering a code on `/share` sends a single lookup request, and `429` responses show a clear rate-limit message.
**Plans**: 1/1 complete (4.1)
**UI hint**: yes

### Phase 5: Revocation, Quotas, Cleanup & History
**Goal:** Protect Backblaze B2's free tier and give senders full lifecycle control and activity visibility through revocation, transactional quotas, scheduled cleanup, and an owner-scoped transfer history view.
**Mode:** mvp
**Depends on**: Phase 3, Phase 4
**Requirements**: LIFE-01, LIFE-02, LIFE-03, LIFE-04
**Success Criteria** (what must be TRUE):
  1. Authenticated owner can revoke a `ready` file via `POST /api/files/:id/revoke`, immediately blocking new share lookups/downloads and recording a `revoke`/`success` event in `transfer_history`.
  2. Concurrent `POST /api/files/init` requests cannot bypass storage limits; PostgreSQL transactions enforce `2 GiB` per user and `9.0 GiB` global across `uploading`, `completing`, and `ready` files.
  3. Overlap-guarded cleanup runs on server startup and every 15 minutes to abort `uploading` files abandoned for 24+ hours (freeing quota), delete expired/revoked B2 objects, and mark due files `expired`, with the B2 incomplete-multipart lifecycle rule documented.
  4. Authenticated owner can view the latest 50 events (`upload`: `success`/`cancelled`/`failed`; `download`: `success`; `revoke`: `success`, including anonymous downloads) via `GET /api/history` inside `DashboardPage.jsx`, reusing existing theme components.
**Plans**: 2/2 complete (5.1–5.2)
**UI hint**: yes

### Phase 6: Verification, Failure Testing & Documentation
**Goal:** Prove the application meets every Definition of Done check under normal and failure conditions, and leave a complete `README.md` for running, operating, and understanding the project.
**Mode:** mvp
**Depends on**: Phase 5
**Requirements**: QUAL-01, QUAL-02, QUAL-03
**Success Criteria** (what must be TRUE):
  1. Automated unit/integration tests pass for auth/validation, ownership `404` isolation, transactional quota concurrency, idempotent init, atomic/concurrent complete, uniform share-code `404`s, cancel/revoke guards, and cleanup.
  2. End-to-end and failure-mode checks pass for the Definition of Done: `500 MiB` SHA-256 round-trip, wrong-MD5 rejection, network drop/reconnect, refresh resume uploading missing parts only, simultaneous multi-user uploads, and revoked code denial.
  3. `README.md` enables a fresh clone to run the app and documents setup, architecture and technical decisions, B2 CORS and lifecycle configuration, edge cases, and explicit limitations (already-issued links, link-issuance-only tracking, interrupted downloads past link expiry, no malware scanning).
**Plans**: 2/2 complete (6.1–6.2)

## Progress

**Execution Order:**
Phases execute in numeric order: 1 → 2 → 3 → 4 → 5 → 6

| Phase | Plans Complete | Status | Completed |
|-------|----------------|--------|-----------|
| 1. Foundation, Theme & Storage Verification | 4/4 | Complete | 2026-12-28 |
| 2. Verified Multipart Upload | 3/3 | Complete | 2026-12-29 |
| 3. Progress, Retry & Resume | 2/2 | Complete | 2026-12-30 |
| 4. Temporary Sharing & Download | 1/1 | Complete | 2026-12-30 |
| 5. Revocation, Quotas, Cleanup & History | 2/2 | Complete | 2026-12-30 |
| 6. Verification, Failure Testing & Documentation | 2/2 | Complete | 2026-12-30 |
