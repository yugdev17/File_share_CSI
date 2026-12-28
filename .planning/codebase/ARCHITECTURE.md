---
last_mapped_commit: 1f8c3592e5003b6b6b62f27215c57873a3fb9283
last_mapped_at: 2026-12-28
---
<!-- refreshed: 2026-12-28 -->
# Architecture

**Analysis Date:** 2026-12-28

## System Overview

```text
┌─────────────────────────────────────────────────────────────────────────┐
│                        Browser Client (React SPA)                       │
├────────────────────┬─────────────────────────┬──────────────────────────┤
│    Route Pages     │    UI Components        │   API & Upload Utils     │
│  `client/src/pages/`│ `client/src/components/`│  `client/src/api/`       │
│  `LoginPage.jsx`   │ `GlassCard.jsx`         │  `client.js`             │
│  `DashboardPage.jsx`│ `MotionPrimitives.jsx` │  `client/src/utils/`     │
│  `SharePage.jsx`   │ `ParticleSphere.jsx`    │  `upload.js`             │
│                    │ `ShareCodeInput.jsx`    │                          │
└─────────┬──────────┴─────────────────────────┴────────────┬─────────────┘
          │ HTTP JSON + Session Cookie (`connect.sid`)      │ Direct PUT (presigned URL)
          ▼                                                 │ (5 MiB chunks, MD5 + ETag)
┌─────────────────────────────────────────────────┐         │
│         Express API Server (`server/src/`)      │         │
│  Entry: `server/src/index.js`                   │         │
├──────────────────┬──────────────┬───────────────┤         │
│  `api/auth.js`   │`api/files.js`│ `api/share.js`│         │
│  Middleware: `middleware/auth.js`, `rateLimit.js`         │
│  Services: `services/r2.js` (S3 client for B2)  │         │
│  Utils: `utils/shareCode.js`                    │         │
└─────────┬────────────────────────┬──────────────┘         │
          │ `pg.Pool` SQL          │ `@aws-sdk/client-s3`   │
          ▼                        ▼                        ▼
┌─────────────────────────┐  ┌────────────────────────────────────────────┐
│       PostgreSQL        │  │  Backblaze B2 (S3-Compatible Object Store) │
│  `users`, `files`,      │  │  Multipart upload & presigned GET download │
│  `parts`, `session`,    │  │  (configured via `B2_*` env vars)          │
│  `transfer_history`     │  └────────────────────────────────────────────┘
└─────────────────────────┘
```

## Component Responsibilities

| Component | Responsibility | File |
|-----------|----------------|------|
| SPA Bootstrap | Mounts React root, `MotionConfig` (`reducedMotion="user"`), and `BrowserRouter` | `client/src/main.jsx` |
| Router & Auth Gate | Fetches session user on mount, manages `user` state, guards `/` vs `/login`, handles `/logout`, `/share`, `/s/:code` | `client/src/App.jsx` |
| Typed API Wrapper | Preconfigured `axios` instance (`withCredentials: true`) and endpoint helpers | `client/src/api/client.js` |
| Multipart Uploader | Slices files into 5 MiB chunks, computes MD5 (`spark-md5`), PUTs chunks directly to presigned URLs, records parts, completes upload | `client/src/utils/upload.js` |
| Login/Register View | Email/password sign-in and account registration form with link to `/share` | `client/src/pages/LoginPage.jsx` |
| Dashboard View | Drag-and-drop/browse upload UI, expiry selector, progress bar, cancel/abort/delete actions, user file list | `client/src/pages/DashboardPage.jsx` |
| Share Lookup View | 8-character share code input, metadata display, and presigned download trigger | `client/src/pages/SharePage.jsx` |
| UI Primitives | `GlassCard`, `PageShell`, `GlowButton`, `ParticleSphere` (canvas 3D lattice), `ShareCodeInput` (`input-otp`) | `client/src/components/ui/` |
| Express Server Entry | Env validation, CORS, JSON parsing, PostgreSQL session store, router mounting, 404/error handlers | `server/src/index.js` |
| DB Pool | Shared `pg.Pool` singleton initialized from `DATABASE_URL` with fatal error exit | `server/src/config/db.js` |
| Schema & Migration | DDL for `users`, `files`, `parts`, `transfer_history`, `session` and CLI runner | `server/src/db/schema.sql`, `server/src/db/migrate.js` |
| Auth API | `/api/auth/register`, `/api/auth/login` (rate-limited), `/api/auth/me`, `/api/auth/logout` | `server/src/api/auth.js` |
| Files API | Authenticated multipart upload lifecycle (`/init`, `/:id/part-url`, `/:id/parts`, `/:id/complete`, `/:id/abort`), list, and delete | `server/src/api/files.js` |
| Share API | Public rate-limited metadata lookup (`GET /api/share/:code`) and download URL signing (`POST /api/share/:code/download`) | `server/src/api/share.js` |
| Auth Middleware | `requireAuth` checks `req.session.userId`, returning HTTP `401` if absent | `server/src/middleware/auth.js` |
| Rate Limit Middleware | `loginLimiter` and `codeLookupLimiter` (10 req/min/IP via `express-rate-limit`) | `server/src/middleware/rateLimit.js` |
| Object Storage Service | Lazy-initialized S3Client wrapper for Backblaze B2 multipart upload, presigning, and deletion | `server/src/services/r2.js` |
| Share Code Generator | Cryptographic 8-char code generator using `crypto.randomBytes` and unambiguous 32-char alphabet | `server/src/utils/shareCode.js` |

