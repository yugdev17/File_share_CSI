<!-- GSD:project-start source:PROJECT.md -->

## Project

**File Share CSI — Temporary-Code File Sharing App**

A web application for sharing files up to 500 MiB via temporary, unique 8-character codes. Authenticated senders upload files directly from the browser to Backblaze B2 in 8 MiB multipart chunks with progress, retry, and cross-refresh resume; anonymous recipients enter the code on desktop or mobile to download the file directly via a short-lived signed URL.

**Core Value:** A logged-in sender can reliably upload a file of up to 500 MiB over an unreliable network—with verified per-part integrity and resumability—and share a temporary code that lets a recipient download the exact, uncorrupted file while enforcing strict ownership, storage quotas, and revocation.

### Constraints

- **Tech stack**: React + Vite, Node.js + Express (serving `client/dist` same-origin in production), PostgreSQL (`pg`), Backblaze B2 via AWS S3 SDK (`@aws-sdk/client-s3`, `@aws-sdk/s3-request-presigner`) — specified in `brief.md` and already wired in repo
- **Storage & cost**: Private B2 bucket with bucket-scoped normal application key, zero paid storage, `requestChecksumCalculation: "WHEN_REQUIRED"`, zero uploaded bytes on server disk or PostgreSQL — prevents billing and server memory/disk exhaustion
- **Size & quotas**: Max file `500 MiB` (`500 × 1024 × 1024` bytes); `2 GiB` per user; `9.0 GiB` global (~9.66 decimal GB, safely under B2's 10 decimal GB free tier) — transactionally reserved at upload start
- **Security**: `bcrypt` password hashing, `HttpOnly`/`Secure`/`SameSite=Lax` session cookies, 10 req/min/IP rate limits on login and share lookups, `404` on unauthorized file IDs, identical `404` on invalid/expired/revoked codes, secrets only in env vars
- **UI preservation**: Document existing styles in `UI_THEME.md` before UI changes; reuse existing components and styles; ask before adding UI libraries or modifying global CSS
- **Collaboration & pacing**: GSD `.planning/` artifacts with plan-by-plan pacing, plain-English explanations, `worker`/`reviewer` role separation, and `"next"` confirmation gates

<!-- GSD:project-end -->

<!-- GSD:stack-start source:codebase/STACK.md -->

## Technology Stack

## Languages

- JavaScript (ES Modules, `"type": "module"`) - Used across both frontend (`client/package.json`) and backend (`server/package.json`); React JSX syntax is used in `client/src/**/*.jsx`.
- SQL (PostgreSQL DDL/DML) - Database schema in `server/src/db/schema.sql` and parameterized queries via `pg` in `server/src/api/*.js`.
- CSS (Tailwind CSS directives + CSS custom properties) - Styling in `client/src/styles/app.css`.
- HTML5 - Single-page app shell in `client/index.html`.
- CommonJS - Used solely for `client/postcss.config.cjs`.
- None configured. No `tsconfig.json`, TypeScript compiler, or JSDoc type checking is present.

## Runtime

- Node.js `v26.15.1` (observed in dev environment; no `.nvmrc` or `engines` field declared in either `package.json`).
- Browser runtime with ES modules, HTML5 Canvas 2D API (`client/src/components/ui/ParticleSphere.jsx`), Fetch API (`client/src/utils/upload.js`), Clipboard API (`client/src/pages/DashboardPage.jsx`, `client/src/pages/SharePage.jsx`), and `crypto.randomUUID()` (`client/src/utils/upload.js`).
- npm `12.2.3` (separate package roots in `client/` and `server/`; no root `package.json` or workspace config).
- Lockfiles: present for both apps (`client/package-lock.json` and `server/package-lock.json`).

## Frameworks

- Express `^4.18.2` (locked `4.22.3`) - Backend HTTP server and REST API routing (`server/src/index.js`, `server/src/api/auth.js`, `server/src/api/files.js`, `server/src/api/share.js`).
- React `^18.3.1` (locked `18.3.1`) / React DOM `^18.3.1` (locked `18.3.1`) - Frontend UI framework (`client/src/main.jsx`, `client/src/App.jsx`).
- React Router DOM `^6.8.0` (locked `6.30.6`) - Client-side routing for `/login`, `/logout`, `/share`, `/s/:code`, and `/` (`client/src/App.jsx`).
- Tailwind CSS `^3.4.19` (locked `3.4.19`) - Utility-first CSS styling with CSS-variable color tokens and class-based dark mode (`client/tailwind.config.js`, `client/src/styles/app.css`).
- Not detected. Neither `client/package.json` nor `server/package.json` defines test scripts or testing dependencies.
- Vite `^5.0.0` (locked `5.4.21`) - Frontend dev server (port `5173` with `/api` proxy to `http://localhost:3000`) and production bundler outputting to `client/dist/` (`client/vite.config.js`).
- `@vitejs/plugin-react` `^4.5.0` (locked `4.7.0`) - React Fast Refresh and JSX transformation (`client/vite.config.js`).
- PostCSS `^8.5.35` (locked `8.5.35`) & Autoprefixer `^10.7.1` (locked `10.7.1`) - CSS processing pipeline (`client/postcss.config.cjs`).
- nodemon `^3.0.2` (locked `3.1.14`) - Backend auto-reload during development (`server/package.json` `"dev"` script).
- `allowScripts` in `client/package.json` explicitly allows `esbuild@0.21.5`.

## Key Dependencies

- `@aws-sdk/client-s3` `^3.1197.0` (locked `3.1197.0`) - S3-compatible multipart upload, abort, and object deletion against Backblaze B2 (`server/src/services/r2.js`).
- `@aws-sdk/s3-request-presigner` `^3.1197.0` (locked `3.1197.0`) - Generates presigned PUT URLs for part uploads (900s TTL) and presigned GET URLs for downloads (300s TTL) (`server/src/services/r2.js`).
- `pg` `^8.11.3` (locked `8.23.1`) - PostgreSQL connection pool and query execution (`server/src/config/db.js`, `server/src/db/migrate.js`).
- `express-session` `^1.17.3` (locked `1.19.0`) - Server-side cookie session management (`server/src/index.js`).
- `connect-pg-simple` `^10.0.0` (locked `10.0.0`) - Persists Express sessions in the PostgreSQL `session` table (`server/src/index.js`).
- `bcryptjs` `^2.4.3` (locked `2.4.3`) - Password hashing (12 salt rounds) and verification (`server/src/api/auth.js`).
- `express-rate-limit` `^7.1.5` (locked `7.5.1`) - IP-based rate limiting (10 req/min) for login and share-code lookups (`server/src/middleware/rateLimit.js`).
- `cors` `^2.8.5` (locked `2.8.6`) - Credentialed CORS middleware allowing `CLIENT_ORIGIN` (`server/src/index.js`).
- `uuid` `^9.0.1` (locked `9.0.1`) - Generates UUIDv4 object `storage_key` values (`server/src/api/files.js`).
- `dotenv` `^16.3.1` (locked `16.6.1`) - Loads `server/.env` into `process.env` (`server/src/index.js`, `server/src/config/db.js`, `server/src/db/migrate.js`).
- `axios` `^1.7.2` (locked `1.23.0`) - Credentialed HTTP client for backend API calls (`client/src/api/client.js`, `client/src/App.jsx`).
- `spark-md5` `^3.0.2` (locked `3.0.2`) - Client-side MD5 hashing of 5 MiB upload chunks via `SparkMD5.ArrayBuffer.hash` (`client/src/utils/upload.js`).
- `motion` `^15.0.3` (locked `15.0.3`) - Animations and route/state transitions via `motion/react` (`client/src/main.jsx`, `client/src/App.jsx`, `client/src/components/ui/MotionPrimitives.jsx`, `client/src/components/ui/GlassCard.jsx`, `client/src/components/ui/ShareCodeInput.jsx`).
- `input-otp` `^1.5.0` (locked `1.5.0`) - 8-character alphanumeric share code OTP input (`client/src/components/ui/ShareCodeInput.jsx`).
- `lucide-react` `^1.96.0` (locked `1.96.0`) - SVG icon library across pages and UI components.
- `clsx` `^2.1.1` (locked `2.1.1`) & `tailwind-merge` `^3.7.3` (locked `3.7.3`) - Combined into the `cn()` className helper (`client/src/lib/utils.js`).
- `crypto` (`randomBytes`) - Unambiguous share code generation (`server/src/utils/shareCode.js`).
- `fs`, `path`, `url` (`fileURLToPath`) - Reading `server/src/db/schema.sql` in `server/src/db/migrate.js`.
- No ORM, queue, cache, or logger library is used. SQL is raw parameterized queries through `pg.Pool`, and logging uses `console.log`/`console.warn`/`console.error`.
- No linter or formatter (ESLint, Prettier, Biome) is configured in either package.

## Configuration

- Backend loads environment variables from `server/.env` via `dotenv/config` (`server/src/index.js`) and `dotenv.config()` (`server/src/config/db.js`, `server/src/db/migrate.js`). Template: `server/.env.example`. `server/.env` file is present (contains environment configuration — contents not read).
- Frontend reads `VITE_API_BASE_URL` at build/dev time via `import.meta.env.VITE_API_BASE_URL`, falling back to `'/api'` (`client/src/api/client.js`, `client/src/App.jsx`). Template: `client/.env.example`. No `client/.env` file is currently present.
- `.gitignore` excludes `node_modules/`, `.env`, `.env.local`, `dist/`, `build/`, `*.log`, and `.vite`.
- `client/vite.config.js` - Defines `@` alias resolving to `client/src/`, dev server port `5173`, and `/api` proxy to `http://localhost:3000`.
- `client/tailwind.config.js` - Configures `darkMode: 'class'`, content globs (`./index.html`, `./src/**/*.{js,jsx,ts,tsx}`), CSS-variable color tokens, and `Inter` / `JetBrains Mono` font families.
- `client/postcss.config.cjs` - Registers `tailwindcss` and `autoprefixer`.
- `client/package.json` scripts:
- `server/package.json` scripts:

## Platform Requirements

- Node.js (supporting ES modules and `crypto.randomUUID()`), npm, a reachable PostgreSQL database (`DATABASE_URL`), and a Backblaze B2 S3-compatible bucket with CORS configured to allow browser `PUT` requests and expose the `ETag` response header (`client/src/utils/upload.js`).
- Run `npm run migrate` in `server/` before starting the API server to apply `server/src/db/schema.sql`.
- Run `server` on port `3000` (default) and `client` on port `5173` (default).
- No deployment config (`Dockerfile`, `docker-compose.yml`, `vercel.json`, `render.yaml`, or CI workflows) is present in the repository.
- Backend requires `NODE_ENV=production` (enables `Secure` session cookies and defaults `COOKIE_SAMESITE` to `'none'`), `trust proxy` is set to `1` (`server/src/index.js`) for reverse-proxy hosting, and `CLIENT_ORIGIN` must match the deployed frontend origin.
- Frontend builds to static assets in `client/dist/` via `npm run build`; `VITE_API_BASE_URL` should point to the deployed backend `/api` URL if hosted on a different origin.

<!-- GSD:stack-end -->

<!-- GSD:conventions-start source:CONVENTIONS.md -->

## Conventions

## Naming Patterns

- React components and pages: `PascalCase.jsx`
- Client utility and API modules: `camelCase.js` (`client/src/api/client.js`, `client/src/lib/utils.js`, `client/src/utils/upload.js`)
- Server modules: `camelCase.js` (`server/src/api/auth.js`, `server/src/api/files.js`, `server/src/api/share.js`, `server/src/config/db.js`, `server/src/db/migrate.js`, `server/src/middleware/auth.js`, `server/src/middleware/rateLimit.js`, `server/src/services/r2.js`, `server/src/utils/shareCode.js`)
- Server entry point: `server/src/index.js`
- Database schema: lowercase `server/src/db/schema.sql`
- Styles: lowercase `client/src/styles/app.css`
- CommonJS config inside an ESM package: `.cjs` extension (`client/postcss.config.cjs`)
- Use `camelCase` for functions, handlers, helpers, and API client wrappers:
- Use `PascalCase` for React components, including internal subcomponents: `App`, `LogoutHandler` (`client/src/App.jsx`), `GlassCard` (`client/src/components/ui/GlassCard.jsx`), `PageShell`, `GlowButton` (`client/src/components/ui/MotionPrimitives.jsx`), `ParticleSphere` (`client/src/components/ui/ParticleSphere.jsx`), `ShareCodeInput`, `OTPSlot` (`client/src/components/ui/ShareCodeInput.jsx`)
- Use `camelCase` for local variables, state, refs, and Express routers:
- Use `UPPER_SNAKE_CASE` for module-level constants and environment variables:
- Use `snake_case` for PostgreSQL tables, columns, and raw row fields returned in JSON responses: `password_hash`, `created_at`, `owner_id`, `mime_type`, `storage_key`, `upload_id`, `part_size`, `share_code`, `expires_at`, `idempotency_key`, `file_id`, `part_number`, `user_id` (`server/src/db/schema.sql`)
- Use `camelCase` for REST request body fields and custom response fields: `partSize`, `mimeType`, `idempotencyKey`, `expiresInHours`, `partNumber`, `uploadedParts`, `expiresAt` (`server/src/api/files.js`, `server/src/api/share.js`, `client/src/api/client.js`)
- Exception: S3 SDK command parameters and SQL aliases in `complete` use `PascalCase` (`PartNumber`, `ETag`, `Bucket`, `Key`, `UploadId`, `ContentType`, `MultipartUpload`, `Parts`, `ResponseContentDisposition`) in `server/src/api/files.js` and `server/src/services/r2.js`.
- JavaScript only — TypeScript is not configured (no `tsconfig.json`, no `.ts`/`.tsx` files, no `PropTypes`).
- Use destructured props with inline defaults for React components (`client/src/components/ui/ShareCodeInput.jsx`):
- Use Tailwind CSS custom properties in `client/src/styles/app.css` mapped via `client/tailwind.config.js` (`--color-background`, `--color-card`, `--color-foreground`, `--color-muted`, `--color-muted-foreground`, `--color-border`, `--color-primary`, `--color-primary-foreground`, `--color-destructive`, `--color-destructive-foreground`, `--color-surface`, `--color-surface-hover`, `--color-ring`). Reference semantic color classes (`bg-card`, `text-foreground`, `text-muted-foreground`, `border-border`, `bg-primary`) instead of raw hex values.

## Code Style

- No Prettier, Biome, or `.editorconfig` config is present in the repository.
- Observed formatting standard across `client/src/` and `server/src/`:
- No ESLint, Biome, or Stylelint configuration is installed in either `client/package.json` or `server/package.json`.
- Observed hygiene issues to avoid introducing (do not copy):
- Always use ES modules (`"type": "module"` in both `client/package.json` and `server/package.json`).

## Import Organization

- Client (`client/src/pages/SharePage.jsx`):
- Server (`server/src/api/files.js`):
- Client defines `@` → `./src` in `client/vite.config.js`. Use `@/` for cross-directory client imports (e.g., `@/api/client`, `@/components/ui/GlassCard`, `@/lib/utils`, `@/utils/upload`, `@/pages/LoginPage`). Use relative imports only for sibling files inside the same folder (e.g., `./ParticleSphere` in `client/src/components/ui/ShareCodeInput.jsx`, `./App.jsx` in `client/src/main.jsx`).
- Server has no path aliases. Always include the explicit `.js` extension on relative ESM imports (`'../config/db.js'`, `'./api/auth.js'`).
- Client imports omit `.js`/`.jsx` extensions except in `client/src/main.jsx` (`import App from './App.jsx';`) and `client/index.html` (`/src/main.jsx`). Omit extensions on `@/` imports to match Vite resolution across pages/components.

## Error Handling

- **Server HTTP error contract:** Return JSON `{ error: '<message>' }` with an explicit status code (`400`, `401`, `404`, `409`, `410`, `500`). Never throw raw stack traces to clients.
- **Server route handlers:** Wrap async DB/S3 operations in `try { ... } catch (err) { console.error(...); return res.status(500).json({ error: '...' }); }`. Check PostgreSQL error codes explicitly when retrying unique violations (e.g., `err.code === '23505'` in `server/src/api/files.js`).
- **Server startup / fatal errors:** Validate required env vars before initializing services and call `process.exit(1)` (`server/src/index.js`, `server/src/db/migrate.js`). On idle pool errors, `server/src/config/db.js` calls `process.exit(-1)`.
- **Server storage config:** Fail loudly in `getClient()` (`server/src/services/r2.js`) by throwing an `Error` if any required `B2_*` env var is missing.
- **Server cleanup tolerance:** When aborting an upload (`server/src/api/files.js`), wrap `abortMultipartUpload` in a nested `try/catch` and log with `console.warn` so DB state still transitions to `'failed'`. Avoid silent empty `catch {}` blocks like those in `DELETE /:id` (`server/src/api/files.js`).
- **Client API errors:** Route requests through the shared `api` axios instance in `client/src/api/client.js` (configured with `withCredentials: true` and `baseURL: import.meta.env.VITE_API_BASE_URL || '/api'`). Avoid importing raw `axios` directly in components (note: `client/src/App.jsx` currently violates this pattern for `/auth/me` and `/auth/logout`).
- **Client UI error display:** Extract server messages via `err.response?.data?.error || 'Request failed'` (`client/src/pages/LoginPage.jsx`), map HTTP status codes for user-facing messages (`410` in `client/src/pages/SharePage.jsx`), and clear error state at the start of every new submission or code edit.
- **Client abort errors:** Use `AbortController` and throw `new DOMException('Upload aborted', 'AbortError')` (`client/src/utils/upload.js`); check `err.name === 'AbortError'` in the caller (`client/src/pages/DashboardPage.jsx`) to distinguish cancellation from failure.
- **Client direct storage uploads:** Use `fetch(url, { method: 'PUT', body: chunkBlob, signal })` in `client/src/utils/upload.js` — do not send extra headers on presigned PUT requests to avoid CORS/signature mismatches. Check both `putRes.ok` and the presence of the `ETag` response header, throwing descriptive `Error` messages.

## Logging

- Server startup/migration status: `console.log` (`server/src/index.js`, `server/src/db/migrate.js`)
- Non-fatal storage cleanup warnings: `console.warn('Abort failed (might already be aborted):', err.message)` (`server/src/api/files.js`)
- Fatal startup checks: `console.error('FATAL: ...')` followed by `process.exit(1)` (`server/src/index.js`)
- Route handler failures: `console.error('<Context> error:', err)` (preferred in `server/src/api/files.js`, `server/src/api/share.js`) rather than bare `console.error(err)` (`server/src/api/auth.js`, `server/src/index.js`)
- Client code does not emit `console.log`/`console.error` calls; surface failures through React state (`error`, `uploadError`, `errorMessage`).

## Comments

- Document route contracts (`METHOD /path` + `Purpose:`) above Express handlers in `server/src/api/files.js` and `server/src/api/share.js`, or concise single-line comments above handlers in `server/src/api/auth.js`.
- Explain non-obvious constraints inline:
- Keep CSS comments brief and section-oriented (`/* Ambient obsidian background with faint dot grid + soft top glow */` in `client/src/styles/app.css`).
- Use `/** ... */` docblocks on Express route handlers (`server/src/api/files.js`, `server/src/api/share.js`) and shared UI primitives (`client/src/components/ui/MotionPrimitives.jsx`, `client/src/components/ui/ParticleSphere.jsx`). No `@param` or `@returns` tags are currently used.

## Function Design

- Small, single-purpose helpers for crypto, formatting, middleware, and API wrappers:
- Route handlers and page components are inline and larger when coordinating multi-step flows (e.g., `server/src/api/files.js` at 338 lines, `client/src/pages/DashboardPage.jsx` at 430 lines). Extract reusable logic to `server/src/services/`, `server/src/utils/`, or `client/src/utils/` when adding complexity.
- Use a single options object for functions with 2+ named/optional parameters:
- Use positional arguments for simple 1–2 arg functions (`login(email, password)`, `getPartUrl(fileId, partNumber)`, `formatBytes(bytes)`, `generateShareCode(length = 8)`).
- Always parse and validate numeric request body values with `parseInt` and `isNaN` bounds checks before passing them to SQL (`server/src/api/files.js`).
- Normalize share codes with `.trim().toUpperCase()` and emails with `.toLowerCase()` before querying PostgreSQL (`server/src/api/auth.js`, `server/src/api/share.js`).
- Always use parameterized SQL queries (`$1`, `$2`, ...) with `pg` `pool.query(...)` and explicit column lists in `SELECT`/`RETURNING` clauses to avoid leaking internal columns like `password_hash`, `storage_key`, or `upload_id` (note: `POST /api/files/:id/parts` currently uses `RETURNING *`, which should be avoided for new queries).
- Client API wrappers in `client/src/api/client.js` unwrap `res.data` (or the inner key such as `res.data.user`, `res.data.files`, `res.data.file`) so pages do not access axios envelopes directly.
- Use `useEffect` cleanup flags (`let active = true; ... return () => { active = false; };`) to guard state updates after unmount (`client/src/App.jsx`).
- Use `useCallback` for callbacks passed down or listed in `useEffect` dependencies (`client/src/pages/SharePage.jsx`).

## Module Design

- Use **named exports** for utilities, middleware, services, DB pool, API helpers, and UI components:
- Use **default exports** for Express routers, app entry, and React pages:
- Keep module-level singletons private and lazily initialized when dependent on runtime env vars (`let s3Client = null;` with `getClient()` in `server/src/services/r2.js`).
- Not used. Import directly from the target module path (e.g., `@/components/ui/GlassCard`, `../middleware/auth.js`).

<!-- GSD:conventions-end -->

<!-- GSD:architecture-start source:ARCHITECTURE.md -->

## Architecture

## System Overview

```text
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

- **Zero-proxy binary transfers:** Express never receives or streams file bytes. It brokers metadata and S3-compatible presigned URLs so the browser uploads (`PUT`) and downloads (`GET`) directly against Backblaze B2.
- **Session-cookie authentication:** Stateful HTTP-only cookies (`connect.sid`, 7-day TTL) stored in PostgreSQL via `connect-pg-simple`. No JWTs or bearer tokens.
- **Flat route-handler backend:** Route modules in `server/src/api/` query PostgreSQL directly via the shared `pool` singleton rather than passing through separate controller/repository layers.
- **Idempotent multipart initialization:** `POST /api/files/init` accepts an `idempotencyKey` scoped uniquely per owner (`UNIQUE (owner_id, idempotency_key)`) and returns already-uploaded parts for resumability.
- **Separate npm packages:** `client/` and `server/` are independent ES module packages (`"type": "module"`) with no root `package.json` or workspace tool.

## Layers

- Purpose: Renders dark-mode glassmorphic UI, handles user interactions, animations (`motion/react`), and client-side routing (`react-router-dom`).
- Location: `client/src/pages/`, `client/src/components/ui/`, `client/src/styles/app.css`
- Contains: Route page components, reusable visual/motion primitives, Tailwind theme tokens.
- Depends on: `client/src/api/client.js`, `client/src/utils/upload.js`, `client/src/lib/utils.js`.
- Used by: `client/src/App.jsx`.
- Purpose: Encapsulates REST calls with credentials and orchestrates browser-side chunking, MD5 hashing, direct B2 `PUT` requests, and progress callbacks.
- Location: `client/src/api/client.js`, `client/src/utils/upload.js`
- Contains: `axios` instance + async API functions; `uploadFile`, `computeChunkMD5`, `formatBytes`, `PART_SIZE`.
- Depends on: `axios`, `spark-md5`, browser `fetch` and `crypto.randomUUID()`.
- Used by: `client/src/pages/*`.
- Purpose: Configures Express, CORS (`CLIENT_ORIGIN`, `credentials: true`), `trust proxy`, PostgreSQL-backed sessions, route rate limiting, authentication guards, and centralized 404/500 responses.
- Location: `server/src/index.js`, `server/src/middleware/auth.js`, `server/src/middleware/rateLimit.js`
- Contains: Express app setup, `requireAuth`, `loginLimiter`, `codeLookupLimiter`.
- Depends on: `express`, `express-session`, `connect-pg-simple`, `cors`, `express-rate-limit`.
- Used by: `server/src/api/*.js`.
- Purpose: Validates HTTP request bodies/params, runs parameterized SQL against PostgreSQL, delegates storage operations to `services/r2.js`, and records `transfer_history`.
- Location: `server/src/api/auth.js`, `server/src/api/files.js`, `server/src/api/share.js`
- Contains: Express routers mounted under `/api/auth`, `/api/files`, and `/api/share`.
- Depends on: `server/src/config/db.js`, `server/src/middleware/*`, `server/src/services/r2.js`, `server/src/utils/shareCode.js`.
- Used by: `server/src/index.js`.
- Purpose: Isolates S3-compatible object storage commands/presigning and cryptographic share-code generation.
- Location: `server/src/services/r2.js`, `server/src/utils/shareCode.js`
- Contains: Lazy `S3Client` factory and 6 exported storage functions; `generateShareCode`.
- Depends on: `@aws-sdk/client-s3`, `@aws-sdk/s3-request-presigner`, Node `crypto`.
- Used by: `server/src/api/files.js`, `server/src/api/share.js`.
- Purpose: Manages the PostgreSQL connection pool and declarative database schema.
- Location: `server/src/config/db.js`, `server/src/db/schema.sql`, `server/src/db/migrate.js`
- Contains: `pool` singleton, table DDL, standalone migration script.
- Depends on: `pg`, `dotenv`.
- Used by: `server/src/index.js`, `server/src/api/*.js`.

## Data Flow

### Primary Request Path: Multipart File Upload

### Secondary Flow: Share Code Lookup & Download

### Secondary Flow: Session Authentication

- Client state is strictly local React state (`useState`, `useRef`). Authenticated `user` state lives in `client/src/App.jsx` and is passed down via props to `LoginPage` and `DashboardPage`. `client/src/context/` is an empty directory reserved for future context providers.
- Server state is stored in PostgreSQL (`users`, `files`, `parts`, `transfer_history`, `session`); rate-limit counters use `express-rate-limit`'s default in-memory store.

## Key Abstractions

- `users`: Account credentials (`id`, `email` unique lowercase, `password_hash`, `created_at`).
- `files`: Upload lifecycle & sharing record (`id`, `owner_id`, `name`, `size`, `mime_type`, `storage_key` UUID unique, `upload_id`, `part_size`, `status` [`uploading` | `ready` | `failed` | `revoked`], `share_code` unique, `expires_at`, `idempotency_key`, unique `(owner_id, idempotency_key)`).
- `parts`: Per-chunk manifest (`file_id`, `part_number` composite PK, `size`, `md5`, `etag`) required to assemble multipart uploads and resume interrupted ones.
- `transfer_history`: Append-only audit log (`file_id` `ON DELETE SET NULL`, `user_id` `ON DELETE SET NULL`, `type` [`upload` | `download`], `result` [`success` | `aborted`], `created_at`).
- `session`: `connect-pg-simple` store (`sid`, `sess` JSONB, `expire`).
- Purpose: Abstracts S3-compatible multipart operations (`createMultipartUpload`, `getUploadPartUrl`, `completeMultipartUpload`, `abortMultipartUpload`, `getDownloadUrl`, `deleteObject`) behind a lazily instantiated `S3Client` using `forcePathStyle: true`.
- Pattern: Module-level singleton client initialized on first call after validating all five `B2_*` environment variables. Note: despite the filename `r2.js`, the target provider is Backblaze B2 (`B2_ENDPOINT`, `B2_REGION`, `B2_BUCKET_NAME`, `B2_ACCESS_KEY_ID`, `B2_SECRET_ACCESS_KEY`).
- Purpose: Centralizes `axios` base URL resolution (`import.meta.env.VITE_API_BASE_URL || '/api'`), credential sending, and endpoint helpers.
- Pattern: Named async helper functions that unwrap `res.data` or `res.data.user` / `res.data.files`.

## Entry Points

- Location: `server/src/index.js`
- Triggers: `npm run dev` (`nodemon src/index.js`) or `npm start` (`node src/index.js`).
- Responsibilities: Loads dotenv, enforces presence of `DATABASE_URL` and `SESSION_SECRET` (exits with code `1` if missing), mounts CORS/JSON/session middleware, exposes `GET /api/health`, mounts `/api/auth`, `/api/files`, and `/api/share`, binds error handlers, and calls `app.listen(port)`.
- Location: `server/src/db/migrate.js`
- Triggers: `npm run migrate` (`node src/db/migrate.js`).
- Responsibilities: Reads `server/src/db/schema.sql`, executes it idempotently (`CREATE TABLE IF NOT EXISTS`), and closes the pool.
- Location: `client/index.html` → `client/src/main.jsx` → `client/src/App.jsx`
- Triggers: Vite dev server (`npm run dev`, port `5173`, proxies `/api` to `http://localhost:3000`) or static bundle served from `client/dist/`.
- Responsibilities: Loads Google Fonts (`Inter`, `JetBrains Mono`), applies dark root class (`<html lang="en" class="dark">`), initializes motion/router providers, and renders routes.

## Architectural Constraints

- **Threading:** Node.js single-threaded event loop on the server; browser main thread handles chunk MD5 computation (`SparkMD5.ArrayBuffer.hash`) and canvas animation (`requestAnimationFrame` in `client/src/components/ui/ParticleSphere.jsx`). No web workers or worker threads.
- **Global state:**
- **Circular imports:** None detected. Dependency graph is strictly acyclic on both client and server.
- **Proxy & Cookie alignment:** `app.set('trust proxy', 1)` is enabled in `server/src/index.js`; production cookies default to `Secure: true` and `SameSite: 'none'` (overridable via `COOKIE_SAMESITE`). `POST /api/auth/logout` in `server/src/api/auth.js` duplicates the same cookie flag logic so browsers clear `connect.sid`.
- **Upload & part bounds:** Enforced server-side in `server/src/api/files.js`: file size `1 byte` to `500 MB`, part size `5 MiB` to `100 MiB`, part numbers `1`–`10000`, expiry `1`–`168` hours (7 days).
- **Sequential chunk uploads:** `client/src/utils/upload.js` uploads chunks one at a time in a `for...of` loop (no parallel concurrency pool).
- **CORS requirement on storage bucket:** Direct browser `PUT` requires Backblaze B2 CORS to allow `PUT` from `CLIENT_ORIGIN` and expose the `ETag` response header; otherwise `uploadFile()` throws an explicit error.

## Anti-Patterns

### Duplicated Auth Calls Bypassing API Client

### Nested `PageShell` Motion Wrappers

### Unhandled `size` Prop & Direct DOM Query in Dashboard

### Mismatched Storage Service Naming & Stale Comments

### Unused Imports & Dead Redundant Config

## Error Handling

- **Server startup validation:** `server/src/index.js` exits immediately with code `1` if `DATABASE_URL` or `SESSION_SECRET` is unset. `server/src/services/r2.js` fails lazily on first storage call if any `B2_*` variable is missing.
- **Route-level error handling:** Each async handler in `server/src/api/*.js` wraps DB and S3 operations in `try/catch`, logs via `console.error`, and returns `400`/`401`/`404`/`409`/`410`/`500` with `{ error: '...' }`.
- **Global fallbacks:** `server/src/index.js` terminates unmatched routes with `404 { error: 'Not found' }` and unhandled middleware errors with `500 { error: 'Internal server error' }`.
- **Best-effort cleanup:** In `server/src/api/files.js`, `abortMultipartUpload` and `deleteObject` failures during `/abort` and `DELETE /:id` are caught and ignored/warned so DB status/row cleanup still proceeds.
- **Client abort handling:** `DashboardPage.jsx` uses `AbortController` passed into `uploadFile()`. Caught `AbortError` sets `'Upload cancelled'`; `cancelUpload()` separately invokes `abortUpload(fileId)` via `activeFileIdRef` to clean up server/B2 state.

## Cross-Cutting Concerns

- Cookie session checked via `requireAuth` (`server/src/middleware/auth.js`), applied router-wide via `router.use(requireAuth)` in `server/src/api/files.js`.
- Ownership enforced by scoping every query in `server/src/api/files.js` with `AND owner_id = $2`.
- Password hashing uses `bcryptjs` with cost factor `12` (`server/src/api/auth.js`).
- Public endpoints: `GET /api/health`, `POST /api/auth/register`, `POST /api/auth/login`, `POST /api/auth/logout`, `GET /api/auth/me` (returns `401` if unauthenticated), and `/api/share/*` (rate-limited).

<!-- GSD:architecture-end -->

<!-- GSD:skills-start source:skills/ -->

## Project Skills

No project skills found. Add skills to any of: `.agents/skills/`, `.agents/skills/`, `.cursor/skills/`, `.github/skills/`, or `.codex/skills/` with a `SKILL.md` index file.
<!-- GSD:skills-end -->

<!-- GSD:workflow-start source:GSD defaults -->

## GSD Workflow Enforcement

Before using Edit, Write, or other file-changing tools, start work through a GSD command so planning artifacts and execution context stay in sync.

Use these entry points:
- `/gsd-fast` for a trivial task inline, with no subagents and no PLAN.md
- `/gsd-quick` for small fixes, doc updates, and ad-hoc tasks
- `/gsd-debug` for investigation and bug fixing
- `/gsd-execute-phase` for planned phase work

Do not make direct repo edits outside a GSD workflow unless the user explicitly asks to bypass it.

The text between the `GSD:` start and end marker comments in this file is generated and gets replaced, so project text goes outside them.
<!-- GSD:workflow-end -->

<!-- GSD:profile-start -->

## Developer Profile

> Profile not yet configured. Run `/gsd-profile-user` to generate your developer profile.
> This section is managed by `generate-claude-profile` -- do not edit manually.
<!-- GSD:profile-end -->
