---
last_mapped_commit: 1f8c3592e5003b6b6b62f27215c57873a3fb9283
last_mapped_at: 2026-12-28
---
# Codebase Concerns

**Analysis Date:** 2026-12-28

## Tech Debt

**Unused/Bypassed Client Helpers and Duplicate Wrappers:**
- Issue: `client/src/App.jsx` duplicates API base URL resolution and calls raw `axios` (`lines 10, 41, 58`) instead of reusing `getMe` and `logout` from `client/src/api/client.js`. Every page component (`client/src/pages/DashboardPage.jsx:184,193`, `client/src/pages/LoginPage.jsx:42`, `client/src/pages/SharePage.jsx:104`) wraps itself in `<PageShell>` inside the outer `<PageShell>` already rendered by `client/src/App.jsx:71`, nesting page-transition motion wrappers twice.
- Files: `client/src/App.jsx`, `client/src/api/client.js`, `client/src/pages/DashboardPage.jsx`, `client/src/pages/LoginPage.jsx`, `client/src/pages/SharePage.jsx`
- Impact: Auth requests drift from centralized Axios configuration; route transitions animate nested containers redundantly.
- Fix approach: Import `getMe` and `logout` from `client/src/api/client.js` inside `client/src/App.jsx`, and keep `<PageShell>` in one place only (either `App.jsx` or individual pages).

**Dead Code, Unused Imports, and Empty Artifacts:**
- Issue: `PART_SIZE` is imported but unused in `client/src/pages/DashboardPage.jsx:21`; `abortUpload` is imported but unused in `client/src/utils/upload.js:2`; `transfer_history` (`server/src/db/schema.sql:35-42`) is write-only with no read endpoint or UI; `status = 'revoked'` is referenced in `server/src/api/files.js:321` with no endpoint setting it; `README.md` and `demo-sample.txt` at the repo root are 0-byte empty files.
- Files: `client/src/pages/DashboardPage.jsx`, `client/src/utils/upload.js`, `server/src/db/schema.sql`, `server/src/api/files.js`, `README.md`, `demo-sample.txt`
- Impact: Misleads contributors about implemented features (revocation, transfer audit UI, documentation) and clutters the root directory.
- Fix approach: Remove unused imports and `demo-sample.txt`, populate `README.md` with setup/env/migration instructions, and either wire up revoke/history endpoints or remove dead references.

**Misnamed Storage Service and Stale Comment:**
- Issue: `server/src/services/r2.js` is named for Cloudflare R2, yet configures Backblaze B2 via `B2_*` environment variables (`server/src/services/r2.js:15-19`, `server/.env.example:10-15`). `server/src/index.js:7` contains a stale comment claiming rate limiters are defined in `auth.js`, while they actually live in `server/src/middleware/rateLimit.js`.
- Files: `server/src/services/r2.js`, `server/.env.example`, `server/src/index.js`, `server/src/middleware/rateLimit.js`
- Impact: Confuses onboarding and debugging around storage provider configuration and middleware location.
- Fix approach: Rename `server/src/services/r2.js` to `storage.js` (or `b2.js`), update imports in `server/src/api/files.js` and `server/src/api/share.js`, and remove the stale comment in `server/src/index.js:7`.

**Duplicated Cookie Configuration:**
- Issue: Session cookie flags (`secure`, `sameSite`, `httpOnly`) are computed separately in `server/src/index.js:26-27,48-54` and `server/src/api/auth.js:88-92`.
- Files: `server/src/index.js`, `server/src/api/auth.js`
- Impact: Divergent flags prevent `res.clearCookie('connect.sid', ...)` from clearing the cookie on logout if either file is edited independently.
- Fix approach: Export a shared `getCookieOptions()` helper from a config module and reuse it in both `session(...)` and `res.clearCookie(...)`.

**No Schema Migration Versioning:**
- Issue: `server/src/db/migrate.js` only executes `CREATE TABLE IF NOT EXISTS` statements from `server/src/db/schema.sql`. There is no migration history table, version tracking, or rollback path, and columns like `files.status`, `transfer_history.type`, and `transfer_history.result` lack `CHECK` constraints or enums.
- Files: `server/src/db/migrate.js`, `server/src/db/schema.sql`
- Impact: Existing deployments cannot safely apply schema changes (new indexes, columns, or constraints) via `npm run migrate`.
- Fix approach: Adopt a versioned migration tool (e.g. `node-pg-migrate` or numbered SQL files tracked in a `schema_migrations` table) and add `CHECK` constraints for status/type/result values.

