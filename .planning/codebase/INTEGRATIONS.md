---
last_mapped_commit: 1f8c3592e5003b6b6b62f27215c57873a3fb9283
last_mapped_at: 2026-12-28
---
# External Integrations

**Analysis Date:** 2026-12-28

## APIs & External Services

**Object Storage (S3-Compatible):**
- Backblaze B2 (S3-compatible API) - Stores uploaded file binaries directly from clients via presigned multipart upload URLs and serves downloads via presigned GET URLs (`server/src/services/r2.js`). Note: the service module is named `r2.js` despite targeting Backblaze B2 via `B2_*` environment variables.
  - SDK/Client: `@aws-sdk/client-s3` (`S3Client` configured with `forcePathStyle: true`) and `@aws-sdk/s3-request-presigner` (`getSignedUrl`).
  - Operations used:
    - `CreateMultipartUploadCommand` (`POST /api/files/init` in `server/src/api/files.js`)
    - `UploadPartCommand` presigned for 900s (`POST /api/files/:id/part-url` in `server/src/api/files.js`)
    - `CompleteMultipartUploadCommand` (`POST /api/files/:id/complete` in `server/src/api/files.js`)
    - `AbortMultipartUploadCommand` (`POST /api/files/:id/abort` and `DELETE /api/files/:id` in `server/src/api/files.js`)
    - `GetObjectCommand` presigned for 300s with sanitized `ResponseContentDisposition: attachment; filename="..."` (`POST /api/share/:code/download` in `server/src/api/share.js`)
    - `DeleteObjectCommand` (`DELETE /api/files/:id` in `server/src/api/files.js`)
  - Auth: `B2_ACCESS_KEY_ID`, `B2_SECRET_ACCESS_KEY`, `B2_ENDPOINT`, `B2_BUCKET_NAME`, `B2_REGION`.
  - Direct browser-to-storage flow: `client/src/utils/upload.js` issues `fetch(url, { method: 'PUT', body: chunkBlob, signal })` directly to the presigned B2 URL and reads the `ETag` response header. The bucket CORS policy must permit `PUT` from the client origin and include `ExposeHeaders: ["ETag"]`.

**Web Fonts CDN:**
- Google Fonts (`https://fonts.googleapis.com`, `https://fonts.gstatic.com`) - Loads `Inter` (weights 300–700) and `JetBrains Mono` (weights 400–500) in `client/index.html`.
  - SDK/Client: HTML `<link rel="stylesheet">` tags.
  - Auth: None (public CDN).

## Data Storage

**Databases:**
- PostgreSQL - Stores users, file metadata, multipart upload part records, transfer history, and Express sessions (`server/src/db/schema.sql`). `server/.env.example` indicates compatibility with Supabase, Neon, or local PostgreSQL.
  - Connection: `DATABASE_URL` env var (`server/src/config/db.js`).
  - Client: `pg.Pool` (`pg` `^8.11.3`). No ORM or query builder; schema migrations are executed manually via `npm run migrate` (`server/src/db/migrate.js`).
  - Tables: `users`, `files`, `parts`, `transfer_history`, `session`.
  - Note: `server/src/config/db.js` exits the process (`process.exit(-1)`) on unexpected pool errors.

**File Storage:**
- Backblaze B2 object storage only (see **APIs & External Services** above). No files are buffered or stored on the backend local filesystem.

**Caching:**
- None. No Redis, Memcached, or HTTP caching layer is configured.

## Authentication & Identity

**Auth Provider:**
- Custom email/password authentication with PostgreSQL-backed sessions (`server/src/api/auth.js`, `server/src/index.js`, `server/src/middleware/auth.js`).
  - Password hashing: `bcryptjs` with cost factor `12` (`server/src/api/auth.js`).
  - Session persistence: `express-session` using `connect-pg-simple` targeting the `session` table in PostgreSQL (`server/src/index.js`).
  - Cookie policy: `connect.sid` cookie with `httpOnly: true`, `maxAge: 7 days`, `secure: NODE_ENV === 'production'`, and `sameSite: COOKIE_SAMESITE || (isProduction ? 'none' : 'lax')`.
  - Protection middleware: `requireAuth` (`server/src/middleware/auth.js`) guards all `/api/files` routes (`server/src/api/files.js`). `/api/share` endpoints are intentionally unauthenticated and protected by IP rate limiting (`codeLookupLimiter` in `server/src/middleware/rateLimit.js`).
  - Brute-force protection: `loginLimiter` (10 req/min/IP) on `POST /api/auth/login` and `codeLookupLimiter` (10 req/min/IP) on all `/api/share/*` routes (`server/src/middleware/rateLimit.js`). Rate-limit counters use the default in-memory store.

## Monitoring & Observability

**Error Tracking:**
- None.

**Logs:**
- Standard stdout/stderr via `console.log`, `console.warn`, and `console.error` (`server/src/index.js`, `server/src/config/db.js`, `server/src/api/*.js`).
- Health check endpoint: `GET /api/health` returns `{ "status": "ok" }` (`server/src/index.js`).

## CI/CD & Deployment

**Hosting:**
- Not configured in repository. No `Dockerfile`, `docker-compose.yml`, platform manifest, or deployment scripts exist.

**CI Pipeline:**
- None detected (no `.github/workflows` or equivalent CI config files).

## Environment Configuration

**Required env vars (Backend — `server/.env.example`):**
- `DATABASE_URL` - PostgreSQL connection string (fatal exit on startup if missing in `server/src/index.js`).
- `SESSION_SECRET` - Secret used to sign session cookies (fatal exit on startup if missing in `server/src/index.js`).
- `B2_ACCESS_KEY_ID` - Backblaze B2 application key ID (validated lazily in `getClient()` in `server/src/services/r2.js`).
- `B2_SECRET_ACCESS_KEY` - Backblaze B2 application key (validated lazily in `server/src/services/r2.js`).
- `B2_BUCKET_NAME` - Target Backblaze B2 bucket name (validated lazily in `server/src/services/r2.js`).
- `B2_ENDPOINT` - S3-compatible endpoint URL, e.g., `https://s3.<region>.backblazeb2.com` (validated lazily in `server/src/services/r2.js`).
- `B2_REGION` - Backblaze B2 bucket region (validated lazily in `server/src/services/r2.js`).

**Optional env vars (Backend — `server/.env.example`):**
- `CLIENT_ORIGIN` - Allowed CORS origin (defaults to `http://localhost:5173` in `server/src/index.js`).
- `NODE_ENV` - Runtime mode (`development` / `production`); enables `secure` cookies and defaults `COOKIE_SAMESITE` to `'none'` when `'production'`.
- `COOKIE_SAMESITE` - Overrides cookie `SameSite` attribute (`lax` or `none`).
- `PORT` - HTTP listen port (defaults to `3000` in `server/src/index.js`).

**Optional env vars (Frontend — `client/.env.example`):**
- `VITE_API_BASE_URL` - Base URL for backend API requests (defaults to `'/api'` to use Vite dev proxy in `client/vite.config.js`).

**Secrets location:**
- Local backend secrets live in `server/.env` (file present, gitignored via `.gitignore`; contents not inspected).
- Frontend env variables use the `VITE_` prefix and are embedded in client bundles by Vite; never store secrets there.

## Webhooks & Callbacks

**Incoming:**
- None.

**Outgoing:**
- None.

---

*Integration audit: 2026-12-28*