## Pattern Overview

**Overall:** Split client-server web application (React/Vite SPA + Express REST API) with direct-to-object-storage presigned multipart transfers.

**Key Characteristics:**
- **Zero-proxy binary transfers:** Express never receives or streams file bytes. It brokers metadata and S3-compatible presigned URLs so the browser uploads (`PUT`) and downloads (`GET`) directly against Backblaze B2.
- **Session-cookie authentication:** Stateful HTTP-only cookies (`connect.sid`, 7-day TTL) stored in PostgreSQL via `connect-pg-simple`. No JWTs or bearer tokens.
- **Flat route-handler backend:** Route modules in `server/src/api/` query PostgreSQL directly via the shared `pool` singleton rather than passing through separate controller/repository layers.
- **Idempotent multipart initialization:** `POST /api/files/init` accepts an `idempotencyKey` scoped uniquely per owner (`UNIQUE (owner_id, idempotency_key)`) and returns already-uploaded parts for resumability.
- **Separate npm packages:** `client/` and `server/` are independent ES module packages (`"type": "module"`) with no root `package.json` or workspace tool.

## Layers

**Presentation Layer (Client Pages & UI):**
- Purpose: Renders dark-mode glassmorphic UI, handles user interactions, animations (`motion/react`), and client-side routing (`react-router-dom`).
- Location: `client/src/pages/`, `client/src/components/ui/`, `client/src/styles/app.css`
- Contains: Route page components, reusable visual/motion primitives, Tailwind theme tokens.
- Depends on: `client/src/api/client.js`, `client/src/utils/upload.js`, `client/src/lib/utils.js`.
- Used by: `client/src/App.jsx`.

**Client Transport & Upload Layer:**
- Purpose: Encapsulates REST calls with credentials and orchestrates browser-side chunking, MD5 hashing, direct B2 `PUT` requests, and progress callbacks.
- Location: `client/src/api/client.js`, `client/src/utils/upload.js`
- Contains: `axios` instance + async API functions; `uploadFile`, `computeChunkMD5`, `formatBytes`, `PART_SIZE`.
- Depends on: `axios`, `spark-md5`, browser `fetch` and `crypto.randomUUID()`.
- Used by: `client/src/pages/*`.

**HTTP & Middleware Layer (Server):**
- Purpose: Configures Express, CORS (`CLIENT_ORIGIN`, `credentials: true`), `trust proxy`, PostgreSQL-backed sessions, route rate limiting, authentication guards, and centralized 404/500 responses.
- Location: `server/src/index.js`, `server/src/middleware/auth.js`, `server/src/middleware/rateLimit.js`
- Contains: Express app setup, `requireAuth`, `loginLimiter`, `codeLookupLimiter`.
- Depends on: `express`, `express-session`, `connect-pg-simple`, `cors`, `express-rate-limit`.
- Used by: `server/src/api/*.js`.

