# Requirements: File Share CSI — Temporary-Code File Sharing App

**Defined:** 2026-12-28
**Core Value:** A logged-in sender can reliably upload a file of up to 500 MiB over an unreliable network—with verified per-part integrity and resumability—and share a temporary code that lets a recipient download the exact, uncorrupted file while enforcing strict ownership, storage quotas, and revocation.

## v1 Requirements

Requirements for v1 release. Each maps to a Vertical MVP roadmap phase.

### Foundation, Theme & Storage Verification

- [x] **FOUND-01**: Existing UI theme (colors, typography, spacing, radii, shadows, animations, dark mode, icons, mobile behavior) is documented in `UI_THEME.md` with source file references and reviewed before any UI edits; existing components/styles are preserved.
- [x] **FOUND-02**: Backblaze B2 private bucket setup (bucket-scoped application key, CORS allowing `PUT`/`GET`, `Content-MD5`, `Content-Type`, exposing `ETag`, and `requestChecksumCalculation: "WHEN_REQUIRED"`) is verified end-to-end for multipart upload, resume, signed download, and wrong-MD5 rejection.
- [x] **FOUND-03**: Auth and shared server foundations are hardened: strict string/email validation, JSON `{ error }` payloads on `429` rate limits, centralized `getCookieOptions()` helper enforcing `HttpOnly`, `Secure` (prod), and `SameSite=Lax`, and Express serving built `client/dist` from the same origin in production.
- [x] **FOUND-04**: Request validation and error hygiene eliminate crash paths: strict positive-integer validation for `:id`, `size`, `partSize`, `partNumber`, and `expiresInHours`; safe numeric conversion in `formatBytes` for PostgreSQL `BIGINT` strings; and removal of duplicated Axios auth helpers / nested `<PageShell>` wrappers.

### Verified Multipart Upload

- [x] **UPLD-01**: Browser slices files into `8 MiB` chunks (never loading the full file into memory) and computes each chunk's MD5 (`spark-md5`), rejecting empty (`0`-byte) files and files over `500 MiB` (`500 × 1024 × 1024` bytes) with clear messages.
- [x] **UPLD-02**: `POST /api/files/init` accepts file metadata, part MD5 manifest, expiry (`1h`, `24h` default, `7d`), and idempotency key; repeated start requests with the same `(owner_id, idempotency_key)` return the existing upload without creating duplicates.
- [x] **UPLD-03**: `POST /api/files/:id/part-url` signs `UploadPartCommand` URLs enforcing both `Content-MD5` and `Content-Length` so corrupted or oversized part uploads are rejected by Backblaze B2.
- [x] **UPLD-04**: Every route accepting a file/upload ID enforces ownership (`AND owner_id = $2`) and returns HTTP `404` for missing or unauthorized IDs; late part-URL/part-record requests on non-`uploading` files are rejected.
- [x] **UPLD-05**: Upload completion (`POST /api/files/:id/complete`) atomically transitions `uploading → completing → ready` via a conditional DB update, verifies contiguous parts and B2 object size (`HeadObject`), handles duplicate/concurrent completion calls with one code, and repairs status if the server crashed mid-completion.

### Progress, Retry & Resume

- [x] **RESM-01**: Browser uploads up to 3 parts concurrently using `XMLHttpRequest` with live aggregate progress display, preventing accidental concurrent `startUpload` collisions from overwriting active upload state.
- [x] **RESM-02**: Failed part uploads retry up to 5 times with exponential backoff and random jitter; expired presigned part URLs are transparently refreshed via `POST /api/files/:id/part-url`.
- [x] **RESM-03**: Upload automatically pauses when the browser goes offline and resumes when connectivity returns without losing completed parts.
- [x] **RESM-04**: `GET /api/files/:id` returns upload status, part manifest, and reconciles DB records against Backblaze B2's `ListParts` response so parts whose HTTP reply was lost are not re-sent.
- [x] **RESM-05**: After a browser refresh, a sender can pick an unfinished upload and re-select the file; all recomputed `8 MiB` part MD5s must match stored hashes (rejecting a different file), and only missing parts are uploaded. Cancelling mid-upload (including before `init` completes) aborts cleanly, moves status to `cancelled`, and never corrupts `ready` files.

### Temporary Sharing & Download

- [x] **SHAR-01**: Completed uploads receive a unique, never-reused 8-character code from `23456789ABCDEFGHJKMNPQRSTUVWXYZ` generated with a CSPRNG, retrying on collision.
- [x] **SHAR-02**: `POST /api/share/:code/download` validates status and expiry, returns a 5-minute presigned `GetObjectCommand` URL downloading as an attachment, and records link issuance in `transfer_history`.
- [x] **SHAR-03**: Invalid, expired, and revoked codes return the identical HTTP `404` `{ error: "Share code is invalid or no longer available" }` on both `GET /api/share/:code` and `POST /api/share/:code/download`; double lookup and `429` error handling bugs in `SharePage.jsx` are fixed.

