---
last_mapped_commit: 1f8c3592e5003b6b6b62f27215c57873a3fb9283
last_mapped_at: 2026-12-28
---
# Codebase Structure

**Analysis Date:** 2026-12-28

## Directory Layout

```text
File_share_CSI/
├── .gitignore                  # Ignores node_modules/, .env, .env.local, dist/, build/, *.log, .vite
├── README.md                   # Empty placeholder README
├── demo-sample.txt             # Empty sample file at repo root
├── client/                     # React + Vite frontend package (ES modules)
│   ├── .env.example            # Example Vite env config (VITE_API_BASE_URL)
│   ├── index.html              # SPA HTML shell, Google Fonts, dark mode class
│   ├── package.json            # Client dependencies and Vite scripts
│   ├── package-lock.json       # Locked client dependency tree
│   ├── postcss.config.cjs      # PostCSS plugins (tailwindcss, autoprefixer)
│   ├── tailwind.config.js      # Tailwind theme mapped to CSS custom properties
│   ├── vite.config.js          # Vite config, `@` -> `./src` alias, `/api` dev proxy
│   ├── dist/                   # Production Vite build output (generated, gitignored)
│   └── src/
│       ├── main.jsx            # React root, MotionConfig, BrowserRouter
│       ├── App.jsx             # Routes, auth bootstrap, logout handler
│       ├── api/
│       │   └── client.js       # Axios instance & REST API helper functions
│       ├── components/
│       │   └── ui/
│       │       ├── GlassCard.jsx         # Translucent animated card container
│       │       ├── MotionPrimitives.jsx  # PageShell & GlowButton components
│       │       ├── ParticleSphere.jsx    # Canvas 3D Fibonacci particle sphere
│       │       └── ShareCodeInput.jsx    # 8-char OTP input with status sphere
│       ├── context/            # Empty directory (reserved for React context)
│       ├── lib/
│       │   └── utils.js        # Tailwind class merge helper (`cn`)
│       ├── pages/
│       │   ├── DashboardPage.jsx   # Authenticated upload & file management view
│       │   ├── LoginPage.jsx       # Login / register view
│       │   └── SharePage.jsx       # Public share-code lookup & download view
│       ├── styles/
│       │   └── app.css         # Tailwind directives, CSS theme vars, ambient backdrop
│       └── utils/
│           └── upload.js       # 5 MiB chunking, MD5 hashing, direct B2 multipart PUT
└── server/                     # Express + PostgreSQL backend package (ES modules)
    ├── .env                    # Present — local environment secrets (never read/commit)
    ├── .env.example            # Example server env vars (DB, session, CORS, B2)
    ├── package.json            # Server dependencies and npm scripts
    ├── package-lock.json       # Locked server dependency tree
    └── src/
        ├── index.js            # Express app bootstrap, middleware, router mounting
        ├── api/
        │   ├── auth.js         # /api/auth routes (register, login, me, logout)
        │   ├── files.js        # /api/files routes (multipart lifecycle, list, delete)
        │   └── share.js        # /api/share routes (code lookup, presigned download)
        ├── config/
        │   └── db.js           # Shared pg.Pool singleton
        ├── db/
        │   ├── migrate.js      # CLI script applying schema.sql to PostgreSQL
        │   └── schema.sql      # Table DDL (users, files, parts, transfer_history, session)
        ├── middleware/
        │   ├── auth.js         # requireAuth session guard
        │   └── rateLimit.js    # loginLimiter & codeLookupLimiter (express-rate-limit)
        ├── services/
        │   └── r2.js           # S3-compatible Backblaze B2 multipart/presign service
        └── utils/
            └── shareCode.js    # Cryptographic 8-character share-code generator
```

## Directory Purposes

**`client/`:**
- Purpose: Self-contained React 18 SPA bundled with Vite 5 and styled with Tailwind CSS 3.
- Contains: Build configs, HTML entry, source modules under `client/src/`, and generated build artifacts in `client/dist/`.
- Key files: `client/package.json`, `client/vite.config.js`, `client/tailwind.config.js`, `client/index.html`.

**`client/src/pages/`:**
- Purpose: Top-level route views mapped directly inside `client/src/App.jsx`.
- Contains: Stateful page components that coordinate API calls, local state, and UI components.
- Key files: `client/src/pages/LoginPage.jsx`, `client/src/pages/DashboardPage.jsx`, `client/src/pages/SharePage.jsx`.

**`client/src/components/ui/`:**
- Purpose: Reusable visual, animated, and form-input UI components shared across pages.
- Contains: Presentational React components using `motion/react`, `lucide-react`, `input-otp`, and HTML5 Canvas.
- Key files: `client/src/components/ui/GlassCard.jsx`, `client/src/components/ui/MotionPrimitives.jsx`, `client/src/components/ui/ParticleSphere.jsx`, `client/src/components/ui/ShareCodeInput.jsx`.

