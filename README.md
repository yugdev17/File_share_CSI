# File Share CSI

Temporary-code file sharing for files up to **500 MiB**. Authenticated senders upload directly from the browser to a private Backblaze B2 bucket in verified `8 MiB` multipart chunks and share an unambiguous **8-character code**; anonymous recipients enter the code on desktop or mobile to download the exact file through a short-lived signed URL.

---

## 1. Overview & Key Features

**Core Capabilities:**

1. **Authentication & Sessions** — Email/password registration and login with `bcryptjs` (12 salt rounds), PostgreSQL-backed session cookies (`connect-pg-simple`), session regeneration on login/register, and cross-tab auth synchronization.
2. **Direct Multipart Uploads with Live Progress** — Browser-to-Backblaze B2 uploads in `8 MiB` parts (up to `500 MiB` per file) with 3-way concurrency, live byte/percentage progress via `XMLHttpRequest` (`upload.onprogress`), automatic retries, and offline pause/resume.
3. **Interrupted Upload Recovery** — Cross-refresh and network-drop recovery backed by a non-blocking, per-user IndexedDB chunk cache, an MD5-verified file-picker fallback, and server-side B2 `ListParts` reconciliation.
4. **Temporary Share Code Generation** — Unambiguous 8-character CSPRNG share codes issued upon verified completion with selectable expiry (`1h`, `24h`, or `7d` / `168h`).
5. **Anonymous Retrieval by Code** — Recipients open `/share` or `/s/:code` (no login required), inspect basic metadata (name, size, MIME type, expiry), and download directly via a 5-minute presigned B2 attachment URL.
6. **Access Management & Revocation** — Senders view active/completed/failed uploads in **My files** and copy share codes (while full `/s/<code>` share links can be copied on the **Upload complete** banner and on `SharePage`), revoke active codes immediately (returning uniform HTTP `404` on subsequent lookups), cancel in-progress uploads, and delete file records/objects.
7. **Transfer History** — Authenticated activity log (`GET /api/history`, latest 50 events) recording upload completions, failures, cancellations, revocations, and anonymous or authenticated download link requests.

---

## 2. Tech Stack & Project Layout

| Layer | Technologies |
|-------|-------------|
| **Frontend (`client/`)** | React 18, React Router 6, Vite 5, Tailwind CSS 3, Motion (`motion/react`), Axios, `spark-md5`, `input-otp`, `lucide-react` |
| **Backend (`server/`)** | Node.js (ESM), Express 4, PostgreSQL (`pg`), `connect-pg-simple`, `express-session`, `bcryptjs`, `express-rate-limit`, `cors`, `uuid`, `@aws-sdk/client-s3`, `@aws-sdk/s3-request-presigner` |
| **Object Storage** | Private Backblaze B2 bucket via its S3-compatible API |
| **Database** | PostgreSQL (`users`, `files`, `parts`, `transfer_history`, `session`) |

### Project Layout

```text
File_share_CSI/
├── client/
│   ├── .env.example                 # Frontend environment template
│   ├── vite.config.js               # Vite dev server (:5173) + /api proxy to :3000
│   ├── test/                        # Client unit & cache tests (node --test)
│   └── src/
│       ├── App.jsx                  # Routing (/login, /logout, /share, /s/:code, /) & auth gate
│       ├── api/client.js            # Credentialed Axios client + cross-tab auth sync
│       ├── pages/                   # LoginPage, DashboardPage, SharePage
│       ├── components/ui/           # GlassCard, MotionPrimitives, ParticleSphere, ShareCodeInput
│       ├── utils/                   # upload.js, uploadCore.js, uploadCache.js
│       └── styles/app.css           # Tailwind directives & CSS color tokens
├── server/
│   ├── .env.example                 # Backend environment template
│   ├── scripts/
│   │   ├── set-b2-cors.js           # Applies S3 CORS rules to the B2 bucket
│   │   ├── verify-b2.js             # Live 8-check Backblaze B2 verification script
│   │   └── verify-dod.js            # Live 8-check Definition-of-Done integration script
│   ├── test/                        # Server unit & E2E integration tests (node --test)
│   └── src/
│       ├── index.js                 # Express app factory, static serving, cleanup startup
│       ├── config/                  # db.js (pg Pool), cookies.js (cookie options)
│       ├── db/                      # schema.sql, migrate.js
│       ├── middleware/              # auth.js (requireAuth), rateLimit.js
│       ├── api/                     # auth.js, files.js, share.js, history.js
│       ├── services/                # storage.js (B2 S3 client wrapper), cleanup.js
│       └── utils/                   # shareCode.js, validation.js
├── docs/
│   └── UI_THEME.md                  # Preserved design tokens and dark glass theme reference
└── README.md
```

