---
last_mapped_commit: 1f8c3592e5003b6b6b62f27215c57873a3fb9283
last_mapped_at: 2026-12-28
---
# Coding Conventions

**Analysis Date:** 2026-12-28

## Naming Patterns

**Files:**
- React components and pages: `PascalCase.jsx`
  - Pages: `client/src/pages/LoginPage.jsx`, `client/src/pages/DashboardPage.jsx`, `client/src/pages/SharePage.jsx`
  - UI components: `client/src/components/ui/GlassCard.jsx`, `client/src/components/ui/MotionPrimitives.jsx`, `client/src/components/ui/ParticleSphere.jsx`, `client/src/components/ui/ShareCodeInput.jsx`
  - Entry/root: `client/src/App.jsx`, `client/src/main.jsx`
- Client utility and API modules: `camelCase.js` (`client/src/api/client.js`, `client/src/lib/utils.js`, `client/src/utils/upload.js`)
- Server modules: `camelCase.js` (`server/src/api/auth.js`, `server/src/api/files.js`, `server/src/api/share.js`, `server/src/config/db.js`, `server/src/db/migrate.js`, `server/src/middleware/auth.js`, `server/src/middleware/rateLimit.js`, `server/src/services/r2.js`, `server/src/utils/shareCode.js`)
- Server entry point: `server/src/index.js`
- Database schema: lowercase `server/src/db/schema.sql`
- Styles: lowercase `client/src/styles/app.css`
- CommonJS config inside an ESM package: `.cjs` extension (`client/postcss.config.cjs`)

**Functions:**
- Use `camelCase` for functions, handlers, helpers, and API client wrappers:
  - Server helpers: `generateShareCode` (`server/src/utils/shareCode.js`), `requireAuth` (`server/src/middleware/auth.js`), `getClient`, `createMultipartUpload`, `getUploadPartUrl`, `completeMultipartUpload`, `abortMultipartUpload`, `getDownloadUrl`, `deleteObject` (`server/src/services/r2.js`)
  - Client API helpers: `getMe`, `login`, `register`, `logout`, `listFiles`, `initUpload`, `getPartUrl`, `recordPart`, `completeUpload`, `abortUpload`, `deleteFile`, `lookupShareCode`, `getDownloadLink` (`client/src/api/client.js`)
  - Client utilities: `cn` (`client/src/lib/utils.js`), `formatBytes`, `computeChunkMD5`, `uploadFile` (`client/src/utils/upload.js`)
  - React event handlers: prefix with `handle` (`handleSubmit`, `handleLogout`, `handleDragOver`, `handleDragLeave`, `handleDrop`, `handleFileInput`, `handleAbort`, `handleDelete`, `handleCopy`, `handleDownload`, `handleCodeChange`, `handleCodeComplete`)
- Use `PascalCase` for React components, including internal subcomponents: `App`, `LogoutHandler` (`client/src/App.jsx`), `GlassCard` (`client/src/components/ui/GlassCard.jsx`), `PageShell`, `GlowButton` (`client/src/components/ui/MotionPrimitives.jsx`), `ParticleSphere` (`client/src/components/ui/ParticleSphere.jsx`), `ShareCodeInput`, `OTPSlot` (`client/src/components/ui/ShareCodeInput.jsx`)

**Variables:**
- Use `camelCase` for local variables, state, refs, and Express routers:
  - Refs end with `Ref`: `canvasRef`, `rafRef` (`client/src/components/ui/ParticleSphere.jsx`), `prevCharRef` (`client/src/components/ui/ShareCodeInput.jsx`), `uploadControllerRef`, `activeFileIdRef` (`client/src/pages/DashboardPage.jsx`)
  - Booleans use `is`/`has` prefixes or gerunds: `isProduction` (`server/src/index.js`), `isSuccess`, `isError`, `isLoading`, `hasFakeCaret`, `isActive` (`client/src/components/ui/ShareCodeInput.jsx`), `loading`, `uploading`, `submitting`, `downloading`, `loggingOut`, `copied`, `dragActive`
  - Express routers are named `router` and exported as default (`server/src/api/auth.js`, `server/src/api/files.js`, `server/src/api/share.js`)
