import 'dotenv/config';
import express from 'express';
import session from 'express-session';
import pgSession from 'connect-pg-simple';
import cors from 'cors';

// NOTE: Rate limiters are defined in auth.js; no need to import here.

// Startup checks
if (!process.env.DATABASE_URL) {
  console.error('FATAL: DATABASE_URL environment variable is not set.');
  process.exit(1);
}
if (!process.env.SESSION_SECRET) {
  console.error('FATAL: SESSION_SECRET environment variable is not set.');
  process.exit(1);
}

import { pool } from './config/db.js';
import authRouter from './api/auth.js';
import filesRouter from './api/files.js';
import shareRouter from './api/share.js';

const app = express();
const port = process.env.PORT || 3000;
const isProduction = process.env.NODE_ENV === 'production';
const cookieSameSite = process.env.COOKIE_SAMESITE || (isProduction ? 'none' : 'lax');

// Create a Postgres-backed session store
const pgStoreClass = pgSession(session);
const pgStore = new pgStoreClass({ pool, tableName: 'session' });

app.set('trust proxy', 1);

// CORS: allow the frontend origin and credentials (so cookies work)
app.use(cors({
  origin: process.env.CLIENT_ORIGIN || 'http://localhost:5173',
  credentials: true,
}));

app.use(express.json());

// Session configuration: HttpOnly, Secure (in prod), SameSite=Lax, 7 days
app.use(session({
  store: pgStore,
  secret: process.env.SESSION_SECRET,
  resave: false,
  saveUninitialized: false,
  cookie: {
    httpOnly: true,
    secure: isProduction,
    sameSite: cookieSameSite,
    maxAge: 1000 * 60 * 60 * 24 * 7,
  },
}));

// Health check endpoint
app.get('/api/health', (req, res) => {
  res.json({ status: 'ok' });
});

// Auth routes (register, login, logout). The login route is rate-limited.
app.use('/api/auth', authRouter);

app.use('/api/files', filesRouter);
app.use('/api/share', shareRouter);

// Global 404 handler
app.use((req, res) => {
  res.status(404).json({ error: 'Not found' });
});

// Centralised error handler
app.use((err, req, res, next) => {
  console.error(err);
  res.status(500).json({ error: 'Internal server error' });
});

app.listen(port, () => {
  console.log(`Server listening on port ${port}`);
});

export default app;