**Unstructured Console Logging and Missing Graceful Shutdown:**
- Issue: All server logging uses raw `console.log`/`console.warn`/`console.error` calls without timestamps, levels, or request correlation. `server/src/config/db.js:10-13` calls `process.exit(-1)` (wraps to exit code `255` on POSIX) on idle pool errors, and `server/src/index.js` registers no `SIGTERM`/`SIGINT` handlers to drain HTTP connections or close the Postgres pool.
- Files: `server/src/index.js`, `server/src/config/db.js`, `server/src/api/auth.js`, `server/src/api/files.js`, `server/src/api/share.js`, `server/src/db/migrate.js`
- Impact: Hard to diagnose failures in production and risks dropping in-flight requests or DB connections during deploys/restarts.
- Fix approach: Introduce structured logging (e.g. `pino`) with HTTP request logging, use exit code `1` on fatal errors, and handle `SIGTERM`/`SIGINT` with `server.close()` followed by `pool.end()`.

**Missing Linting, Formatting, and CI Pipelines:**
- Issue: Neither `client/package.json` nor `server/package.json` defines lint, format, or typecheck scripts; no ESLint, Prettier, Biome, TypeScript, or CI workflow files exist in the repository. Neither manifest specifies an `engines` field and no `.nvmrc` is present.
- Files: `client/package.json`, `server/package.json`
- Impact: Bugs like unused imports, missing error handling, and inconsistent styles slip directly into commits.
- Fix approach: Add ESLint + Prettier config, declare Node `engines`, and add a CI workflow running lint, client build, and tests on pull requests.

**Client-Computed MD5 Is Stored but Never Verified:**
- Issue: `client/src/utils/upload.js:14-18,71,94` hashes every 5 MiB chunk in JavaScript with `spark-md5` and posts `md5` to `POST /api/files/:id/parts`, which writes it to `parts.md5` (`server/src/api/files.js:142-149`, `server/src/db/schema.sql:30`). Neither the backend nor the presigned `UploadPartCommand` (`server/src/services/r2.js:46-54`) ever reads or verifies that checksum.
- Files: `client/src/utils/upload.js`, `server/src/api/files.js`, `server/src/services/r2.js`, `server/src/db/schema.sql`
- Impact: Wastes CPU and memory hashing chunks on the client without providing end-to-end integrity guarantees.
- Fix approach: Either pass `ChecksumMD5`/`ContentMD5` when signing `UploadPartCommand` so object storage rejects corrupted parts, or remove the dead client hashing and column.

**Dead Resumable-Upload Logic:**
- Issue: `server/src/api/files.js:45-58` and `client/src/utils/upload.js:33-57` implement idempotency-key lookup and resuming from `uploadedParts`, yet `client/src/utils/upload.js:21` generates a brand-new `crypto.randomUUID()` on every call to `uploadFile`.
- Files: `client/src/utils/upload.js`, `server/src/api/files.js`
- Impact: Retrying a failed upload always restarts from byte 0 and orphans the previous multipart upload in storage.
- Fix approach: Derive or persist an idempotency key per `(file.name, file.size, file.lastModified, userId)` in the client (and clear it on completion/abort) so retries genuinely resume.

## Known Bugs

**Double API Call on Manual Share Code Entry:**
- Symptoms: Entering an 8-character code on `/share` sends two identical `GET /api/share/:code` requests, burning 2 of the 10/min rate-limit requests per lookup.
- Files: `client/src/pages/SharePage.jsx:22-56`
- Trigger: Navigate to `/share` and type or paste an 8-character valid code. `onComplete` invokes `lookup(clean)` → `navigate('/s/' + clean, { replace: true })` changes `codeFromUrl` → the `useEffect` at lines `48-56` calls `lookup(upper)` a second time.
- Workaround: Navigate directly to `/s/:code` instead of `/share`.