**API Route Layer (Server):**
- Purpose: Validates HTTP request bodies/params, runs parameterized SQL against PostgreSQL, delegates storage operations to `services/r2.js`, and records `transfer_history`.
- Location: `server/src/api/auth.js`, `server/src/api/files.js`, `server/src/api/share.js`
- Contains: Express routers mounted under `/api/auth`, `/api/files`, and `/api/share`.
- Depends on: `server/src/config/db.js`, `server/src/middleware/*`, `server/src/services/r2.js`, `server/src/utils/shareCode.js`.
- Used by: `server/src/index.js`.

**Service & Utility Layer (Server):**
- Purpose: Isolates S3-compatible object storage commands/presigning and cryptographic share-code generation.
- Location: `server/src/services/r2.js`, `server/src/utils/shareCode.js`
- Contains: Lazy `S3Client` factory and 6 exported storage functions; `generateShareCode`.
- Depends on: `@aws-sdk/client-s3`, `@aws-sdk/s3-request-presigner`, Node `crypto`.
- Used by: `server/src/api/files.js`, `server/src/api/share.js`.

**Data & Config Layer (Server):**
- Purpose: Manages the PostgreSQL connection pool and declarative database schema.
- Location: `server/src/config/db.js`, `server/src/db/schema.sql`, `server/src/db/migrate.js`
- Contains: `pool` singleton, table DDL, standalone migration script.
- Depends on: `pg`, `dotenv`.
- Used by: `server/src/index.js`, `server/src/api/*.js`.

## Data Flow

### Primary Request Path: Multipart File Upload

1. User drops or selects a file in `client/src/pages/DashboardPage.jsx` (`startUpload`). Client validates size `<= 500 MB` and calls `uploadFile()` in `client/src/utils/upload.js`.
2. `uploadFile()` generates an `idempotencyKey` via `crypto.randomUUID()` and calls `initUpload()` (`POST /api/files/init` in `server/src/api/files.js`).
3. `POST /api/files/init` validates metadata, checks for an existing `(owner_id, idempotency_key)` row, or generates a UUID `storage_key`, calls `createMultipartUpload()` in `server/src/services/r2.js`, and inserts a `files` row with `status = 'uploading'`.
4. `client/src/utils/upload.js` slices the file into `PART_SIZE` (`5 MiB`) chunks sequentially. For each missing part:
   - Computes hex MD5 via `computeChunkMD5()` (`spark-md5`).
   - Calls `POST /api/files/:id/part-url` (`server/src/api/files.js`) to obtain a 15-minute presigned `UploadPartCommand` URL.
   - Executes a direct browser `fetch(url, { method: 'PUT', body: chunkBlob, signal })` to Backblaze B2 (no extra headers).
   - Extracts the `ETag` response header (requires bucket CORS `ExposeHeaders: ["ETag"]`).
   - Calls `POST /api/files/:id/parts` to upsert `{ part_number, size, md5, etag }` into the `parts` table.
5. After all chunks finish, `uploadFile()` calls `POST /api/files/:id/complete` (`server/src/api/files.js`).
6. The server sorts stored parts by `PartNumber`, invokes `completeMultipartUpload()` in `server/src/services/r2.js`, retries up to 5 times to assign a unique 8-character `share_code` (handling Postgres error `23505`), sets `status = 'ready'`, logs a `'upload'` / `'success'` row in `transfer_history`, and returns the finalized file record.
7. `DashboardPage.jsx` displays the copyable `/s/{share_code}` link and refreshes the file list via `GET /api/files`.

### Secondary Flow: Share Code Lookup & Download

1. Recipient navigates to `/share` or `/s/:code`, rendering `client/src/pages/SharePage.jsx`.
2. Entering/pasting an 8-character code triggers `lookupShareCode()` (`GET /api/share/:code` in `server/src/api/share.js`), rate-limited by `codeLookupLimiter` (10 req/min/IP).
3. The server uppercases the code, verifies `status === 'ready'` (`404` otherwise) and `expires_at > NOW()` (`410` if expired), and returns `{ name, size, mime_type, expires_at }`.
4. Clicking **Download file** invokes `getDownloadLink()` (`POST /api/share/:code/download`).
5. The server generates a 5-minute presigned `GetObjectCommand` URL with sanitized `ResponseContentDisposition: attachment; filename="..."` via `getDownloadUrl()` in `server/src/services/r2.js`, records a `'download'` / `'success'` entry in `transfer_history`, and returns `{ url, name, size, expiresAt }`.
6. `SharePage.jsx` creates a temporary `<a>` element with `href = data.url` and clicks it to trigger a direct browser download from Backblaze B2.