**`client/src/api/`:**
- Purpose: Single HTTP integration module for talking to the Express API.
- Contains: Configured `axios` client (`withCredentials: true`) and named async endpoint wrappers.
- Key files: `client/src/api/client.js`.

**`client/src/utils/`:**
- Purpose: Domain-specific client utilities (file transfer orchestration and formatting).
- Contains: Multipart upload state machine, chunk MD5 calculation (`spark-md5`), and byte formatting.
- Key files: `client/src/utils/upload.js`.

**`client/src/lib/`:**
- Purpose: Generic low-level frontend helpers.
- Contains: `cn()` wrapper combining `clsx` and `tailwind-merge`.
- Key files: `client/src/lib/utils.js`.

**`client/src/styles/`:**
- Purpose: Global styling and CSS custom property design tokens consumed by Tailwind.
- Contains: Tailwind directives, `:root` palette/font/radius variables, dot-grid background, reduced-motion overrides.
- Key files: `client/src/styles/app.css`.

**`client/src/context/`:**
- Purpose: Empty directory reserved for React Context providers (none currently exist).
- Contains: No files.

**`server/`:**
- Purpose: Self-contained Node.js ES-module Express API server.
- Contains: Server manifest, env templates (`.env` exists locally), and source tree under `server/src/`.
- Key files: `server/package.json`, `server/.env.example`.

**`server/src/api/`:**
- Purpose: Express `Router` modules defining REST endpoints grouped by resource.
- Contains: Route handlers with inline validation, parameterized `pg` queries, and response shaping.
- Key files: `server/src/api/auth.js`, `server/src/api/files.js`, `server/src/api/share.js`.

**`server/src/config/`:**
- Purpose: Infrastructure client configuration.
- Contains: PostgreSQL connection pool initialization.
- Key files: `server/src/config/db.js`.

**`server/src/db/`:**
- Purpose: Database schema definition and manual migration runner.
- Contains: Raw SQL DDL and Node script that executes it.
- Key files: `server/src/db/schema.sql`, `server/src/db/migrate.js`.

**`server/src/middleware/`:**
- Purpose: Reusable Express middleware for access control and throttling.
- Contains: Session guard and IP rate limiters.
- Key files: `server/src/middleware/auth.js`, `server/src/middleware/rateLimit.js`.

**`server/src/services/`:**
- Purpose: External service integrations.
- Contains: Backblaze B2 S3-compatible object storage operations (`@aws-sdk/client-s3` + presigner).
- Key files: `server/src/services/r2.js` (named `r2.js`, configured via `B2_*` variables).

**`server/src/utils/`:**
- Purpose: Stateless backend helper functions.
- Contains: Share-code generator.
- Key files: `server/src/utils/shareCode.js`.

## Key File Locations

**Entry Points:**
- `client/index.html`: Browser HTML shell loading `client/src/main.jsx`.
- `client/src/main.jsx`: React root bootstrap (`MotionConfig`, `BrowserRouter`).
- `client/src/App.jsx`: Client route table and session auth gate.
- `server/src/index.js`: Express HTTP server startup and middleware/route wiring.
- `server/src/db/migrate.js`: Standalone database schema migration entrypoint (`npm run migrate`).

**Configuration:**
- `client/vite.config.js`: Path alias (`@` → `client/src`) and `/api` proxy to `http://localhost:3000`.
- `client/tailwind.config.js`: Dark mode (`class`), semantic color tokens, `Inter` / `JetBrains Mono` font families.
- `client/postcss.config.cjs`: PostCSS config (CommonJS `.cjs` inside an ESM package).
- `client/.env.example`: Documents `VITE_API_BASE_URL`.
- `server/.env.example`: Documents `DATABASE_URL`, `SESSION_SECRET`, `CLIENT_ORIGIN`, `B2_*`, `NODE_ENV`, `COOKIE_SAMESITE`, `PORT`.
- `server/.env`: Present locally for runtime configuration (do not read or commit).
- `.gitignore`: Root ignore rules.

**Core Logic:**
- `server/src/api/files.js`: Complete multipart upload API, file listing, and deletion.
- `server/src/api/share.js`: Share-code verification and presigned download generation.
- `server/src/api/auth.js`: User registration, bcrypt authentication, session creation/destruction.
- `server/src/services/r2.js`: Object storage multipart/presign/delete commands for Backblaze B2.
- `server/src/db/schema.sql`: Canonical relational schema.
- `client/src/utils/upload.js`: Client-side chunked upload orchestration with MD5 and `ETag` verification.
- `client/src/api/client.js`: Frontend REST API client functions.

**Testing:**
- Not detected: No test directories, `*.test.*`/`*.spec.*` files, or test runner scripts exist in `client/package.json` or `server/package.json`.