### Revocation, Quotas, Cleanup & History

- [x] **LIFE-01**: `POST /api/files/:id/revoke` transitions an owned `ready` file to `revoked` (blocking all new lookup/download requests) and logs a `revoke`/`success` event in `transfer_history`.
- [x] **LIFE-02**: `POST /api/files/init` reserves space inside a PostgreSQL transaction preventing concurrent bypass, enforcing `2 GiB` per user and `9.0 GiB` global cap across `uploading`, `completing`, and `ready` files.
- [x] **LIFE-03**: Overlap-guarded cleanup runs on server startup and every 15 minutes in-process to abort `uploading` files abandoned for 24+ hours (freeing quota) and delete expired/revoked B2 objects (updating status to `expired` when due); B2 incomplete-multipart lifecycle rule is documented.
- [x] **LIFE-04**: `GET /api/history` returns the latest 50 events (`upload`: `success`/`cancelled`/`failed`; `download`: `success`; `revoke`: `success`) for files owned by the logged-in user (including anonymous downloads), displayed inside the existing `DashboardPage.jsx` reusing existing theme components.

### Verification, Failure Testing & Documentation

- [x] **QUAL-01**: Automated tests (unit/integration) cover auth/validation, ownership `404` isolation, transactional quota concurrency, idempotent init, atomic/concurrent complete, uniform share-code `404`s, cancel/revoke guards, and cleanup.
- [x] **QUAL-02**: End-to-end / failure-mode checks validate the Definition of Done: `500 MiB` SHA-256 round-trip, wrong-MD5 rejection, network drop/reconnect, refresh resume with missing parts only, simultaneous multi-user uploads, and revoked code denial.
- [x] **QUAL-03**: `README.md` enables a fresh clone to run the app and documents setup, architecture/technical decisions, B2 CORS & lifecycle config, all edge cases, and explicit limitations (already-issued links, link-issuance-only tracking, interrupted downloads past link expiry, no malware scanning).

## v2 Requirements

Deferred to future release. Tracked here but not in the current roadmap.

### Deployment

- **DEPL-01**: Render deployment blueprint (`render.yaml`) and production UptimeRobot ping configuration for `/api/health` (deferred — owner will set up Render hosting later).

## Out of Scope

Explicitly excluded. Documented to prevent scope creep.

| Feature | Reason |
|---------|--------|
| Recipient authentication | Recipients download purely with a temporary 8-character code |
| UI redesign or restyling | Preserve existing dark glassmorphic theme (`UI_THEME.md`) |
| Server-side file storage or byte proxying | Files flow directly browser ↔ Backblaze B2 via presigned URLs |
| Paid storage or payment methods | Must stay strictly under Backblaze B2's 10 GB free tier |
| Malware scanning | Explicitly documented limitation in `README.md` |
| Invalidating already-issued 5-min download links on revocation | Explicitly documented limitation of direct presigned downloads |
| Tracking download completion or resuming past link expiry | Explicitly documented limitations of direct presigned downloads |
| Render deployment blueprint (`render.yaml`) | Deferred — owner plans Render + UptimeRobot pings on `/api/health` later |

## Traceability

Which phases cover which requirements. Updated during roadmap creation.

| Requirement | Phase | Status |
|-------------|-------|--------|
| FOUND-01 | Phase 1 | Complete |
| FOUND-02 | Phase 1 | Complete |
| FOUND-03 | Phase 1 | Complete |
| FOUND-04 | Phase 1 | Complete |
| UPLD-01 | Phase 2 | Complete |
| UPLD-02 | Phase 2 | Complete |
| UPLD-03 | Phase 2 | Complete |
| UPLD-04 | Phase 2 | Complete |
| UPLD-05 | Phase 2 | Complete |
| RESM-01 | Phase 3 | Complete |
| RESM-02 | Phase 3 | Complete |
| RESM-03 | Phase 3 | Complete |
| RESM-04 | Phase 3 | Complete |
| RESM-05 | Phase 3 | Complete |
| SHAR-01 | Phase 4 | Complete |
| SHAR-02 | Phase 4 | Complete |
| SHAR-03 | Phase 4 | Complete |
| LIFE-01 | Phase 5 | Complete |
| LIFE-02 | Phase 5 | Complete |
| LIFE-03 | Phase 5 | Complete |
| LIFE-04 | Phase 5 | Complete |
| QUAL-01 | Phase 6 | Complete |
| QUAL-02 | Phase 6 | Complete |
| QUAL-03 | Phase 6 | Complete |

**Coverage:**
- v1 requirements: 24 total
- Mapped to phases: 24
- Unmapped: 0

---
*Requirements defined: 2026-12-28*
*Last updated: 2026-12-28 after initial definition*
