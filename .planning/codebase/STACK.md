---
last_mapped_commit: 1f8c3592e5003b6b6b62f27215c57873a3fb9283
last_mapped_at: 2026-12-28
---
# Technology Stack

**Analysis Date:** 2026-12-28

## Languages

**Primary:**
- JavaScript (ES Modules, `"type": "module"`) - Used across both frontend (`client/package.json`) and backend (`server/package.json`); React JSX syntax is used in `client/src/**/*.jsx`.

**Secondary:**
- SQL (PostgreSQL DDL/DML) - Database schema in `server/src/db/schema.sql` and parameterized queries via `pg` in `server/src/api/*.js`.
- CSS (Tailwind CSS directives + CSS custom properties) - Styling in `client/src/styles/app.css`.
- HTML5 - Single-page app shell in `client/index.html`.
- CommonJS - Used solely for `client/postcss.config.cjs`.

**Type Checking:**
- None configured. No `tsconfig.json`, TypeScript compiler, or JSDoc type checking is present.

## Runtime

**Environment:**
- Node.js `v26.15.1` (observed in dev environment; no `.nvmrc` or `engines` field declared in either `package.json`).
- Browser runtime with ES modules, HTML5 Canvas 2D API (`client/src/components/ui/ParticleSphere.jsx`), Fetch API (`client/src/utils/upload.js`), Clipboard API (`client/src/pages/DashboardPage.jsx`, `client/src/pages/SharePage.jsx`), and `crypto.randomUUID()` (`client/src/utils/upload.js`).

**Package Manager:**
- npm `12.2.3` (separate package roots in `client/` and `server/`; no root `package.json` or workspace config).
- Lockfiles: present for both apps (`client/package-lock.json` and `server/package-lock.json`).

## Frameworks

**Core:**
- Express `^4.18.2` (locked `4.22.3`) - Backend HTTP server and REST API routing (`server/src/index.js`, `server/src/api/auth.js`, `server/src/api/files.js`, `server/src/api/share.js`).
- React `^18.3.1` (locked `18.3.1`) / React DOM `^18.3.1` (locked `18.3.1`) - Frontend UI framework (`client/src/main.jsx`, `client/src/App.jsx`).
- React Router DOM `^6.8.0` (locked `6.30.6`) - Client-side routing for `/login`, `/logout`, `/share`, `/s/:code`, and `/` (`client/src/App.jsx`).
- Tailwind CSS `^3.4.19` (locked `3.4.19`) - Utility-first CSS styling with CSS-variable color tokens and class-based dark mode (`client/tailwind.config.js`, `client/src/styles/app.css`).

**Testing:**
- Not detected. Neither `client/package.json` nor `server/package.json` defines test scripts or testing dependencies.

**Build/Dev:**
- Vite `^5.0.0` (locked `5.4.21`) - Frontend dev server (port `5173` with `/api` proxy to `http://localhost:3000`) and production bundler outputting to `client/dist/` (`client/vite.config.js`).
- `@vitejs/plugin-react` `^4.5.0` (locked `4.7.0`) - React Fast Refresh and JSX transformation (`client/vite.config.js`).
- PostCSS `^8.5.35` (locked `8.5.35`) & Autoprefixer `^10.7.1` (locked `10.7.1`) - CSS processing pipeline (`client/postcss.config.cjs`).
- nodemon `^3.0.2` (locked `3.1.14`) - Backend auto-reload during development (`server/package.json` `"dev"` script).
- `allowScripts` in `client/package.json` explicitly allows `esbuild@0.21.5`.

## Key Dependencies

**Critical (Backend — `server/package.json`):**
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