**`429` Rate-Limit Responses Misreported as Invalid Code or Blank Error:**
- Symptoms: Rate-limited share lookups display `"Invalid share code. Please check and try again."` in `SharePage.jsx`, and rate-limited logins receive plain text instead of JSON `{ error }`, causing `err.response?.data?.error` in `LoginPage.jsx:29` to fall back to `"Request failed"`.
- Files: `server/src/middleware/rateLimit.js:4-15`, `client/src/pages/SharePage.jsx:36-42`, `client/src/pages/LoginPage.jsx:29`
- Trigger: Exceed 10 requests/minute to `/api/auth/login` or `/api/share/*`.
- Workaround: None. Change `express-rate-limit` `message` values to `{ error: '...' }` and handle `statusCode === 429` explicitly in `SharePage.jsx`.

**Abort Endpoint Corrupts Already-Ready Files:**
- Symptoms: Calling `POST /api/files/:id/abort` on a file with `status = 'ready'` skips `abortMultipartUpload` (`server/src/api/files.js:256`) and then unconditionally sets `status = 'failed'` (`line 264`).
- Files: `server/src/api/files.js:243-279`
- Trigger: Replay or invoke `POST /api/files/:id/abort` for an already completed file ID owned by the session user.
- Workaround: None. Guard the entire route with `if (file.status !== 'uploading') return res.status(409).json(...)`.

**Non-Atomic Multipart Completion Leaks Storage on DB Failure:**
- Symptoms: `POST /api/files/:id/complete` calls `completeMultipartUpload` (`server/src/api/files.js:191-195`) before updating Postgres (`lines 202-219`). If the DB update or share-code retry loop fails, the object is finalized in B2 while the row stays `status = 'uploading'`.
- Files: `server/src/api/files.js:164-237`
- Trigger: Simulate a DB error or 5 consecutive share-code unique violations after `completeMultipartUpload` succeeds.
- Workaround: None. Record the completed state reliably (or run an outbox/reconciliation job that finalizes or deletes orphaned completed objects).

**Concurrent Uploads / Early Cancel Leak Multipart Uploads:**
- Symptoms: `DashboardPage.jsx` allows drag-and-drop to call `startUpload` while `uploading` is already `true`, overwriting `uploadControllerRef.current` and `activeFileIdRef.current`. Also, clicking Cancel before `POST /api/files/init` returns leaves `activeFileIdRef.current === null`; `initUpload` does not accept `signal` (`client/src/utils/upload.js:24-31`, `client/src/api/client.js:38-48`), so the server still creates a B2 multipart upload and `'uploading'` DB row that `cancelUpload` never aborts.
- Files: `client/src/pages/DashboardPage.jsx:78-146`, `client/src/utils/upload.js:24-65`, `client/src/api/client.js:38-48`
- Trigger: Drop a second file during an active upload, or click Cancel immediately after selecting a file before `init` responds.
- Workaround: Wait for the current upload to settle before starting another, and manually delete stuck `'uploading'` rows.

**Missing Part Verification on Upload Complete:**
- Symptoms: `POST /api/files/:id/complete` only checks `partsRes.rows.length === 0` (`server/src/api/files.js:186-188`). It does not verify contiguous part numbers or that total uploaded bytes equal `files.size`.
- Files: `server/src/api/files.js:181-195`
- Trigger: Upload part 1 only for a multi-part file and call `POST /api/files/:id/complete`.
- Workaround: None. Validate `SUM(size) === file.size` and contiguous part numbering before completing the upload.

**Permissive `parseInt` and Unvalidated `:id` Route Params:**
- Symptoms: Passing non-numeric `:id` (e.g. `/api/files/abc`) raises Postgres `22P02` and returns `500` instead of `400`/`404`. `size`, `partSize`, `expiresInHours`, `partNumber`, and `parts.size` use `parseInt(val)` without radix or strict integer validation (`server/src/api/files.js:26,31,36,87,127,128`), silently coercing values like `"100abc"` to `100`.
- Files: `server/src/api/files.js:26-39,83-90,122-131,164-174,243-253,304-314`
- Trigger: Send `/api/files/not-an-id` or `{ size: "100junk", partSize: "5242880px" }`.
- Workaround: None. Add a strict positive-integer validator helper for `:id` and numeric body fields.