- Use `UPPER_SNAKE_CASE` for module-level constants and environment variables:
  - Constants: `PART_SIZE` (`client/src/utils/upload.js`), `EXPIRY_OPTIONS` (`client/src/pages/DashboardPage.jsx`), `SPRING_TRANSITION` (`client/src/components/ui/ShareCodeInput.jsx`), `STATUS_COLORS` (`client/src/components/ui/ParticleSphere.jsx`), `ALPHABET` (`server/src/utils/shareCode.js`), `API` (`client/src/App.jsx`), `BASE_URL` (`client/src/api/client.js`)
  - Env vars: `DATABASE_URL`, `SESSION_SECRET`, `CLIENT_ORIGIN`, `NODE_ENV`, `COOKIE_SAMESITE`, `PORT`, `B2_ENDPOINT`, `B2_ACCESS_KEY_ID`, `B2_SECRET_ACCESS_KEY`, `B2_BUCKET_NAME`, `B2_REGION`, `VITE_API_BASE_URL` (see `server/.env.example` and `client/.env.example`; `server/.env` exists locally and is excluded from version control)
- Use `snake_case` for PostgreSQL tables, columns, and raw row fields returned in JSON responses: `password_hash`, `created_at`, `owner_id`, `mime_type`, `storage_key`, `upload_id`, `part_size`, `share_code`, `expires_at`, `idempotency_key`, `file_id`, `part_number`, `user_id` (`server/src/db/schema.sql`)
- Use `camelCase` for REST request body fields and custom response fields: `partSize`, `mimeType`, `idempotencyKey`, `expiresInHours`, `partNumber`, `uploadedParts`, `expiresAt` (`server/src/api/files.js`, `server/src/api/share.js`, `client/src/api/client.js`)
- Exception: S3 SDK command parameters and SQL aliases in `complete` use `PascalCase` (`PartNumber`, `ETag`, `Bucket`, `Key`, `UploadId`, `ContentType`, `MultipartUpload`, `Parts`, `ResponseContentDisposition`) in `server/src/api/files.js` and `server/src/services/r2.js`.

**Types:**
- JavaScript only — TypeScript is not configured (no `tsconfig.json`, no `.ts`/`.tsx` files, no `PropTypes`).
- Use destructured props with inline defaults for React components (`client/src/components/ui/ShareCodeInput.jsx`):
  ```jsx
  export function ShareCodeInput({
    value = '',
    onChange,
    onComplete,
    status = 'idle',
    title = 'Enter share code',
    subtitle = 'Paste or type the 8-character code to unlock the file.',
    errorMessage = '',
    disabled = false,
  })
  ```
- Use Tailwind CSS custom properties in `client/src/styles/app.css` mapped via `client/tailwind.config.js` (`--color-background`, `--color-card`, `--color-foreground`, `--color-muted`, `--color-muted-foreground`, `--color-border`, `--color-primary`, `--color-primary-foreground`, `--color-destructive`, `--color-destructive-foreground`, `--color-surface`, `--color-surface-hover`, `--color-ring`). Reference semantic color classes (`bg-card`, `text-foreground`, `text-muted-foreground`, `border-border`, `bg-primary`) instead of raw hex values.

## Code Style

**Formatting:**
- No Prettier, Biome, or `.editorconfig` config is present in the repository.
- Observed formatting standard across `client/src/` and `server/src/`:
  - 2-space indentation
  - Single quotes for JS/JSX strings (double quotes for JSX attributes and CSS strings)
  - Semicolons at statement ends
  - Trailing commas in multiline objects/arrays in newer files (e.g., `client/src/api/client.js`, `client/src/pages/DashboardPage.jsx`, `server/src/services/r2.js`); keep trailing commas consistent within each edited file
  - End files with a single trailing newline (note: `client/src/api/client.js`, `client/src/utils/upload.js`, and `client/src/pages/LoginPage.jsx` currently lack a final newline)
  - Use `cn(...)` from `client/src/lib/utils.js` (wrapping `clsx` + `tailwind-merge`) whenever conditionally composing or overriding Tailwind classes:
    ```jsx
    className={cn(
      'relative rounded-2xl border border-border bg-gradient-to-b from-card to-card/60 backdrop-blur-xl overflow-hidden',
      hover && 'surface-hover',
      className
    )}
    ```
  - Respect `prefers-reduced-motion` for animations: `MotionConfig reducedMotion="user"` wraps the app in `client/src/main.jsx`, `client/src/components/ui/ParticleSphere.jsx` checks `window.matchMedia('(prefers-reduced-motion: reduce)')`, and `client/src/styles/app.css` disables `.animate-spin` / `.animate-pulse` / `[data-motion-reduce]`.