### Secondary Flow: Session Authentication

1. On boot, `client/src/App.jsx` calls `GET /api/auth/me` with `withCredentials: true`.
2. `LoginPage.jsx` submits credentials to `POST /api/auth/login` (bcrypt compare, rate-limited by `loginLimiter`) or `POST /api/auth/register` (bcrypt cost `12`, min password length `8`).
3. Both endpoints assign `req.session.userId`, persisting the session JSONB in the PostgreSQL `session` table via `connect-pg-simple` and issuing an `HttpOnly` `connect.sid` cookie.
4. `POST /api/auth/logout` destroys the PostgreSQL session row and clears `connect.sid` using matching cookie attributes.

**State Management:**
- Client state is strictly local React state (`useState`, `useRef`). Authenticated `user` state lives in `client/src/App.jsx` and is passed down via props to `LoginPage` and `DashboardPage`. `client/src/context/` is an empty directory reserved for future context providers.
- Server state is stored in PostgreSQL (`users`, `files`, `parts`, `transfer_history`, `session`); rate-limit counters use `express-rate-limit`'s default in-memory store.

## Key Abstractions

**Database Schema Entities (`server/src/db/schema.sql`):**
- `users`: Account credentials (`id`, `email` unique lowercase, `password_hash`, `created_at`).
- `files`: Upload lifecycle & sharing record (`id`, `owner_id`, `name`, `size`, `mime_type`, `storage_key` UUID unique, `upload_id`, `part_size`, `status` [`uploading` | `ready` | `failed` | `revoked`], `share_code` unique, `expires_at`, `idempotency_key`, unique `(owner_id, idempotency_key)`).
- `parts`: Per-chunk manifest (`file_id`, `part_number` composite PK, `size`, `md5`, `etag`) required to assemble multipart uploads and resume interrupted ones.
- `transfer_history`: Append-only audit log (`file_id` `ON DELETE SET NULL`, `user_id` `ON DELETE SET NULL`, `type` [`upload` | `download`], `result` [`success` | `aborted`], `created_at`).
- `session`: `connect-pg-simple` store (`sid`, `sess` JSONB, `expire`).

**Object Storage Facade (`server/src/services/r2.js`):**
- Purpose: Abstracts S3-compatible multipart operations (`createMultipartUpload`, `getUploadPartUrl`, `completeMultipartUpload`, `abortMultipartUpload`, `getDownloadUrl`, `deleteObject`) behind a lazily instantiated `S3Client` using `forcePathStyle: true`.
- Pattern: Module-level singleton client initialized on first call after validating all five `B2_*` environment variables. Note: despite the filename `r2.js`, the target provider is Backblaze B2 (`B2_ENDPOINT`, `B2_REGION`, `B2_BUCKET_NAME`, `B2_ACCESS_KEY_ID`, `B2_SECRET_ACCESS_KEY`).

**API Client Module (`client/src/api/client.js`):**
- Purpose: Centralizes `axios` base URL resolution (`import.meta.env.VITE_API_BASE_URL || '/api'`), credential sending, and endpoint helpers.
- Pattern: Named async helper functions that unwrap `res.data` or `res.data.user` / `res.data.files`.

## Entry Points

**Server HTTP Entry:**
- Location: `server/src/index.js`
- Triggers: `npm run dev` (`nodemon src/index.js`) or `npm start` (`node src/index.js`).
- Responsibilities: Loads dotenv, enforces presence of `DATABASE_URL` and `SESSION_SECRET` (exits with code `1` if missing), mounts CORS/JSON/session middleware, exposes `GET /api/health`, mounts `/api/auth`, `/api/files`, and `/api/share`, binds error handlers, and calls `app.listen(port)`.

**Database Migration CLI:**
- Location: `server/src/db/migrate.js`
- Triggers: `npm run migrate` (`node src/db/migrate.js`).
- Responsibilities: Reads `server/src/db/schema.sql`, executes it idempotently (`CREATE TABLE IF NOT EXISTS`), and closes the pool.