**TypeErrors in Auth Routes for Non-String JSON Bodies:**
- Symptoms: `POST /api/auth/register` and `POST /api/auth/login` call `email.toLowerCase()` (`server/src/api/auth.js:18,25,42`) without checking `typeof email === 'string'` or `typeof password === 'string'`, and perform no `.trim()` or email format check. Non-string values (e.g. `{ email: 123, password: "password123" }`) throw an unhandled `TypeError` returning `500`.
- Files: `server/src/api/auth.js:9-57`
- Trigger: Submit a JSON payload with non-string `email` or `password`.
- Workaround: None. Validate types, trim and normalize email, and enforce basic email format checks.

**`BIGINT` Size Passed as String to `formatBytes`:**
- Symptoms: Postgres `BIGINT` (`server/src/db/schema.sql:13`) is returned by `pg` as a string. `client/src/pages/DashboardPage.jsx:310,366` passes `completedFile.size` and `file.size` directly to `formatBytes` without `Number(...)` (unlike `SharePage.jsx:148`). Because `formatBytes` checks `bytes === 0` strictly (`client/src/utils/upload.js:7`), a string `'0'` evaluates to `NaN undefined`.
- Files: `client/src/pages/DashboardPage.jsx:310,366`, `client/src/utils/upload.js:6-12`
- Trigger: Display a file record whose `size` is returned as string `"0"`.
- Workaround: Coerce with `Number(bytes)` inside `formatBytes` and on `DashboardPage.jsx`.

**Global DOM Query, Unhandled Clipboard Errors, and Expired Badge UI Bugs:**
- Symptoms:
  - `DashboardPage.jsx:242` opens the file picker via `document.querySelector('input[type=file]').click()` inside a non-button `<span>` (breaks with multiple file inputs and is not keyboard-accessible).
  - `DashboardPage.jsx:167-169` and `322-326` call `navigator.clipboard.writeText(...)` without `try/catch` or copied-state feedback (unlike `SharePage.jsx:72-81`).
  - `DashboardPage.jsx:371-400` shows a green `ready` badge and copyable share code even when `file.expires_at` is in the past.
  - `DashboardPage.jsx:353-358` defines `exit={{ opacity: 0, y: -10 }}` on list items without an `<AnimatePresence>` wrapper, so exit animations never run.
  - `ShareCodeInput.jsx:141` uses `REGEXP_ONLY_DIGITS_AND_CHARS`, allowing `0`, `1`, `I`, and `O` even though `server/src/utils/shareCode.js:3` excludes them from generated codes.
  - `DashboardPage.jsx:256` expiry option buttons lack `type="button"`.
- Files: `client/src/pages/DashboardPage.jsx`, `client/src/components/ui/ShareCodeInput.jsx`, `server/src/utils/shareCode.js`
- Trigger: Use keyboard navigation on the dropzone, deny clipboard permissions, view an expired file on the dashboard, delete a file, or type `0`/`1`/`I`/`O` in the OTP input.
- Workaround: Use a `useRef` for the file input, wrap clipboard calls in `try/catch`, compute expired display state from `expires_at`, wrap file rows in `<AnimatePresence>`, and restrict `input-otp` `pattern` to the server's 32-character alphabet.

**Deleted-User Sessions Fail With `500` on `/api/files/*`:**
- Symptoms: `server/src/middleware/auth.js:2-6` only checks `req.session.userId`, never confirming the user still exists (unlike `GET /api/auth/me` at `server/src/api/auth.js:65-68`). A deleted user with a live session cookie triggers a foreign key violation (`500`) on `POST /api/files/init` instead of `401`.
- Files: `server/src/middleware/auth.js`, `server/src/api/files.js:64-70`
- Trigger: Delete a user row while their session cookie remains valid and call `POST /api/files/init`.
- Workaround: None. Verify user existence or handle FK `23503` cleanly by destroying the session and returning `401`.

**Unescaped Non-ASCII Filenames in `Content-Disposition`:**
- Symptoms: `server/src/services/r2.js:88-96` strips `\`, `"`, `\r`, `\n`, but does not emit RFC 5987 `filename*=UTF-8''...` encoding.
- Files: `server/src/services/r2.js:88-96`
- Trigger: Download a file whose name contains non-ASCII Unicode characters.
- Workaround: None. Add both ASCII fallback `filename="..."` and `filename*=UTF-8''...`.

## Security Considerations