**Related Docs:**
- [docs/UI_THEME.md](docs/UI_THEME.md) — Existing obsidian + emerald dark glass design system and component styles.

---

## 3. Architecture & Technical Decisions

Every major design choice is documented here along with why it was made:

- **Zero-proxy direct browser ↔ Backblaze B2 transfers** — Express never receives or streams uploaded/downloaded file bytes. Instead, it authenticates users, enforces quotas, tracks metadata in PostgreSQL, and issues short-lived presigned URLs (15 min for `UploadPart`, 5 min for `GetObject`). This keeps zero uploaded bytes on server disk or in PostgreSQL and avoids exhausting server RAM/bandwidth on 500 MiB transfers.
- **`8 MiB` multipart slicing + upfront MD5 manifests** — Before calling `/api/files/init`, the browser slices the file into `8 MiB` chunks (`63` parts for `500 MiB`) and computes a base64 MD5 hash for each part with `spark-md5`. The server persists the manifest in `parts` and signs every presigned `UploadPart` URL with both `Content-MD5` and `Content-Length`. The S3 client sets `requestChecksumCalculation: "WHEN_REQUIRED"` so the AWS SDK does not inject incompatible `x-amz-checksum-crc32` headers that would break browser `PUT` signatures against B2.
- **3-way concurrent `XMLHttpRequest` uploads with retries & offline pause** — Up to `3` parts upload in parallel via `XMLHttpRequest` (chosen over `fetch` because `xhr.upload.onprogress` exposes smooth byte-level upload progress). Each part retries up to `5` times on transient failures (network errors, `403`, `408`, `429`, `5xx`) using **equal-jitter exponential backoff** (`500 ms` base, `15 s` cap) and fetches a **fresh presigned URL on every retry**. Each part request uses a `180 s` timeout, and browser `offline`/`online` events automatically pause and resume active transfers. Non-retryable `400`/`401`/`404`/`409` responses (including B2 `BadDigest` integrity rejections) fail fast.
- **Two-layer refresh resume + server reconciliation** —
  1. *IndexedDB chunk cache (`file_share_upload_cache`)*: While uploading starts immediately (non-blocking), chunks are persisted in an origin-sandboxed, `userId`-scoped IndexedDB store. Each chunk is deleted as soon as its part completes (self-shrinking), expired after `24 h`, handled safely on storage quota errors, and wiped on logout or account switch.
  2. *MD5-verified file-picker fallback*: If the browser cache is missing, incomplete, or fails MD5 verification (e.g., different browser or cleared storage), the user can re-select the original file and only parts matching the stored manifest MD5s are uploaded.
  3. *Server-side reconciliation (`GET /api/files/:id`)*: For `uploading` records, the backend calls B2 `ListParts` and compares remote `PartNumber`/`Size`/`ETag` against the database manifest so already-uploaded parts are skipped rather than re-sent.