**Client SPA Entry:**
- Location: `client/index.html` → `client/src/main.jsx` → `client/src/App.jsx`
- Triggers: Vite dev server (`npm run dev`, port `5173`, proxies `/api` to `http://localhost:3000`) or static bundle served from `client/dist/`.
- Responsibilities: Loads Google Fonts (`Inter`, `JetBrains Mono`), applies dark root class (`<html lang="en" class="dark">`), initializes motion/router providers, and renders routes.

## Architectural Constraints

- **Threading:** Node.js single-threaded event loop on the server; browser main thread handles chunk MD5 computation (`SparkMD5.ArrayBuffer.hash`) and canvas animation (`requestAnimationFrame` in `client/src/components/ui/ParticleSphere.jsx`). No web workers or worker threads.
- **Global state:**
  - `server/src/config/db.js`: module-level `pool` singleton (`pg.Pool`). Calls `process.exit(-1)` on idle client error.
  - `server/src/services/r2.js`: module-level lazy `s3Client` singleton.
  - `server/src/middleware/rateLimit.js`: in-memory rate-limit windows per process (resets on restart, not shared across instances).
- **Circular imports:** None detected. Dependency graph is strictly acyclic on both client and server.
- **Proxy & Cookie alignment:** `app.set('trust proxy', 1)` is enabled in `server/src/index.js`; production cookies default to `Secure: true` and `SameSite: 'none'` (overridable via `COOKIE_SAMESITE`). `POST /api/auth/logout` in `server/src/api/auth.js` duplicates the same cookie flag logic so browsers clear `connect.sid`.
- **Upload & part bounds:** Enforced server-side in `server/src/api/files.js`: file size `1 byte` to `500 MB`, part size `5 MiB` to `100 MiB`, part numbers `1`–`10000`, expiry `1`–`168` hours (7 days).
- **Sequential chunk uploads:** `client/src/utils/upload.js` uploads chunks one at a time in a `for...of` loop (no parallel concurrency pool).
- **CORS requirement on storage bucket:** Direct browser `PUT` requires Backblaze B2 CORS to allow `PUT` from `CLIENT_ORIGIN` and expose the `ETag` response header; otherwise `uploadFile()` throws an explicit error.

## Anti-Patterns

### Duplicated Auth Calls Bypassing API Client

**What happens:** `client/src/App.jsx` imports `axios` directly and defines its own `const API = import.meta.env.VITE_API_BASE_URL || '/api'` to call `${API}/auth/me` and `${API}/auth/logout`.
**Why it's wrong:** Duplicates base URL resolution and `withCredentials` config, diverging from the shared client wrapper.
**Do this instead:** Reuse `getMe()` and `logout()` from `client/src/api/client.js`.

### Nested `PageShell` Motion Wrappers