**Missing CSRF Protection With Cross-Site Cookies:**
- Risk: In production, `server/src/index.js:27,48-55` sets `sameSite: 'none'` and `secure: true`. Cookie-authenticated state-changing endpoints (`POST /api/files/init`, `POST /api/files/:id/complete`, `POST /api/files/:id/abort`, `DELETE /api/files/:id`, `POST /api/auth/logout`) have no CSRF token or `Origin`/`Referer` validation middleware.
- Files: `server/src/index.js`, `server/src/api/files.js`, `server/src/api/auth.js`
- Current mitigation: CORS restricts cross-origin response reads to `CLIENT_ORIGIN` (`server/src/index.js:36-39`), which does not block all cross-site state-changing requests.
- Recommendations: Prefer same-origin deployment with `SameSite=Lax` when possible; otherwise add CSRF token protection (double-submit or synchronizer token) and reject unexpected `Origin` headers on mutating endpoints.

**No Session Regeneration on Login/Register (Session Fixation):**
- Risk: `server/src/api/auth.js:27,51` sets `req.session.userId` directly on the pre-existing session instead of calling `req.session.regenerate()`.
- Files: `server/src/api/auth.js:27,51`
- Current mitigation: `saveUninitialized: false` reduces exposure for anonymous visitors without a pre-issued cookie.
- Recommendations: Call `req.session.regenerate(...)` before assigning `req.session.userId` on both `/register` and `/login`.

**Unprotected `/register` Endpoint and Missing Password Max Length:**
- Risk: `POST /api/auth/register` (`server/src/api/auth.js:9`) has no rate limiter (unlike `/login`), exposes account enumeration via `409 Email already registered` (`line 19`), and passes arbitrary-length passwords to `bcrypt.hash(password, 12)` (`line 22`), which silently truncates beyond 72 bytes and enables CPU exhaustion under burst traffic.
- Files: `server/src/api/auth.js:9-33`, `server/src/middleware/rateLimit.js`
- Current mitigation: Minimum password length of 8 characters is enforced (`line 14`).
- Recommendations: Apply a rate limiter to `/register`, enforce a max password length (e.g. 72 bytes), and consider uniform responses or CAPTCHA/verification for signup if exposed publicly.

**Missing Security Headers:**
- Risk: `server/src/index.js` sends no `helmet` headers (no `Content-Security-Policy`, `X-Content-Type-Options`, `Strict-Transport-Security`, `Referrer-Policy`, or `X-Frame-Options`).
- Files: `server/src/index.js`
- Current mitigation: None.
- Recommendations: Add `helmet()` middleware to the Express app (configured appropriately for the API).

**Silent Storage Failures on Delete and Unchecked `COOKIE_SAMESITE`:**
- Risk: `server/src/api/files.js:317-325` swallows errors from `abortMultipartUpload` and `deleteObject` with empty `catch (err) {}` blocks before deleting DB rows, potentially leaving sensitive files permanently accessible in object storage. In `server/src/index.js:26-27,51-52`, setting `COOKIE_SAMESITE=none` when `NODE_ENV !== 'production'` pairs `sameSite: 'none'` with `secure: false` (rejected by browsers).
- Files: `server/src/api/files.js:317-325`, `server/src/index.js:26-27,51-52`
- Current mitigation: None (storage objects are private by default with presigned URLs, reducing direct exposure, though deleted files remain in the bucket).
- Recommendations: Log failed storage deletions and either return an error/mark the row `pending_delete` for retry instead of deleting the DB record immediately; validate `COOKIE_SAMESITE` against `secure` at startup.

**`.gitignore` Coverage Gap for Secret Files:**
- Risk: `.gitignore` ignores `.env` and `.env.local` only. Additional env/key files such as `.env.production`, `.env.staging`, `*.pem`, or `*.key` would not be ignored by Git. Note: `server/.env` exists locally on disk and is ignored by the `.env` rule (contents not read).
- Files: `.gitignore`
- Current mitigation: `server/.env` is currently ignored and `server/.env.example` / `client/.env.example` hold placeholders.
- Recommendations: Broaden `.gitignore` to include `.env.*` (with `!.env.example`), `*.pem`, and `*.key`.