**Linting:**
- No ESLint, Biome, or Stylelint configuration is installed in either `client/package.json` or `server/package.json`.
- Observed hygiene issues to avoid introducing (do not copy):
  - Unused import `abortUpload` in `client/src/utils/upload.js`
  - Unused import `PART_SIZE` in `client/src/pages/DashboardPage.jsx`
  - Empty `catch (err) {}` blocks in `server/src/api/files.js` (`DELETE /:id`)
  - Stale comment in `server/src/index.js` (`// NOTE: Rate limiters are defined in auth.js; no need to import here.` — limiters are actually defined in `server/src/middleware/rateLimit.js`)
  - `server/src/services/r2.js` is named after R2, while its environment variables and implementation target Backblaze B2 (`B2_ENDPOINT`, `B2_BUCKET_NAME`, etc.)
- Always use ES modules (`"type": "module"` in both `client/package.json` and `server/package.json`).

## Import Organization

**Order:**
Follow this order in both client and server files:
1. Side-effect bootstrap imports (`import 'dotenv/config';` in `server/src/index.js`)
2. External packages / Node built-ins (`react`, `react-router-dom`, `motion/react`, `lucide-react`, `axios`, `express`, `bcryptjs`, `@aws-sdk/client-s3`, `crypto`, `fs`, `path`, `url`)
3. Internal aliases (`@/...` on client) or relative modules (`../config/db.js`, `../middleware/auth.js`, `./ParticleSphere`)
4. Stylesheets last (`import './styles/app.css';` in `client/src/main.jsx`)

Examples:
- Client (`client/src/pages/SharePage.jsx`):
  ```jsx
  import React, { useState, useEffect, useCallback } from 'react';
  import { useParams, useNavigate, Link } from 'react-router-dom';
  import { motion } from 'motion/react';
  import { Share2, Copy, Check, ArrowLeft } from 'lucide-react';
  import { GlassCard } from '@/components/ui/GlassCard';
  import { GlowButton, PageShell } from '@/components/ui/MotionPrimitives';
  import { ShareCodeInput } from '@/components/ui/ShareCodeInput';
  import { lookupShareCode, getDownloadLink } from '@/api/client';
  import { formatBytes } from '@/utils/upload';
  ```
- Server (`server/src/api/files.js`):
  ```js
  import express from 'express';
  import { v4 as uuidv4 } from 'uuid';
  import { pool } from '../config/db.js';
  import { requireAuth } from '../middleware/auth.js';
  import { createMultipartUpload, getUploadPartUrl, completeMultipartUpload, abortMultipartUpload, deleteObject } from '../services/r2.js';
  import { generateShareCode } from '../utils/shareCode.js';
  ```

**Path Aliases:**
- Client defines `@` → `./src` in `client/vite.config.js`. Use `@/` for cross-directory client imports (e.g., `@/api/client`, `@/components/ui/GlassCard`, `@/lib/utils`, `@/utils/upload`, `@/pages/LoginPage`). Use relative imports only for sibling files inside the same folder (e.g., `./ParticleSphere` in `client/src/components/ui/ShareCodeInput.jsx`, `./App.jsx` in `client/src/main.jsx`).
- Server has no path aliases. Always include the explicit `.js` extension on relative ESM imports (`'../config/db.js'`, `'./api/auth.js'`).
- Client imports omit `.js`/`.jsx` extensions except in `client/src/main.jsx` (`import App from './App.jsx';`) and `client/index.html` (`/src/main.jsx`). Omit extensions on `@/` imports to match Vite resolution across pages/components.

## Error Handling

**Patterns:**
- **Server HTTP error contract:** Return JSON `{ error: '<message>' }` with an explicit status code (`400`, `401`, `404`, `409`, `410`, `500`). Never throw raw stack traces to clients.
  - Validation failures → `400` (`server/src/api/auth.js`, `server/src/api/files.js`)
  - Missing/invalid auth or credentials → `401` (`server/src/middleware/auth.js`, `server/src/api/auth.js`)
  - Missing record or non-ready file → `404` (`server/src/api/files.js`, `server/src/api/share.js`)
  - Duplicate email → `409` (`server/src/api/auth.js`)
  - Expired share code → `410` (`server/src/api/share.js`)
  - Unexpected failures → `500` (`server/src/index.js` centralized handler and route `catch` blocks)
  - Exception to note: `server/src/middleware/rateLimit.js` sets plain string `message` values instead of `{ error: '...' }` JSON.
