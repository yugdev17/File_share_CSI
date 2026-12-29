import express from 'express';
import bcrypt from 'bcryptjs';
import { loginLimiter } from '../middleware/rateLimit.js';
import { pool } from '../config/db.js';
import { getCookieOptions } from '../config/cookies.js';

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const MIN_PASSWORD_LENGTH = 8;
const MAX_PASSWORD_LENGTH = 128;
const MAX_EMAIL_LENGTH = 254;

function validateCredentials(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return { error: 'Email and password must be strings' };
  }
  const { email, password } = body;
  if (typeof email !== 'string' || typeof password !== 'string') {
    return { error: 'Email and password must be strings' };
  }
  const normalizedEmail = email.trim().toLowerCase();
  if (!normalizedEmail || !password) {
    return { error: 'Email and password are required' };
  }
  return { email: normalizedEmail, password };
}

function regenerateSession(req) {
  return new Promise((resolve, reject) => {
    req.session.regenerate((err) => (err ? reject(err) : resolve()));
  });
}

function saveSession(req) {
  return new Promise((resolve, reject) => {
    req.session.save((err) => (err ? reject(err) : resolve()));
  });
}

export function createAuthRouter({ dbPool = pool } = {}) {
  const router = express.Router();

  // POST /api/auth/register
  router.post('/register', async (req, res) => {
    const validation = validateCredentials(req.body);
    if (validation.error) {
      return res.status(400).json({ error: validation.error });
    }
    const { email: normalizedEmail, password } = validation;

    if (normalizedEmail.length > MAX_EMAIL_LENGTH || !EMAIL_REGEX.test(normalizedEmail)) {
      return res.status(400).json({ error: 'Please enter a valid email address' });
    }
    if (password.length < MIN_PASSWORD_LENGTH) {
      return res.status(400).json({ error: 'Password must be at least 8 characters' });
    }
    if (password.length > MAX_PASSWORD_LENGTH) {
      return res.status(400).json({ error: 'Password must be 128 characters or fewer' });
    }

    try {
      const existing = await dbPool.query('SELECT id FROM users WHERE email = $1', [normalizedEmail]);
      if (existing.rows.length) {
        return res.status(409).json({ error: 'Email already registered' });
      }
      const hash = await bcrypt.hash(password, 12);
      let result;
      try {
        result = await dbPool.query(
          'INSERT INTO users (email, password_hash) VALUES ($1, $2) RETURNING id, email, created_at',
          [normalizedEmail, hash]
        );
      } catch (err) {
        if (err?.code === '23505') {
          return res.status(409).json({ error: 'Email already registered' });
        }
        throw err;
      }
      await regenerateSession(req);
      req.session.userId = result.rows[0].id;
      await saveSession(req);
      res.status(201).json({ user: result.rows[0] });
    } catch (err) {
      console.error('Register error:', err);
      res.status(500).json({ error: 'Registration failed' });
    }
  });

  // POST /api/auth/login — rate limited to 10 per minute per IP
  router.post('/login', loginLimiter, async (req, res) => {
    const validation = validateCredentials(req.body);
    if (validation.error) {
      return res.status(400).json({ error: validation.error });
    }
    const { email: normalizedEmail, password } = validation;

    // Guard against excessively large inputs reaching bcrypt without leaking account info.
    if (password.length > MAX_PASSWORD_LENGTH) {
      return res.status(401).json({ error: 'Invalid credentials' });
    }

    try {
      const result = await dbPool.query(
        'SELECT id, email, password_hash FROM users WHERE email = $1',
        [normalizedEmail]
      );
      if (!result.rows.length) {
        return res.status(401).json({ error: 'Invalid credentials' });
      }
      const user = result.rows[0];
      const valid = await bcrypt.compare(password, user.password_hash);
      if (!valid) {
        return res.status(401).json({ error: 'Invalid credentials' });
      }
      await regenerateSession(req);
      req.session.userId = user.id;
      await saveSession(req);
      res.json({ user: { id: user.id, email: user.email } });
    } catch (err) {
      console.error('Login error:', err);
      res.status(500).json({ error: 'Login failed' });
    }
  });

  // GET /api/auth/me — returns the logged-in user's info
  router.get('/me', async (req, res) => {
    if (!req.session?.userId) {
      return res.status(401).json({ error: 'Not authenticated' });
    }
    try {
      const result = await dbPool.query('SELECT id, email, created_at FROM users WHERE id = $1', [req.session.userId]);
      if (!result.rows.length) {
        return res.status(401).json({ error: 'User not found' });
      }
      res.json({ user: result.rows[0] });
    } catch (err) {
      console.error('Get me error:', err);
      res.status(500).json({ error: 'Failed to load user' });
    }
  });

  // POST /api/auth/logout — destroy the session
  router.post('/logout', async (req, res) => {
    if (!req.session) {
      return res.status(500).json({ error: 'Session not found' });
    }
    req.session.destroy((err) => {
      if (err) {
        console.error('Session destroy error:', err);
        return res.status(500).json({ error: 'Failed to destroy session' });
      }
      res.clearCookie('connect.sid', req.app?.locals?.clearCookieOptions || getCookieOptions({ includeMaxAge: false }));
      res.json({ success: true });
    });
  });

  return router;
}

export default createAuthRouter();