**Unvalidated `mimeType` and Missing Code Format Check:**
- Risk: `POST /api/files/init` (`server/src/api/files.js:18,60,67`) stores `mimeType` and passes it straight to `CreateMultipartUploadCommand` without validating it is a string or safe MIME format. `server/src/api/share.js:16,59` queries Postgres with arbitrary `:code` strings without checking length/charset first.
- Files: `server/src/api/files.js:18,60,67`, `server/src/api/share.js:15-24,58-67`
- Current mitigation: Download URLs force `ResponseContentDisposition: attachment` (`server/src/services/r2.js:94`), mitigating inline XSS from uploaded HTML/SVG.
- Recommendations: Validate `mimeType` against a safe MIME regex/allowlist (defaulting to `application/octet-stream`), and reject `:code` values not matching `/^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{8}$/` before hitting the DB.

**Startup Env Check Omits Object-Storage Credentials:**
- Risk: `server/src/index.js:10-17` fails fast only for `DATABASE_URL` and `SESSION_SECRET`. Missing `B2_*` variables only fail later at runtime inside `server/src/services/r2.js:17-19` when a user attempts an upload or download.
- Files: `server/src/index.js:10-17`, `server/src/services/r2.js:15-19`
- Current mitigation: Runtime error is thrown cleanly rather than sending unauthenticated S3 requests.
- Recommendations: Validate all required `B2_*` variables during server startup (or expose their readiness in `/api/health`).

## Performance Bottlenecks

**Sequential Chunk Uploads With No Retry/Backoff:**
- Problem: Uploading a 500 MB file performs 100 serial rounds of: MD5 hashing in JS → `POST /api/files/:id/part-url` → `PUT` 5 MiB to B2 → `POST /api/files/:id/parts`.
- Files: `client/src/utils/upload.js:64-97`
- Cause: Single `for (const chunk of chunks)` loop with `await` on each step, holding each 5 MiB slice in memory as both `Blob` and `ArrayBuffer` during hashing.
- Improvement path: Upload 3–4 parts concurrently with bounded concurrency, add exponential-backoff retry for transient `PUT` errors, and batch or eliminate unnecessary `POST /api/files/:id/parts` overhead if using B2/S3 `ListParts`.

**Missing Database Indexes on Hot Columns:**
- Problem: `server/src/db/schema.sql` defines only primary keys and `UNIQUE` constraints (`users.email`, `files.storage_key`, `files.share_code`, `(owner_id, idempotency_key)`).
- Files: `server/src/db/schema.sql:1-48`
- Cause: No explicit indexes exist on `files(owner_id, created_at DESC)`, `files(expires_at)`, `files(status)`, `transfer_history(file_id)`, `transfer_history(user_id)`, or `session(expire)`.
- Improvement path: Add indexes for `files(owner_id, created_at DESC)`, `files(expires_at) WHERE status = 'ready'`, `session(expire)` (used by `connect-pg-simple` cleanup), and foreign-key columns in `transfer_history`.

**`ParticleSphere` Canvas Ignores Resize & Media-Query Changes:**
- Problem: `client/src/components/ui/ParticleSphere.jsx:18-35` measures `canvas.getBoundingClientRect()` once on mount/status change without a `ResizeObserver` and reads `prefers-reduced-motion` once per render without listening to changes.
- Files: `client/src/components/ui/ParticleSphere.jsx:18-35,103-112`
- Cause: One-shot canvas initialization inside `useEffect([status, prefersReducedMotion])`.
- Improvement path: Attach a `ResizeObserver` (and media-query `change` listener), and scale particle projection radius relative to `Math.min(width, height)` so small `w-4 h-4` / `w-8 h-8` instances in `DashboardPage.jsx:286,345` render crisply instead of overflowing their fixed `100`-unit projection radius.

## Fragile Areas

**Multipart Upload Lifecycle (`server/src/api/files.js` + `client/src/utils/upload.js`):**
- Files: `server/src/api/files.js:17-279`, `client/src/utils/upload.js:20-101`, `client/src/pages/DashboardPage.jsx:93-146`
- Why fragile: State spans three systems (React refs, Postgres `files`/`parts` rows, and Backblaze B2 multipart state) with no transactions, no locking, no idempotent retry key on the client, and silent error catches on cleanup.
- Safe modification: Enforce strict state-machine transitions in SQL (`UPDATE ... WHERE id = $1 AND status = 'uploading'`), validate part completeness before completing, and keep cleanup errors observable.
- Test coverage: None.