## Naming Conventions

**Files:**
- React pages: `PascalCase` with `Page` suffix (`LoginPage.jsx`, `DashboardPage.jsx`, `SharePage.jsx`).
- React UI components: `PascalCase.jsx` (`GlassCard.jsx`, `MotionPrimitives.jsx`, `ParticleSphere.jsx`, `ShareCodeInput.jsx`).
- Client non-component modules: `camelCase.js` (`client.js`, `upload.js`, `utils.js`).
- Server JS modules: `camelCase.js` (`auth.js`, `files.js`, `share.js`, `db.js`, `rateLimit.js`, `r2.js`, `shareCode.js`, `migrate.js`, `index.js`).
- SQL schema: `snake_case.sql` (`schema.sql`).
- CommonJS config inside ESM client: `.cjs` extension (`postcss.config.cjs`).

**Directories:**
- Lowercase plural/singular nouns: `api`, `components/ui`, `context`, `lib`, `pages`, `styles`, `utils`, `config`, `db`, `middleware`, `services`.

**Imports:**
- Client internal imports use the `@/` path alias (`@/api/client`, `@/components/ui/GlassCard`, `@/lib/utils`, `@/utils/upload`), configured in `client/vite.config.js`.
- Server internal imports use explicit relative paths with `.js` extensions (`../config/db.js`, `../services/r2.js`, `../middleware/auth.js`), required by Node ESM.

**Database:**
- Tables and columns use `snake_case` (`owner_id`, `mime_type`, `storage_key`, `upload_id`, `part_size`, `share_code`, `expires_at`, `idempotency_key`, `transfer_history`, `part_number`, `password_hash`).
- HTTP JSON payloads generally use `camelCase` on request bodies (`mimeType`, `partSize`, `idempotencyKey`, `expiresInHours`, `partNumber`) and return `snake_case` column names from PostgreSQL rows (`mime_type`, `share_code`, `expires_at`, `created_at`, `part_number`).

## Where to Add New Code

**New API Feature / Resource (Server):**
- Route module: `server/src/api/<resource>.js` — export default Express `Router`.
- Register mount path: `server/src/index.js` (`app.use('/api/<resource>', <resource>Router)`).
- Middleware (if auth or rate-limited): import `requireAuth` from `server/src/middleware/auth.js` or add limiter to `server/src/middleware/rateLimit.js`.
- External service wrapper: `server/src/services/<service>.js`.
- Stateless helper: `server/src/utils/<helper>.js`.
- Database table/column changes: update `server/src/db/schema.sql` and run `npm run migrate` from `server/` (note: `schema.sql` uses `CREATE TABLE IF NOT EXISTS`, so altering existing tables requires an explicit migration script).

**New Client Page / Route:**
- Page component: `client/src/pages/<Name>Page.jsx`.
- Route registration: `client/src/App.jsx` inside `<Routes>`.
- Endpoint functions: add named async wrappers to `client/src/api/client.js`.

**New UI Component:**
- Shared primitive/design-system element: `client/src/components/ui/<ComponentName>.jsx` (use `cn()` from `@/lib/utils` and theme color tokens from `client/tailwind.config.js`).
- Feature-specific component (if pages grow): create `client/src/components/<feature>/`.

**New Client Utility / State:**
- Domain logic/helpers: `client/src/utils/<name>.js`.
- Shared low-level helpers: `client/src/lib/<name>.js`.
- App-wide React context (if replacing prop drilling from `App.jsx`): place in `client/src/context/<Name>Context.jsx`.

**Tests (when introduced):**
- Client: co-locate `*.test.jsx` / `*.test.js` or place in `client/src/__tests__/` after adding a test runner (e.g., Vitest) to `client/package.json`.
- Server: co-locate or create `server/src/__tests__/` (or `server/tests/`) and add a `"test"` script to `server/package.json`.

## Special Directories

**`client/dist/`:**
- Purpose: Compiled production bundle emitted by `vite build`.
- Generated: Yes (`npm run build` in `client/`).
- Committed: No (excluded by `dist/` in `.gitignore`).

**`client/node_modules/` & `server/node_modules/`:**
- Purpose: Installed npm dependencies for each standalone package.
- Generated: Yes (`npm install` inside each folder).
- Committed: No (excluded by `node_modules/` in `.gitignore`).

**`.planning/codebase/`:**
- Purpose: Generated codebase mapping docs consumed by GSD planning/execution workflows.
- Generated: Yes (by codebase mapper agents).
- Committed: Yes (orchestrator-managed).

**`.agents/`:**
- Purpose: Local GSD agent definitions, workflows, and skills.
- Generated: Installed tooling directory.
- Committed: Untracked local tooling (`git status`).

---

*Structure analysis: 2026-12-28*