- **Server route handlers:** Wrap async DB/S3 operations in `try { ... } catch (err) { console.error(...); return res.status(500).json({ error: '...' }); }`. Check PostgreSQL error codes explicitly when retrying unique violations (e.g., `err.code === '23505'` in `server/src/api/files.js`).
- **Server startup / fatal errors:** Validate required env vars before initializing services and call `process.exit(1)` (`server/src/index.js`, `server/src/db/migrate.js`). On idle pool errors, `server/src/config/db.js` calls `process.exit(-1)`.
- **Server storage config:** Fail loudly in `getClient()` (`server/src/services/r2.js`) by throwing an `Error` if any required `B2_*` env var is missing.
- **Server cleanup tolerance:** When aborting an upload (`server/src/api/files.js`), wrap `abortMultipartUpload` in a nested `try/catch` and log with `console.warn` so DB state still transitions to `'failed'`. Avoid silent empty `catch {}` blocks like those in `DELETE /:id` (`server/src/api/files.js`).
- **Client API errors:** Route requests through the shared `api` axios instance in `client/src/api/client.js` (configured with `withCredentials: true` and `baseURL: import.meta.env.VITE_API_BASE_URL || '/api'`). Avoid importing raw `axios` directly in components (note: `client/src/App.jsx` currently violates this pattern for `/auth/me` and `/auth/logout`).
- **Client UI error display:** Extract server messages via `err.response?.data?.error || 'Request failed'` (`client/src/pages/LoginPage.jsx`), map HTTP status codes for user-facing messages (`410` in `client/src/pages/SharePage.jsx`), and clear error state at the start of every new submission or code edit.
- **Client abort errors:** Use `AbortController` and throw `new DOMException('Upload aborted', 'AbortError')` (`client/src/utils/upload.js`); check `err.name === 'AbortError'` in the caller (`client/src/pages/DashboardPage.jsx`) to distinguish cancellation from failure.
- **Client direct storage uploads:** Use `fetch(url, { method: 'PUT', body: chunkBlob, signal })` in `client/src/utils/upload.js` — do not send extra headers on presigned PUT requests to avoid CORS/signature mismatches. Check both `putRes.ok` and the presence of the `ETag` response header, throwing descriptive `Error` messages.

## Logging

**Framework:** Native `console` only (`console.log`, `console.warn`, `console.error`). No structured logger (e.g., Pino, Winston) is installed.

**Patterns:**
- Server startup/migration status: `console.log` (`server/src/index.js`, `server/src/db/migrate.js`)
- Non-fatal storage cleanup warnings: `console.warn('Abort failed (might already be aborted):', err.message)` (`server/src/api/files.js`)
- Fatal startup checks: `console.error('FATAL: ...')` followed by `process.exit(1)` (`server/src/index.js`)
- Route handler failures: `console.error('<Context> error:', err)` (preferred in `server/src/api/files.js`, `server/src/api/share.js`) rather than bare `console.error(err)` (`server/src/api/auth.js`, `server/src/index.js`)
- Client code does not emit `console.log`/`console.error` calls; surface failures through React state (`error`, `uploadError`, `errorMessage`).

## Comments

**When to Comment:**
- Document route contracts (`METHOD /path` + `Purpose:`) above Express handlers in `server/src/api/files.js` and `server/src/api/share.js`, or concise single-line comments above handlers in `server/src/api/auth.js`.
- Explain non-obvious constraints inline:
  - Input/header sanitization (`// Strip path separators` in `server/src/api/files.js`, `// Sanitize filename for Content-Disposition: strip quotes, carriage returns, and newlines` in `server/src/services/r2.js`)
  - Protocol requirements (`// Parts must be sorted by PartNumber ascending` in `server/src/services/r2.js`, `// PUT directly to object store (no extra headers — avoid forbidden Content-Length / unsigned CORS mismatches)` in `client/src/utils/upload.js`)
  - Rate limits and cookie defaults (`server/src/middleware/rateLimit.js`, `server/src/index.js`, `server/src/api/auth.js`)
- Keep CSS comments brief and section-oriented (`/* Ambient obsidian background with faint dot grid + soft top glow */` in `client/src/styles/app.css`).