**What happens:** `client/src/App.jsx` wraps `<AnimatePresence><Routes>...</Routes></AnimatePresence>` in `<PageShell>`, and `LoginPage.jsx`, `DashboardPage.jsx`, and `SharePage.jsx` also wrap their JSX root in `<PageShell>`.
**Why it's wrong:** Doubles the spring mount/exit wrappers and causes redundant `min-h-screen flex flex-col` containers.
**Do this instead:** Apply `PageShell` once per route (either around each page's root or as a keyed motion wrapper inside `<AnimatePresence>`), not both.

### Unhandled `size` Prop & Direct DOM Query in Dashboard

**What happens:** `client/src/pages/DashboardPage.jsx` passes `size="sm"` to `GlowButton` (`client/src/components/ui/MotionPrimitives.jsx`), which does not define a `size` prop and spreads it onto the DOM `<button>`. It also triggers the hidden file input via `document.querySelector('input[type=file]').click()`.
**Why it's wrong:** Emits a non-standard DOM attribute instead of compact sizing styles, and global `querySelector` breaks if another file input is added to the DOM.
**Do this instead:** Add explicit `size` variants inside `GlowButton` (`client/src/components/ui/MotionPrimitives.jsx`) and use a `useRef` attached to the `<input type="file" />` in `DashboardPage.jsx`.

### Mismatched Storage Service Naming & Stale Comments

**What happens:** `server/src/services/r2.js` is named for Cloudflare R2 while exclusively reading `B2_*` Backblaze B2 env vars, and `server/src/index.js:7` states rate limiters are defined in `auth.js` when they live in `server/src/middleware/rateLimit.js`.
**Why it's wrong:** Misleads contributors debugging storage integration or rate limiting.
**Do this instead:** Keep storage provider naming consistent when refactoring (e.g., rename to `storage.js` or `b2.js`) and keep inline comments aligned with module boundaries.

### Unused Imports & Dead Redundant Config

**What happens:** `client/src/utils/upload.js` imports `abortUpload` without using it; `client/src/pages/DashboardPage.jsx` imports `PART_SIZE` without using it; `server/src/config/db.js` and `server/src/db/migrate.js` call `dotenv.config()` even though `server/src/index.js` already imports `'dotenv/config'`.
**Why it's wrong:** Minor dead code and redundant dotenv initialization.
**Do this instead:** Remove unused imports and let entry points (`server/src/index.js`, `server/src/db/migrate.js`) load dotenv once.

## Error Handling

**Strategy:** Explicit HTTP status codes with `{ error: string }` JSON payloads on the backend; inline banner messages and per-request `try/catch` blocks on the frontend.

**Patterns:**
- **Server startup validation:** `server/src/index.js` exits immediately with code `1` if `DATABASE_URL` or `SESSION_SECRET` is unset. `server/src/services/r2.js` fails lazily on first storage call if any `B2_*` variable is missing.
- **Route-level error handling:** Each async handler in `server/src/api/*.js` wraps DB and S3 operations in `try/catch`, logs via `console.error`, and returns `400`/`401`/`404`/`409`/`410`/`500` with `{ error: '...' }`.
- **Global fallbacks:** `server/src/index.js` terminates unmatched routes with `404 { error: 'Not found' }` and unhandled middleware errors with `500 { error: 'Internal server error' }`.
- **Best-effort cleanup:** In `server/src/api/files.js`, `abortMultipartUpload` and `deleteObject` failures during `/abort` and `DELETE /:id` are caught and ignored/warned so DB status/row cleanup still proceeds.
- **Client abort handling:** `DashboardPage.jsx` uses `AbortController` passed into `uploadFile()`. Caught `AbortError` sets `'Upload cancelled'`; `cancelUpload()` separately invokes `abortUpload(fileId)` via `activeFileIdRef` to clean up server/B2 state.

## Cross-Cutting Concerns

**Logging:** `console.log`, `console.warn`, and `console.error` only. No structured logger or request-logging middleware (e.g., morgan/pino) is configured.

**Validation:** Manual imperative checks inside each Express route (`server/src/api/auth.js`, `server/src/api/files.js`, `server/src/api/share.js`) and client-side guards (e.g., 500 MB check in `DashboardPage.jsx`, 8-character check in `SharePage.jsx`, HTML5 `required`/`minLength` in `LoginPage.jsx`). Filenames are sanitized against path separators (`/` and `\`) on `/init` and against `\`, `"`, `\r`, `\n` for `Content-Disposition` in `server/src/services/r2.js`.

**Authentication:**
- Cookie session checked via `requireAuth` (`server/src/middleware/auth.js`), applied router-wide via `router.use(requireAuth)` in `server/src/api/files.js`.
- Ownership enforced by scoping every query in `server/src/api/files.js` with `AND owner_id = $2`.
- Password hashing uses `bcryptjs` with cost factor `12` (`server/src/api/auth.js`).
- Public endpoints: `GET /api/health`, `POST /api/auth/register`, `POST /api/auth/login`, `POST /api/auth/logout`, `GET /api/auth/me` (returns `401` if unauthenticated), and `/api/share/*` (rate-limited).

**Rate Limiting:** `loginLimiter` (`POST /api/auth/login`) and `codeLookupLimiter` (all `/api/share/*` routes) limit clients to 10 requests per 60-second window per IP (`server/src/middleware/rateLimit.js`).

**Accessibility / Motion:** `client/src/main.jsx` wraps the app in `<MotionConfig reducedMotion="user">`. `client/src/components/ui/ParticleSphere.jsx` checks `prefers-reduced-motion` and stops `requestAnimationFrame` rotation; `client/src/styles/app.css` disables CSS spin/pulse animations under `prefers-reduced-motion: reduce`.

---

*Architecture analysis: 2026-12-28*