**Share Lookup and Rate-Limit Coupling (`server/src/api/share.js` + `client/src/pages/SharePage.jsx`):**
- Files: `server/src/api/share.js:1-107`, `server/src/middleware/rateLimit.js:1-15`, `client/src/pages/SharePage.jsx:22-100`
- Why fragile: `router.use(codeLookupLimiter)` applies one shared 10/min/IP limit to both metadata lookup and download URL signing; combined with the double lookup bug on `/share`, 5 lookups exhaust the quota. NAT'd users on campus/office networks collide on the same IP bucket.
- Safe modification: Fix the double lookup in `SharePage.jsx` first, return JSON errors from rate limiters, and give lookup vs download separate tuned limits.
- Test coverage: None.

**Concurrent Idempotent `/init` Race (`server/src/api/files.js:44-68`):**
- Files: `server/src/api/files.js:44-68`, `server/src/db/schema.sql:23`
- Why fragile: Checks `SELECT ... WHERE owner_id = $1 AND idempotency_key = $2` before calling `createMultipartUpload` and `INSERT`. Two simultaneous requests with the same key both allocate B2 multipart uploads, and the second fails with unique constraint `23505` (returning `500` and leaking its B2 upload).
- Safe modification: Catch `23505` on insert, abort the newly created duplicate multipart upload, and return the winning row.
- Test coverage: None.

**Database Connection / Session Store Configuration (`server/src/index.js` + `server/src/config/db.js`):**
- Files: `server/src/index.js:24-55`, `server/src/config/db.js:1-13`
- Why fragile: Uses `app.set('trust proxy', 1)` unconditionally (spoofable `X-Forwarded-For` when run directly without a reverse proxy, affecting IP rate limiting), and `server/src/index.js` creates no explicit error handler for `pgStore` connection failures.
- Safe modification: Make `trust proxy` configurable via env var and test session cookies across dev (`http`, `lax`) and prod (`https`, `none`) configurations.
- Test coverage: None.

## Scaling Limits

**Unbounded `GET /api/files` Listing:**
- Current capacity: Returns every file row belonging to the authenticated user in a single query (`server/src/api/files.js:287-293`).
- Limit: Degrades UI rendering and API latency as a user accumulates hundreds or thousands of files.
- Scaling path: Add cursor or `LIMIT`/`OFFSET` pagination and search/status filtering.

**In-Memory Rate Limiter State:**
- Current capacity: Single-process `express-rate-limit` default `MemoryStore` (`server/src/middleware/rateLimit.js`).
- Limit: Resets on every restart and cannot enforce limits across horizontally scaled server instances.
- Scaling path: Switch to a shared store (e.g. Redis via `rate-limit-redis` or Postgres-backed limiter).

**No Automatic Expiry or Orphan Garbage Collection:**
- Current capacity: Expired files (`expires_at <= NOW()`) and abandoned `'uploading'` / `'failed'` records remain in Postgres and Backblaze B2 indefinitely.
- Limit: Storage costs and DB table sizes grow monotonically without bound; no B2 bucket lifecycle rules or background sweep jobs are defined in the repo.
- Scaling path: Add a scheduled cleanup job (sweeping expired files and stale `'uploading'` rows older than 24 hours) and configure B2 lifecycle rules to abort incomplete multipart uploads automatically.

**Global 500 MB File Limit With No Per-User Quota:**
- Current capacity: Up to 500 MB per file (`server/src/api/files.js:27`, `client/src/pages/DashboardPage.jsx:94`), unlimited total files/bytes per user.
- Limit: A single authenticated account can exhaust object-storage budget rapidly.
- Scaling path: Enforce per-user active storage quotas and daily upload rate limits.

## Dependencies at Risk

**`express@4.22.3` (`server/package.json`):**
- Risk: Express 4 is the legacy major line (Express 5 is current). No immediate outage, but middleware patterns (`async` route handlers lacking `next(err)` forwarding) rely on manual `try/catch` in every handler.
- Impact: Any missed `try/catch` inside an `async` route causes an unhandled promise rejection instead of reaching the centralized error handler in `server/src/index.js:74-77`.
- Migration plan: Plan an Express 5 upgrade (or add an async wrapper) once test coverage is in place.

**`uuid@9.0.1` (`server/package.json`):**
- Risk: Unnecessary third-party dependency — Node 18+ provides `crypto.randomUUID()` natively (already used by the client in `client/src/utils/upload.js:21`).
- Impact: Extra supply-chain surface and bundle weight for zero benefit.
- Migration plan: Replace `import { v4 as uuidv4 } from 'uuid'` in `server/src/api/files.js:2` with `import { randomUUID } from 'crypto'` and uninstall `uuid`.