**JSDoc/TSDoc:**
- Use `/** ... */` docblocks on Express route handlers (`server/src/api/files.js`, `server/src/api/share.js`) and shared UI primitives (`client/src/components/ui/MotionPrimitives.jsx`, `client/src/components/ui/ParticleSphere.jsx`). No `@param` or `@returns` tags are currently used.

## Function Design

**Size:**
- Small, single-purpose helpers for crypto, formatting, middleware, and API wrappers:
  - `requireAuth` (7 lines, `server/src/middleware/auth.js`)
  - `generateShareCode` (13 lines, `server/src/utils/shareCode.js`)
  - `cn` (6 lines, `client/src/lib/utils.js`)
  - API wrapper functions in `client/src/api/client.js` are 3–10 lines each
- Route handlers and page components are inline and larger when coordinating multi-step flows (e.g., `server/src/api/files.js` at 338 lines, `client/src/pages/DashboardPage.jsx` at 430 lines). Extract reusable logic to `server/src/services/`, `server/src/utils/`, or `client/src/utils/` when adding complexity.

**Parameters:**
- Use a single options object for functions with 2+ named/optional parameters:
  - Server storage functions: `createMultipartUpload({ key, contentType })`, `getUploadPartUrl({ key, uploadId, partNumber, expiresIn = 900 })`, `getDownloadUrl({ key, filename, expiresIn = 300 })` (`server/src/services/r2.js`)
  - Client upload orchestration: `uploadFile({ file, expiresInHours, onProgress, onInit, signal })` (`client/src/utils/upload.js`)
  - API wrapper with many fields: `initUpload({ name, size, mimeType, partSize, idempotencyKey, expiresInHours })` (`client/src/api/client.js`)
- Use positional arguments for simple 1–2 arg functions (`login(email, password)`, `getPartUrl(fileId, partNumber)`, `formatBytes(bytes)`, `generateShareCode(length = 8)`).
- Always parse and validate numeric request body values with `parseInt` and `isNaN` bounds checks before passing them to SQL (`server/src/api/files.js`).
- Normalize share codes with `.trim().toUpperCase()` and emails with `.toLowerCase()` before querying PostgreSQL (`server/src/api/auth.js`, `server/src/api/share.js`).

**Return Values:**
- Always use parameterized SQL queries (`$1`, `$2`, ...) with `pg` `pool.query(...)` and explicit column lists in `SELECT`/`RETURNING` clauses to avoid leaking internal columns like `password_hash`, `storage_key`, or `upload_id` (note: `POST /api/files/:id/parts` currently uses `RETURNING *`, which should be avoided for new queries).
- Client API wrappers in `client/src/api/client.js` unwrap `res.data` (or the inner key such as `res.data.user`, `res.data.files`, `res.data.file`) so pages do not access axios envelopes directly.
- Use `useEffect` cleanup flags (`let active = true; ... return () => { active = false; };`) to guard state updates after unmount (`client/src/App.jsx`).
- Use `useCallback` for callbacks passed down or listed in `useEffect` dependencies (`client/src/pages/SharePage.jsx`).

## Module Design

**Exports:**
- Use **named exports** for utilities, middleware, services, DB pool, API helpers, and UI components:
  - `server/src/config/db.js`: `export const pool`
  - `server/src/middleware/auth.js`: `export function requireAuth`
  - `server/src/middleware/rateLimit.js`: `export const loginLimiter`, `export const codeLookupLimiter`
  - `server/src/services/r2.js`: named async functions (`createMultipartUpload`, `getUploadPartUrl`, etc.)
  - `server/src/utils/shareCode.js`: `export function generateShareCode`
  - `client/src/api/client.js`: `export const api` + named async wrappers
  - `client/src/components/ui/*.jsx`: named component exports (`GlassCard`, `PageShell`, `GlowButton`, `ParticleSphere`, `ShareCodeInput`)
- Use **default exports** for Express routers, app entry, and React pages:
  - `server/src/index.js`: `export default app`
  - `server/src/api/auth.js`, `server/src/api/files.js`, `server/src/api/share.js`: `export default router`
  - `client/src/App.jsx`, `client/src/pages/*.jsx`: `export default function <Name>`
- Keep module-level singletons private and lazily initialized when dependent on runtime env vars (`let s3Client = null;` with `getClient()` in `server/src/services/r2.js`).

**Barrel Files:**
- Not used. Import directly from the target module path (e.g., `@/components/ui/GlassCard`, `../middleware/auth.js`).

---

*Convention analysis: 2026-12-28*
