---
last_mapped_commit: 1f8c3592e5003b6b6b62f27215c57873a3fb9283
last_mapped_at: 2026-12-28
---
# Testing Patterns

**Analysis Date:** 2026-12-28

## Test Framework

**Runner:**
- Not detected — no test runner (`vitest`, `jest`, `mocha`, `node:test`, or `playwright`/`cypress`) is installed in `client/package.json` or `server/package.json`.
- Config: None (no `vitest.config.*`, `jest.config.*`, `playwright.config.*`, or `cypress.config.*` files exist).

**Assertion Library:**
- Not detected.

**Run Commands:**
No test scripts are defined. Current scripts across both packages:
```bash
# Client (client/package.json)
npm --prefix client run dev       # Vite dev server on port 5173 (proxies /api -> http://localhost:3000)
npm --prefix client run build     # Production build via Vite
npm --prefix client run preview   # Preview built bundle

# Server (server/package.json)
npm --prefix server run dev       # nodemon src/index.js
npm --prefix server run start     # node src/index.js
npm --prefix server run migrate   # Apply server/src/db/schema.sql to DATABASE_URL
```

No `test`, `lint`, `format`, or `typecheck` scripts exist in either package. There is no root `package.json` and no CI workflow (`.github/` is absent).

## Test File Organization

**Location:**
- No test files exist anywhere in the repository (`*.test.*`, `*.spec.*`, `__tests__/` are absent).

**Naming:**
- Recommended convention when adding tests (matches existing ESM setup in `client/package.json` and `server/package.json`):
  - Server unit/integration tests: `server/src/**/*.test.js` or `server/tests/**/*.test.js`
  - Client unit/component tests: `client/src/**/*.test.{js,jsx}` (co-located with source modules)

**Structure:**
```
# Recommended layout when test suites are introduced
server/
└── src/
    ├── utils/shareCode.test.js
    ├── middleware/auth.test.js
    ├── services/r2.test.js
    └── api/
        ├── auth.test.js
        ├── files.test.js
        └── share.test.js
client/
└── src/
    ├── utils/upload.test.js
    ├── api/client.test.js
    └── pages/
        ├── LoginPage.test.jsx
        ├── DashboardPage.test.jsx
        └── SharePage.test.jsx
```

## Test Structure

**Suite Organization:**
No existing test suites are present. When introducing tests for this ESM codebase (`"type": "module"` in both `client/package.json` and `server/package.json`), use Vitest (fits Vite in `client/vite.config.js` with zero CJS friction) or Node's built-in `node:test` + `node:assert/strict` for `server/`.

Current manual/smoke verification is limited to:
- Server health endpoint in `server/src/index.js`: `GET /api/health` → `{ status: 'ok' }`
- Client production build verification: `npm --prefix client run build`
- Schema migration check: `npm --prefix server run migrate` (applies `server/src/db/schema.sql`)
- Empty placeholder file `demo-sample.txt` exists at repo root (0 bytes).

**Patterns:**
- Server exports `app` as default from `server/src/index.js`, though importing it currently calls `app.listen(port, ...)` unconditionally and runs `process.exit(1)` if `DATABASE_URL` or `SESSION_SECRET` is unset. Guard `app.listen(...)` behind a direct-execution check before using `app` in Supertest integration tests.
- Server modules use ES module imports with explicit `.js` extensions (`../config/db.js`, `../services/r2.js`). Any test runner must support native ESM.
- Client uses `@` path alias mapped to `./src` in `client/vite.config.js`. Configure Vitest to reuse `client/vite.config.js` so `@/` imports resolve identically in tests.

## Mocking

**Framework:** Not configured.

**Patterns:**
Not applicable — no mock utilities exist yet.

**What to Mock:**
When adding tests, mock these external boundaries:
- PostgreSQL `pool.query` exported from `server/src/config/db.js` for unit tests of `server/src/api/auth.js`, `server/src/api/files.js`, and `server/src/api/share.js`
- S3/B2 client calls (`S3Client.send` and `getSignedUrl`) in `server/src/services/r2.js`
- `express-session` state (`req.session.userId`, `req.session.destroy`) when unit-testing `server/src/middleware/auth.js` and `server/src/api/auth.js`
- `client/src/api/client.js` wrappers (`initUpload`, `getPartUrl`, `recordPart`, `completeUpload`, `abortUpload`, `lookupShareCode`, `getDownloadLink`) in client page/upload tests
- Browser globals in `client/` tests: `fetch` (for presigned PUT in `client/src/utils/upload.js`), `crypto.randomUUID`, `navigator.clipboard.writeText`, `window.matchMedia` (used by `client/src/components/ui/ParticleSphere.jsx`), `window.confirm` (used by `client/src/pages/DashboardPage.jsx`), and HTML5 `<canvas>` 2D context

