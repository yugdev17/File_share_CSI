# Progress Tracker — File Share CSI

## Project Overview

Brownfield hardening and completion of the temporary-code file sharing application (`client/` React + Vite SPA, `server/` Express + PostgreSQL API, Backblaze B2 object storage). Senders upload files up to `500 MiB` in `8 MiB` integrity-verified multipart chunks with retry and resume; anonymous recipients download via unique 8-character temporary codes backed by short-lived signed URLs.

## Execution Pacing & Workflow

- **Pacing:** Plan-by-plan (`interactive`, `sequential`)
- **Roles:** `worker` (implementation) and `reviewer` (read-only audit)
- **Checkpoints:** Plain-English explanation + concrete verification steps before and after each plan; wait for `"next"` before advancing.
- **UI Gate:** [`UI_THEME.md`](UI_THEME.md) (`FOUND-01`) must be reviewed and approved before any UI edits begin.

## Roadmap Overview (6-Phase Vertical MVP)

| Phase | Title | Requirements | Plans Complete | Status |
|---|---|---|---|---|
| 1 | Foundation, Theme & Storage Verification | `FOUND-01`, `FOUND-02`, `FOUND-03`, `FOUND-04` | 4/4 | Complete (2026-12-28) |
| 2 | Verified Multipart Upload | `UPLD-01` – `UPLD-05` | 0/TBD | Not started |
| 3 | Progress, Retry & Resume | `RESM-01` – `RESM-05` | 0/TBD | Not started |
| 4 | Temporary Sharing & Download | `SHAR-01` – `SHAR-03` | 0/TBD | Not started |
| 5 | Revocation, Quotas, Cleanup & History | `LIFE-01` – `LIFE-04` | 0/TBD | Not started |
| 6 | Verification, Failure Testing & Documentation | `QUAL-01` – `QUAL-03` | 0/TBD | Not started |

## Phase 1: Foundation, Theme & Storage Verification

| Plan | Requirement | Summary | Status | Notes / Artifacts |
|---|---|---|---|---|
| **1.1** | `FOUND-01` | Document existing UI theme in `UI_THEME.md` and initialize `PROGRESS.md` | **Completed & Approved (2026-12-28) — Reviewer: APPROVED WITH MINOR ISSUES (2 LOW fixed)** | Created [`UI_THEME.md`](UI_THEME.md) and [`PROGRESS.md`](PROGRESS.md). No existing app files modified. |
| **1.2** | `FOUND-02` | Backblaze B2 verification script & S3 checksum/MD5 config (`requestChecksumCalculation: "WHEN_REQUIRED"`, CORS/multipart/wrong-MD5 check) | **Completed & Verified (2026-12-28) — Reviewer: APPROVED; live verify:b2 8/8 PASSED (wrong MD5 HTTP 400 BadDigest, wrong Content-Length HTTP 403 SignatureDoesNotMatch, ListParts reconciliation, SHA-256 round-trip, CORS PUT/GET + live ETag exposure)** | Updated `server/src/services/r2.js` and `server/package.json`; created `server/scripts/verify-b2.js` and `server/scripts/set-b2-cors.js`. |
| **1.3** | `FOUND-03` | Auth validation (`400` on non-string inputs), JSON `429` rate limits, centralized `getCookieOptions()`, same-origin `client/dist` serving in prod | **Completed & Verified (2026-12-28) — Reviewer: APPROVED WITH MINOR ISSUES (4 LOW polished); 16/16 server tests passed; client production build passed** | Created `server/src/config/cookies.js` and `server/test/found-03.test.js`; updated `server/src/middleware/rateLimit.js`, `server/src/api/auth.js`, `server/src/index.js`, and `server/package.json`. |
| **1.4** | `FOUND-04` | Strict `:id`/numeric validation, `formatBytes` `BIGINT` fix, `App.jsx` API client reuse & nested `<PageShell>` cleanup (plus minor hygiene items noted in `UI_THEME.md` §10) | **Completed & Verified (2026-12-28) — Reviewer: APPROVED WITH MINOR ISSUES (1 MEDIUM + 3 LOW fixed); 24/24 server tests passed; client build passed** | Created `server/src/utils/validation.js` and `server/test/found-04.test.js`; updated `server/src/api/files.js`, `client/src/utils/upload.js`, `client/src/App.jsx`, `client/src/components/ui/MotionPrimitives.jsx`, and `client/src/pages/DashboardPage.jsx`. |

## Change Log

- **2026-12-28 — Plan 1.4 (`FOUND-04`):** Created `server/src/utils/validation.js` (`parsePositiveInt` with `{ min, max, trim }` and `parseFileId` with `trim: false`, `PG_INT4_MAX`), hardened `server/src/api/files.js` (strict body/field/ID validation across `/init` and all `:id` routes, trimmed persisted `idempotencyKey`/`md5`/`etag`, explicit `RETURNING` columns on `POST /:id/parts`), added `server/test/found-04.test.js` (unit + route tests with `closeAllConnections`), and applied client hygiene matching `UI_THEME.md` in `client/src/utils/upload.js` (removed unused `abortUpload` import, safe `BIGINT`/bounds-clamped `formatBytes`), `client/src/App.jsx` (reused `getMe`/`logout` from `@/api/client`, memoized `handleLogout` with `useCallback`, removed duplicate outer `<PageShell>`), `client/src/components/ui/MotionPrimitives.jsx` (destructured `size` prop on `GlowButton`), and `client/src/pages/DashboardPage.jsx` (removed unused `PART_SIZE` import, replaced `document.querySelector` with `fileInputRef`). Reviewer approved with 1 MEDIUM + 3 LOW items (all fixed); `24/24` server tests passed and client build passed.

- **2026-12-28 — Plan 1.3 (`FOUND-03`):** Created `server/src/config/cookies.js` (`getCookieOptions()` defaulting to `SameSite=Lax` with `HttpOnly` and `Secure` in prod or `SameSite=None`), updated `server/src/middleware/rateLimit.js` (JSON `{ error }` on `429`, standard headers), hardened `server/src/api/auth.js` (strict credential validation, session regeneration before `INSERT` on `/register` and before assigning `userId` on `/login`, `23505` handling, `app.locals.clearCookieOptions` parity on logout, contextual logging), refactored `server/src/index.js` (`createApp()`, `/api` JSON 404 before prod `client/dist` static/SPA serving with normalized path, `400` invalid JSON and `413` body-too-large handlers, guarded `isMain` startup checks), added `server/test/found-03.test.js`, and added `test` script to `server/package.json`. Reviewer approved with 4 LOW items (all polished); `16/16` server tests passed and client production build passed.
- **2026-12-28 — Plan 1.2 (`FOUND-02`):** Hardened `server/src/services/r2.js` (`requestChecksumCalculation: 'WHEN_REQUIRED'`, optional signed `ContentMD5`/`ContentLength` on `getUploadPartUrl`, plus `listParts`, `headObject`, `getBucketCors`, and `putBucketCors`), created `server/scripts/verify-b2.js` and `server/scripts/set-b2-cors.js`, and added `verify:b2` and `cors:b2` scripts to `server/package.json`. Reviewer approved; applied CORS via `npm run cors:b2` and passed all 8/8 live checks in `npm run verify:b2`.
- **2026-12-28 — Plan 1.1 (`FOUND-01`):** Created `UI_THEME.md` documenting all existing colors, dark mode/ambient background, typography, spacing/layout/mobile behavior, radii/borders/shadows/focus rings, animations/reduced-motion, icons/`input-otp`, reusable components, page structures, and strict preservation rules. Initialized `PROGRESS.md`.
