import 'dotenv/config';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import express from 'express';
import session from 'express-session';
import pgSession from 'connect-pg-simple';
import cors from 'cors';

import { pool } from './config/db.js';
import { getCookieOptions } from './config/cookies.js';
import authRouter, { createAuthRouter } from './api/auth.js';
import filesRouter from './api/files.js';
import shareRouter from './api/share.js';
import historyRouter, { createHistoryRouter } from './api/history.js';
import { startCleanupScheduler } from './services/cleanup.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export function createApp({ sessionStore, sessionSecret, isProduction, clientDistDir, dbPool } = {}) {
  const app = express();
  const isProd = isProduction ?? (process.env.NODE_ENV === 'production');
  const secret = sessionSecret ?? process.env.SESSION_SECRET;

  let store = sessionStore;
  if (!store) {
    const PgStore = pgSession(session);
    store = new PgStore({ pool, tableName: 'session' });
  }

  const cookieOptions = getCookieOptions();
  if (isProduction !== undefined) {
    cookieOptions.secure = isProd || cookieOptions.sameSite === 'none';
  }
  const clearCookieOptions = { ...cookieOptions };
  delete clearCookieOptions.maxAge;
  app.locals.clearCookieOptions = clearCookieOptions;

  app.set('trust proxy', 1);

  // CORS: allow the frontend origin and credentials (so cookies work)
  app.use(cors({
    origin: process.env.CLIENT_ORIGIN || 'http://localhost:5173',
    credentials: true,
  }));

  app.use(express.json());

  // Session configuration: HttpOnly, Secure (in prod), SameSite=Lax by default, 7 days
  app.use(session({
    store,
    secret,
    resave: false,
    saveUninitialized: false,
    cookie: cookieOptions,
  }));

  // Health check endpoint
  app.get('/api/health', (req, res) => {
    res.json({ status: 'ok' });
  });

  // API routes
  app.use('/api/auth', dbPool ? createAuthRouter({ dbPool }) : authRouter);
  app.use('/api/files', filesRouter);
  app.use('/api/share', shareRouter);
  app.use('/api/history', dbPool ? createHistoryRouter({ dbPool }) : historyRouter);

  // Return JSON 404 for unknown API routes before SPA fallback
  app.use('/api', (req, res) => {
    res.status(404).json({ error: 'Not found' });
  });

  // Serve built frontend same-origin in production
  if (isProd) {
    const distDir = path.resolve(clientDistDir || path.resolve(__dirname, '../../client/dist'));
    const indexPath = path.join(distDir, 'index.html');
    if (fs.existsSync(indexPath)) {
      app.use(express.static(distDir));
      app.get('*', (req, res) => {
        res.sendFile(indexPath);
      });
    } else {
      console.warn('client/dist/index.html not found; skipping static frontend serving.');
    }
  }

  // Global 404 handler
  app.use((req, res) => {
    res.status(404).json({ error: 'Not found' });
  });

  // Centralised error handler
  app.use((err, req, res, next) => {
    if (err?.type === 'entity.parse.failed' || (err instanceof SyntaxError && err.status === 400 && 'body' in err)) {
      return res.status(400).json({ error: 'Invalid JSON request body' });
    }
    if (err?.type === 'entity.too.large' || err?.status === 413) {
      return res.status(413).json({ error: 'Request body too large' });
    }
    console.error(err);
    res.status(500).json({ error: 'Internal server error' });
  });

  return app;
}

const isMain = Boolean(process.argv[1] && path.resolve(process.argv[1]) === __filename);
let app = null;

if (isMain) {
  if (!process.env.DATABASE_URL) {
    console.error('FATAL: DATABASE_URL environment variable is not set.');
    process.exit(1);
  }
  if (!process.env.SESSION_SECRET) {
    console.error('FATAL: SESSION_SECRET environment variable is not set.');
    process.exit(1);
  }

  const port = process.env.PORT || 3000;
  app = createApp();
  const cleanup = startCleanupScheduler();
  const server = app.listen(port, () => {
    console.log(`Server listening on port ${port}`);
  });

  let shuttingDown = false;
  const shutdown = () => {
    if (shuttingDown) return;
    shuttingDown = true;
    cleanup.stop();
    server.close(() => {
      process.exit(0);
    });
  };
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
}

export default app;