**What NOT to Mock:**
- Pure helper logic: `generateShareCode` (`server/src/utils/shareCode.js`), `formatBytes` and `computeChunkMD5` (`client/src/utils/upload.js`), `cn` (`client/src/lib/utils.js`)
- Real PostgreSQL (via a disposable test database running `server/src/db/schema.sql`) when testing SQL constraints (`UNIQUE (owner_id, idempotency_key)`, `UNIQUE (share_code)` retry loop on `23505`, `ON CONFLICT (file_id, part_number)`, `ON DELETE CASCADE` / `ON DELETE SET NULL`)
- Filename sanitization logic inside `server/src/api/files.js` (`name.replace(/[/\\]/g, '_')`) and `server/src/services/r2.js` (`filename.replace(/[\\"\r\n]/g, '_').trim()`)

## Fixtures and Factories

**Test Data:**
Not detected — no fixtures, seed scripts, or factory helpers exist. (`demo-sample.txt` at the repo root is currently empty.)

**Location:**
- Recommended locations: `server/tests/fixtures/` for API/DB fixtures and `client/src/test/` for React setup/helpers (such as `matchMedia` and canvas mocks).
- Do not read or commit real credentials from `server/.env`; supply dummy values matching `server/.env.example` and `client/.env.example` in test environments.

## Coverage

**Requirements:** None enforced.

**View Coverage:**
Not configured. No coverage tooling (`c8`, `istanbul`, `@vitest/coverage-v8`) is installed.

## Test Types

**Unit Tests:**
- Not present. Priority targets:
  - `server/src/utils/shareCode.js` — length, character set (`ABCDEFGHJKLMNPQRSTUVWXYZ23456789`, no ambiguous `0`/`O`/`1`/`I`), randomness
  - `server/src/middleware/auth.js` — `401` on missing `req.session` or `req.session.userId`, calls `next()` when present
  - `server/src/services/r2.js` — missing `B2_*` env var error, part sorting in `completeMultipartUpload`, `ResponseContentDisposition` header sanitization in `getDownloadUrl`
  - `client/src/utils/upload.js` — `formatBytes`, `computeChunkMD5`, chunk splitting at `PART_SIZE` (5 MiB), idempotency resume skipping `uploadedParts`, missing `ETag` error, `AbortSignal` handling
  - `client/src/lib/utils.js` — `cn` class merging

**Integration Tests:**
- Not present. Priority targets:
  - `server/src/api/auth.js` — registration validation (`<8` char password, duplicate email `409`, lowercase normalization), login bcrypt verification & `401`, `/me` session check, logout cookie clearing, `loginLimiter` (`429` after 10/min)
  - `server/src/api/files.js` — auth guard on all routes, `/init` bounds validation (`size` 1B–500 MB, `partSize` 5–100 MiB, `expiresInHours` 1–168) and idempotency key reuse, `/part-url` part number range (1–10000) and status guard, `/parts` upsert on conflict, `/complete` share-code collision retry (`23505`) and `transfer_history` insert, `/abort` transition to `'failed'`, `DELETE /:id` cleanup across statuses
  - `server/src/api/share.js` — case-insensitive/trimmed code lookup, `404` for unknown or non-`'ready'` files, `410` for expired files, download URL generation & `transfer_history` logging (with `userId` nullable for anonymous downloads), `codeLookupLimiter`

**E2E Tests:**
- Not used. Highest-value future flows:
  1. Register → login → upload multi-chunk file (with stubbed S3/B2 presigned endpoint returning `ETag`) → copy share link
  2. Anonymous visitor navigates to `/s/:code` → metadata loads → download triggers presigned link
  3. Expired/invalid share code displays `410`/`404` UI error state in `client/src/pages/SharePage.jsx`
  4. Upload cancellation via `Cancel` button calls `abortUpload` and marks file `'failed'` in `client/src/pages/DashboardPage.jsx`

## Common Patterns

**Async Testing:**
- Not yet established in repo. All server route handlers (`server/src/api/*.js`), storage service calls (`server/src/services/r2.js`), API wrappers (`client/src/api/client.js`), and upload orchestration (`client/src/utils/upload.js`) are `async` functions returning Promises — use `async`/`await` test functions.
- Note that `client/src/api/client.js` reads `import.meta.env.VITE_API_BASE_URL` at module load; set env overrides before dynamic import or mock `@/api/client`.
- Note that `server/src/index.js` reads `DATABASE_URL`, `SESSION_SECRET`, `CLIENT_ORIGIN`, `NODE_ENV`, `COOKIE_SAMESITE`, and `PORT` at import time; set them before importing the server entrypoint.
- Note that `server/src/services/r2.js` caches `s3Client` in a module-level singleton (`let s3Client = null;`); isolate module state (`vi.resetModules()` or separate test processes) if testing different `B2_*` env configurations.

**Error Testing:**
- Not yet established in repo. Verify both status codes and JSON `{ error: string }` payloads on server routes, except `server/src/middleware/rateLimit.js` which currently returns plain text `message` strings.
- On `client/src/utils/upload.js`, test rejection paths for: missing `file.id` from `initUpload`, non-OK presigned `PUT` response, missing `ETag` header, and pre-aborted `AbortSignal` throwing `AbortError`.

---

*Testing analysis: 2026-12-28*