**`bcryptjs@2.4.3` (`server/package.json`):**
- Risk: Pure-JS implementation blocks the Node event loop during `bcrypt.hash(..., 12)` and `bcrypt.compare(...)` under concurrent auth load.
- Impact: Authentication latency spikes and event-loop stalls under concurrent login/register traffic.
- Migration plan: Evaluate `bcrypt` (native), `argon2`, or lower/tuned cost factoring backed by rate limiting.

## Missing Critical Features

**No File Revocation / Early Unshare:**
- Problem: Users cannot disable a share link without permanently deleting the file (`status = 'revoked'` exists in `server/src/api/files.js:321` logic only).
- Blocks: Sharing links that need to be temporarily disabled or rotated.

**No Background Cleanup of Expired / Abandoned Files:**
- Problem: Expired share codes only return `410` lazily on lookup (`server/src/api/share.js:36-38,79-81`). No job deletes expired objects or aborts stale multipart uploads in B2.
- Blocks: True ephemeral storage semantics and predictable storage billing.

**No Upload/Download History API or UI:**
- Problem: `transfer_history` is populated on upload complete (`server/src/api/files.js:222-225`), upload abort (`lines 266-269`), and download (`server/src/api/share.js:90-93`), but never exposed to users.
- Blocks: Visibility into whether a recipient downloaded a shared file.

**No Password Reset, Email Verification, or Account Deletion:**
- Problem: `server/src/api/auth.js` only supports register/login/me/logout. Users cannot recover forgotten passwords, verify ownership of email addresses, or delete their accounts and associated B2 objects.
- Blocks: Production public onboarding.

**No Health Check Verification of Dependencies:**
- Problem: `GET /api/health` (`server/src/index.js:58-60`) returns static `{ status: 'ok' }` without verifying Postgres connectivity or storage env configuration.
- Blocks: Reliable container orchestration readiness checks.

## Test Coverage Gaps

**Entire Backend API (`server/src/api/*.js`, `server/src/services/r2.js`, `server/src/middleware/*.js`):**
- What's not tested: Zero unit or integration tests exist anywhere in the repo. Auth flows (register/login/logout/session cookies/rate limits), multipart upload lifecycle (`init`, `part-url`, `parts`, `complete`, `abort`, `delete`, idempotency, ownership isolation), share lookup/download/expiry (`404`/`410`/`429`), and `r2.js` presigning/sanitization are completely untested.
- Files: `server/src/api/auth.js`, `server/src/api/files.js`, `server/src/api/share.js`, `server/src/services/r2.js`, `server/src/middleware/auth.js`, `server/src/middleware/rateLimit.js`, `server/src/utils/shareCode.js`
- Risk: Regressions in auth isolation, share expiry, multipart completion, or storage deletion go unnoticed until production.
- Priority: High

**Client Upload Pipeline and Error Handling (`client/src/utils/upload.js`, `client/src/api/client.js`):**
- What's not tested: Chunk slicing, `formatBytes`, `ETag` missing error handling, abort/cancel semantics, and error propagation.
- Files: `client/src/utils/upload.js`, `client/src/api/client.js`
- Risk: Upload failures, progress misreporting, or orphaned uploads break the primary product flow.
- Priority: High

**Frontend Pages and Interactive Components (`client/src/pages/*.jsx`, `client/src/components/ui/*.jsx`):**
- What's not tested: Auth routing guards in `client/src/App.jsx`, login/register toggling and validation in `LoginPage.jsx`, drag/drop/cancel/copy/delete flows in `DashboardPage.jsx`, and code entry/double-lookup/download/410/429 states in `SharePage.jsx` and `ShareCodeInput.jsx`.
- Files: `client/src/App.jsx`, `client/src/pages/LoginPage.jsx`, `client/src/pages/DashboardPage.jsx`, `client/src/pages/SharePage.jsx`, `client/src/components/ui/ShareCodeInput.jsx`
- Risk: UI regressions such as broken redirects, stuck loading states, double API calls, or misleading error messages.
- Priority: Medium

---

*Concerns audit: 2026-12-28*