**Critical (Frontend — `client/package.json`):**
- `axios` `^1.7.2` (locked `1.23.0`) - Credentialed HTTP client for backend API calls (`client/src/api/client.js`, `client/src/App.jsx`).
- `spark-md5` `^3.0.2` (locked `3.0.2`) - Client-side MD5 hashing of 5 MiB upload chunks via `SparkMD5.ArrayBuffer.hash` (`client/src/utils/upload.js`).
- `motion` `^15.0.3` (locked `15.0.3`) - Animations and route/state transitions via `motion/react` (`client/src/main.jsx`, `client/src/App.jsx`, `client/src/components/ui/MotionPrimitives.jsx`, `client/src/components/ui/GlassCard.jsx`, `client/src/components/ui/ShareCodeInput.jsx`).
- `input-otp` `^1.5.0` (locked `1.5.0`) - 8-character alphanumeric share code OTP input (`client/src/components/ui/ShareCodeInput.jsx`).
- `lucide-react` `^1.96.0` (locked `1.96.0`) - SVG icon library across pages and UI components.
- `clsx` `^2.1.1` (locked `2.1.1`) & `tailwind-merge` `^3.7.3` (locked `3.7.3`) - Combined into the `cn()` className helper (`client/src/lib/utils.js`).

**Built-in Node.js Modules Used:**
- `crypto` (`randomBytes`) - Unambiguous share code generation (`server/src/utils/shareCode.js`).
- `fs`, `path`, `url` (`fileURLToPath`) - Reading `server/src/db/schema.sql` in `server/src/db/migrate.js`.

**Infrastructure:**
- No ORM, queue, cache, or logger library is used. SQL is raw parameterized queries through `pg.Pool`, and logging uses `console.log`/`console.warn`/`console.error`.
- No linter or formatter (ESLint, Prettier, Biome) is configured in either package.

## Configuration

**Environment:**
- Backend loads environment variables from `server/.env` via `dotenv/config` (`server/src/index.js`) and `dotenv.config()` (`server/src/config/db.js`, `server/src/db/migrate.js`). Template: `server/.env.example`. `server/.env` file is present (contains environment configuration — contents not read).
- Frontend reads `VITE_API_BASE_URL` at build/dev time via `import.meta.env.VITE_API_BASE_URL`, falling back to `'/api'` (`client/src/api/client.js`, `client/src/App.jsx`). Template: `client/.env.example`. No `client/.env` file is currently present.
- `.gitignore` excludes `node_modules/`, `.env`, `.env.local`, `dist/`, `build/`, `*.log`, and `.vite`.

**Build:**
- `client/vite.config.js` - Defines `@` alias resolving to `client/src/`, dev server port `5173`, and `/api` proxy to `http://localhost:3000`.
- `client/tailwind.config.js` - Configures `darkMode: 'class'`, content globs (`./index.html`, `./src/**/*.{js,jsx,ts,tsx}`), CSS-variable color tokens, and `Inter` / `JetBrains Mono` font families.
- `client/postcss.config.cjs` - Registers `tailwindcss` and `autoprefixer`.
- `client/package.json` scripts:
  - `npm run dev` (`vite`)
  - `npm run build` (`vite build`)
  - `npm run preview` (`vite preview`)
- `server/package.json` scripts:
  - `npm run dev` (`nodemon src/index.js`)
  - `npm run start` (`node src/index.js`)
  - `npm run migrate` (`node src/db/migrate.js`)

## Platform Requirements

**Development:**
- Node.js (supporting ES modules and `crypto.randomUUID()`), npm, a reachable PostgreSQL database (`DATABASE_URL`), and a Backblaze B2 S3-compatible bucket with CORS configured to allow browser `PUT` requests and expose the `ETag` response header (`client/src/utils/upload.js`).
- Run `npm run migrate` in `server/` before starting the API server to apply `server/src/db/schema.sql`.
- Run `server` on port `3000` (default) and `client` on port `5173` (default).

**Production:**
- No deployment config (`Dockerfile`, `docker-compose.yml`, `vercel.json`, `render.yaml`, or CI workflows) is present in the repository.
- Backend requires `NODE_ENV=production` (enables `Secure` session cookies and defaults `COOKIE_SAMESITE` to `'none'`), `trust proxy` is set to `1` (`server/src/index.js`) for reverse-proxy hosting, and `CLIENT_ORIGIN` must match the deployed frontend origin.
- Frontend builds to static assets in `client/dist/` via `npm run build`; `VITE_API_BASE_URL` should point to the deployed backend `/api` URL if hosted on a different origin.

---

*Stack analysis: 2026-12-28*