- **Atomic `uploading → completing → ready` state machine** — `POST /api/files/:id/complete` atomically claims the transition from `uploading` to `completing`, verifies every manifest part exists with matching size and ETag, calls B2 `CompleteMultipartUpload`, and confirms final object size via `HeadObject` before setting `status = 'ready'` and assigning a share code. If the server crashed mid-completion (leaving a row in `completing` after B2 already assembled the object), a retry repairs the row via `HeadObject` instead of duplicating or stranding the upload.
- **Unbiased CSPRNG share codes & anti-enumeration** — Share codes are `8` characters drawn via `crypto.randomInt` from a `31`-character unambiguous alphabet (`23456789ABCDEFGHJKMNPQRSTUVWXYZ`, omitting visually confusing `0/O/1/I/L`). Lookups (`GET /api/share/:code`, `POST /api/share/:code/download`) return the exact same HTTP `404` payload (`"Share code is invalid or no longer available"`) for malformed, nonexistent, expired, and revoked codes, and are rate-limited to `10 req/min/IP` alongside login.
- **Transactional quotas & overlap-guarded cleanup** — Storage limits are `2 GiB` per user and `9.0 GiB` global (~`9.66` decimal GB, safely under B2's `10 GB` free tier). Active usage (`uploading`, `completing`, `ready`) is checked inside a PostgreSQL transaction guarded by `pg_advisory_xact_lock` (`73910421`) so concurrent uploads cannot oversubscribe quota. A background cleanup scheduler runs at startup and every `15 minutes` (overlap-guarded) to abort abandoned `uploading` uploads older than `24 hours`, mark overdue `ready` files `expired`, and delete B2 objects for `expired`/`revoked` files while tracking completion via `storage_deleted_at`.
- **Session security & cross-tab sync** — Passwords use `bcryptjs` (`12` rounds). Sessions persist in PostgreSQL (`session` table, 7-day TTL) with `HttpOnly`, `Secure` (in production or when `SameSite=none`), and `SameSite=Lax` cookies by default. Client auth changes propagate across open tabs via `BroadcastChannel` (`file_share_auth`) with a `localStorage` fallback (`file_share_auth_event`) so logout or account switches immediately clear cached upload chunks and UI state.
- **Dashboard workspace** — Preserves the obsidian + emerald dark glass design system ([docs/UI_THEME.md](docs/UI_THEME.md)) with three tabs (**Upload** | **My files** | **Transfer history**) and an Account dropdown displaying a live storage usage bar.

---

## 4. Setup from a Fresh Clone

### Prerequisites

- **Node.js** `>= 20` (with npm)
- **PostgreSQL** database (local instance or hosted provider such as Neon or Supabase)
- **Backblaze B2** account with:
  - A **private** bucket
  - A **bucket-scoped normal application key** (never use the master key) with read/write/delete/list capabilities for that bucket

### Environment Variables

#### Backend (`server/.env`)

Copy `server/.env.example` to `server/.env` and fill in your values:

| Variable | Example / Default | Purpose |
|----------|-------------------|---------|
| `DATABASE_URL` | `postgres://user:password@localhost:5432/dbname` | PostgreSQL connection string (required) |
| `SESSION_SECRET` | `replace_with_a_long_random_string` | Secret used to sign session cookies (required) |
| `CLIENT_ORIGIN` | `http://localhost:5173` | Allowed frontend origin for Express CORS and `cors:b2` |
| `B2_ACCESS_KEY_ID` | `replace_with_b2_application_key_id` | Backblaze B2 bucket-scoped application key ID |
| `B2_SECRET_ACCESS_KEY` | `replace_with_b2_application_key` | Backblaze B2 bucket-scoped application key secret |
| `B2_BUCKET_NAME` | `replace_with_bucket_name` | Private Backblaze B2 bucket name |
| `B2_ENDPOINT` | `https://s3.<region>.backblazeb2.com` | Backblaze B2 S3-compatible endpoint URL |
| `B2_REGION` | `replace_with_b2_region` | B2 region matching the endpoint (e.g. `us-west-004`) |
| `NODE_ENV` | `development` | Set to `production` to enable `Secure` cookies and serve `client/dist` |
| `COOKIE_SAMESITE` | `lax` (commented out / default) | Override only if cross-site cookies are required (`none` forces `Secure`) |
| `PORT` | `3000` | HTTP port the Express server listens on |

#### Frontend (`client/.env`)

Copy `client/.env.example` to `client/.env` for split-origin local dev (optional in same-origin production builds, where the client falls back to `'/api'`):

| Variable | Example / Default | Purpose |
|----------|-------------------|---------|
| `VITE_API_BASE_URL` | `http://localhost:3000/api` | Base URL for backend API requests |

### Step-by-Step Local Setup

```bash
# 1. Install dependencies
npm --prefix server install
npm --prefix client install

# 2. Copy environment templates (then edit both files with your own values)
cp server/.env.example server/.env
cp client/.env.example client/.env

# 3. Apply CORS rules to your Backblaze B2 bucket (uses CLIENT_ORIGIN from server/.env)
npm --prefix server run cors:b2

# 4. Verify live Backblaze B2 configuration (8 checks, cleans up its temp object)
npm --prefix server run verify:b2

# 5. Apply PostgreSQL database schema
npm --prefix server run migrate

# 6. Start backend (port 3000) and frontend (port 5173) in separate terminals
npm --prefix server run dev
npm --prefix client run dev
```

### Production Same-Origin Build (Local Check)

```bash
# Build static frontend to client/dist/
npm --prefix client run build

# Serve API and client/dist/ from the same origin (Express checks NODE_ENV=production)
NODE_ENV=production npm --prefix server start
```

> Note: When running `NODE_ENV=production` locally over plain HTTP, `Secure` session cookies require HTTPS in most browsers (except `localhost` in Chromium). Use a reverse proxy / HTTPS host in real deployments.

---

## 5. Backblaze B2 Configuration (CORS & Lifecycle Rule)

### S3 CORS Rules

Browser multipart uploads send `PUT` requests with `Content-MD5` and must read back the `ETag` response header. `npm --prefix server run cors:b2` (`server/scripts/set-b2-cors.js`) applies the following S3 CORS rule using `CLIENT_ORIGIN` from `server/.env`:

```json
[
  {
    "AllowedOrigins": ["<CLIENT_ORIGIN>"],
    "AllowedMethods": ["PUT", "GET", "HEAD"],
    "AllowedHeaders": ["Content-MD5", "Content-Type"],
    "ExposeHeaders": ["ETag"],
    "MaxAgeSeconds": 3600
  }
]
```

`CLIENT_ORIGIN` also accepts a comma-separated list (e.g., `https://<app>.onrender.com,http://localhost:5173`) when configuring Backblaze B2 CORS for both production and local development.

If your bucket-scoped application key does not have the `writeBuckets` capability, `set-b2-cors.js` prints the equivalent Backblaze B2 CLI rule (`corsRuleName: "file-share-csi-s3-uploads"`, `allowedOperations: ["s3_put", "s3_get", "s3_head"]`, `allowedHeaders: ["content-md5", "content-type"]`, `exposeHeaders: ["etag"]`, `maxAgeSeconds: 3600`) and example `b2 bucket update --cors-rules ... <bucket-name> allPrivate` command so you can run it once with a key that has `writeBuckets`.

### Lifecycle Rule (Recommended Defense-in-Depth)

The server's cleanup scheduler automatically aborts abandoned `uploading` uploads after **24 hours** and deletes `expired`/`revoked` objects. As defense-in-depth (e.g., if an upload is never tracked in the DB or the server is offline), configure a **Backblaze B2 Lifecycle Rule** on the bucket:

- **In the B2 Web Console:** Open your bucket → **Lifecycle Settings** → select **Keep only the last version** (or keep prior versions for `1` day via `daysFromHidingToDeleting: 1` if desired), and configure **unfinished large file / incomplete multipart upload cleanup** after **`1`** day.
- **Via S3-compatible API / B2 CLI:** Use an S3 lifecycle rule with `AbortIncompleteMultipartUpload: { DaysAfterInitiation: 1 }` (or B2 native `daysFromStartingToCancelingUnfinishedLargeFiles: 1` — verify the exact field name in your B2 bucket settings/CLI version). The app's own 24-hour cleanup job handles aborts automatically as the primary mechanism.

> **Important:** Do **NOT** set `daysFromUploadingToHiding: 1`! That rule hides *completed* files 1 day after upload, which would break active `7`-day (`168`-hour) shares.

This ensures orphaned multipart upload fragments cannot quietly consume your `10 GB` free storage tier.

---

## 6. API Reference

All routes are mounted under `/api`. Protected routes require a valid PostgreSQL session cookie (`requireAuth`). Unknown `/api/*` paths return JSON `404`.

| Method | Path | Auth | Purpose |
|--------|------|------|---------|
| `GET` | `/api/health` | Public | Liveness probe returning `{ status: "ok" }` |
| `POST` | `/api/auth/register` | Public | Register a new account (validates email/password, hashes with `bcrypt` cost 12, regenerates session) |
| `POST` | `/api/auth/login` | Public (10/min/IP) | Sign in and establish session cookie |
| `POST` | `/api/auth/logout` | Public / Session | Destroy session and clear cookie (succeeds cleanly even if already logged out) |
| `GET` | `/api/auth/me` | Session | Return authenticated user profile (`id`, `email`, `created_at`) |
| `POST` | `/api/files/init` | Required | Validate size (`1..500 MiB`), expiry (`1`/`24`/`168h`), and `8 MiB` MD5 manifest; enforce quotas transactionally; create B2 multipart upload |
| `GET` | `/api/files` | Required | List authenticated user's files |
| `GET` | `/api/files/:id` | Required (owner) | Fetch file status and reconcile `uploading` records against B2 `ListParts` |
| `POST` | `/api/files/:id/part-url` | Required (owner) | Generate 15-min presigned `UploadPart` URL signed with manifest `Content-MD5` & `Content-Length` |
| `POST` | `/api/files/:id/parts` | Required (owner) | Record uploaded `ETag` for a manifest part |
| `POST` | `/api/files/:id/complete` | Required (owner) | Atomically move `uploading → completing → ready`, run `CompleteMultipartUpload` + `HeadObject` size check, repair crashed completions, and issue 8-char share code |
| `POST` | `/api/files/:id/abort` | Required (owner) | Safely abort an in-progress upload without affecting finalized or concurrent uploads |
| `POST` | `/api/files/:id/revoke` | Required (owner) | Immediately revoke a `ready` file's share code so lookups/downloads return `404` |
| `DELETE` | `/api/files/:id` | Required (owner) | Remove file record and delete/abort associated storage object |
| `GET` | `/api/share/:code` | Public (10/min/IP) | Return metadata (`name`, `size`, `mime_type`, `expires_at`) for an active share code; uniform `404` otherwise |
| `POST` | `/api/share/:code/download` | Public (10/min/IP) | Return 5-min presigned B2 attachment download URL and log `download` event to `transfer_history`; uniform `404` otherwise |
| `GET` | `/api/history` | Required | List the latest 50 transfer history events for the authenticated user's files |

---

## 7. Edge Cases Handled

| Edge Case | How It Is Handled |
|-----------|-------------------|
| **Duplicate `/init` request** | `(owner_id, idempotency_key)` unique constraint returns the existing upload if file name, size, part size, and MD5 manifest match; rejects conflicting reuse. |
| **Duplicate or concurrent `/complete`** | Atomic `UPDATE ... WHERE status = 'uploading'` claims completion once; duplicate callers see the existing state or repaired `ready` result without double-completing. |
| **Server crash mid-completion** | Rows stuck in `completing` are reconciled against B2 via `HeadObject` on retry; verified objects transition cleanly to `ready` with a share code, while size mismatches are deleted and marked failed once. |
| **Lost part upload reply** | Browser retries fetch fresh presigned URLs; `GET /api/files/:id` calls B2 `ListParts` to discover parts already persisted in storage and skips redundant uploads. |
| **Wrong file selected on resume** | File-picker resume recomputes chunk MD5s and rejects files that do not match the server's persisted part manifest before uploading any bytes. |
| **Cancel mid-upload / early cancel** | Aborting via `AbortController` halts active XHRs and background IndexedDB writes, waits for aborted cache writes to settle before wiping cached chunks, and calls `POST /api/files/:id/abort`. |
| **24-hour abandoned upload** | Background cleanup job (`server/src/services/cleanup.js`) aborts B2 multipart uploads still in `uploading` after 24 hours, marks rows `failed`, and logs history; B2 lifecycle rule provides 1-day backup cleanup. |
| **Expired or revoked file** | Status check and `expires_at > NOW()` gate share lookups and downloads immediately; both return an identical HTTP `404` response, and cleanup deletes B2 objects asynchronously via `storage_deleted_at`. |
| **0-byte or >500 MiB file** | Rejected immediately on both client (`DashboardPage`) and server (`validatePartsManifest` / `parsePositiveInt` bounds `1 .. 524,288,000` bytes). |
| **Offline drop / reconnect** | Browser `offline` pauses active transfers with clear UI status; `online` automatically resumes pending parts without losing completed chunks. |
| **Cross-tab account switch or logout** | `BroadcastChannel` (`file_share_auth`) with `localStorage` fallback notifies sibling tabs to re-verify session state, clear UI state, and wipe the outgoing user's IndexedDB upload cache. |
| **Concurrent quota exhaustion** | `pg_advisory_xact_lock` serializes active usage sums (`uploading` + `completing` + `ready`) inside the `/init` transaction so parallel uploads cannot exceed `2 GiB`/user or `9.0 GiB` global quota. |

---

## 8. Testing & Verification

| Command | Description | Latest Verified Result |
|---------|-------------|------------------------|
| `npm --prefix server test` | Server unit & E2E integration suite (`node --test test/*.test.js`) | **97 tests passed** (20 suites, 0 failed) |
| `npm --prefix client test` | Client upload engine & IndexedDB cache suite (`node --test test/*.test.js`) | **20 tests passed** (0 failed) |
| `npm --prefix client run build` | Production Vite build into `client/dist/` | Verified clean build |
| `npm --prefix server run verify:b2` | Live Backblaze B2 8-check suite (`1`, `2`, `3a`, `3b`, `4`, `5`, `6`, `7`: init, signed PUT, wrong MD5/length rejection, `ListParts` resume, complete + `HeadObject`, signed download SHA-256, CORS preflight + `ETag`) | 8 live checks (cleans up temp object) |
| `npm --prefix server run verify:dod` | Live 8-check Definition-of-Done integration suite (default `17 MiB` = 3 parts); requires the server to be running first (checks `/api/health`) and supports `--base-url <url>` | 8 live checks |
| `npm --prefix server run verify:dod -- --full-500mb` | Full `500 MiB` (`63` parts) SHA-256 round-trip verification (same running-server & `--base-url <url>` requirement) | Run sparingly — consumes `500 MB` of Backblaze B2's `1 GB/day` free download egress quota |

---

## 9. Known Limitations

1. **Issued links remain valid until expiry** — A download link already issued (`5`-minute presigned B2 URL) continues to work until it expires, even if the sender revokes or deletes the file immediately afterward.
2. **Download completion cannot be confirmed** — Because recipients download directly from Backblaze B2 (zero-proxy architecture), the app can only record that a download link was issued, not whether the transfer finished.
3. **Interrupted downloads after 5 minutes** — An interrupted download may require entering the share code again to obtain a fresh presigned URL once the 5-minute link expires.
4. **No malware scanning** — Uploaded content is stored and served as-is without antivirus or malware scanning.

---

## 10. Deployment Notes (Render + UptimeRobot)

In production, Express serves both the API (`/api/*`) and the built SPA (`client/dist/`) from the **same origin** whenever `NODE_ENV=production` and `client/dist/index.html` exists. `app.set('trust proxy', 1)` is configured so secure cookies and IP-based rate limits behave properly behind Render's reverse proxy.

> `render.yaml` is intentionally deferred for now; configure the Web Service directly in the Render dashboard.

- **Build command:**
  ```bash
  npm --prefix server install && npm --prefix client install && npm --prefix client run build
  ```
- **Start command:**
  ```bash
  npm --prefix server start
  ```
  (Run `npm --prefix server run migrate` once against the production database before or as part of initial deploy.)
- **Production environment variables:**
  - `NODE_ENV=production`
  - `CLIENT_ORIGIN=https://<your-app-domain>` (must match the exact deployed origin; also re-run `npm --prefix server run cors:b2` with this origin so B2 accepts browser `PUT` uploads from the deployed site)
  - `DATABASE_URL=<production-postgres-connection-string>`
  - `SESSION_SECRET=<long-random-secret>`
  - `B2_ACCESS_KEY_ID`, `B2_SECRET_ACCESS_KEY`, `B2_BUCKET_NAME`, `B2_ENDPOINT`, `B2_REGION`
- **Optional keep-alive (UptimeRobot):** Configure an HTTP(S) monitor pinging `https://<your-app-domain>/api/health` (returns HTTP `200` `{ "status": "ok" }`) to keep the Render free-tier instance warm if desired.
