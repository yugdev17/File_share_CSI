import { describe, it, before, after, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import express from 'express';
import session from 'express-session';
import bcrypt from 'bcryptjs';

import { getCookieOptions } from '../src/config/cookies.js';
import { codeLookupLimiter } from '../src/middleware/rateLimit.js';
import { createApp } from '../src/index.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const SERVER_ENTRY = path.resolve(__dirname, '../src/index.js');

function startServer(app) {
  return new Promise((resolve, reject) => {
    const server = app.listen(0, '127.0.0.1', () => {
      const address = server.address();
      resolve({
        server,
        baseUrl: `http://127.0.0.1:${address.port}`,
      });
    });
    server.on('error', reject);
  });
}

function closeServer(server) {
  return new Promise((resolve, reject) => {
    server.close((err) => (err ? reject(err) : resolve()));
  });
}

describe('getCookieOptions', () => {
  const originalNodeEnv = process.env.NODE_ENV;
  const originalSameSite = process.env.COOKIE_SAMESITE;

  afterEach(() => {
    if (originalNodeEnv === undefined) {
      delete process.env.NODE_ENV;
    } else {
      process.env.NODE_ENV = originalNodeEnv;
    }
    if (originalSameSite === undefined) {
      delete process.env.COOKIE_SAMESITE;
    } else {
      process.env.COOKIE_SAMESITE = originalSameSite;
    }
  });

  it('defaults to httpOnly, non-secure, SameSite=lax in development', () => {
    process.env.NODE_ENV = 'development';
    delete process.env.COOKIE_SAMESITE;
    assert.deepEqual(getCookieOptions(), {
      httpOnly: true,
      secure: false,
      sameSite: 'lax',
      maxAge: 1000 * 60 * 60 * 24 * 7,
    });
  });

  it('defaults to httpOnly, secure, SameSite=lax in production', () => {
    process.env.NODE_ENV = 'production';
    delete process.env.COOKIE_SAMESITE;
    assert.deepEqual(getCookieOptions(), {
      httpOnly: true,
      secure: true,
      sameSite: 'lax',
      maxAge: 1000 * 60 * 60 * 24 * 7,
    });
  });

  it('forces secure=true when COOKIE_SAMESITE=none even outside production', () => {
    process.env.NODE_ENV = 'development';
    process.env.COOKIE_SAMESITE = '  NONE ';
    assert.deepEqual(getCookieOptions(), {
      httpOnly: true,
      secure: true,
      sameSite: 'none',
      maxAge: 1000 * 60 * 60 * 24 * 7,
    });
  });

  it('accepts COOKIE_SAMESITE=strict and normalizes casing', () => {
    process.env.NODE_ENV = 'development';
    process.env.COOKIE_SAMESITE = 'STRICT';
    assert.deepEqual(getCookieOptions(), {
      httpOnly: true,
      secure: false,
      sameSite: 'strict',
      maxAge: 1000 * 60 * 60 * 24 * 7,
    });
  });

  it('falls back to lax for invalid COOKIE_SAMESITE values', () => {
    process.env.NODE_ENV = 'production';
    process.env.COOKIE_SAMESITE = 'invalid-value';
    assert.deepEqual(getCookieOptions(), {
      httpOnly: true,
      secure: true,
      sameSite: 'lax',
      maxAge: 1000 * 60 * 60 * 24 * 7,
    });
  });

  it('omits maxAge when includeMaxAge is false', () => {
    process.env.NODE_ENV = 'production';
    delete process.env.COOKIE_SAMESITE;
    const opts = getCookieOptions({ includeMaxAge: false });
    assert.deepEqual(opts, {
      httpOnly: true,
      secure: true,
      sameSite: 'lax',
    });
    assert.equal('maxAge' in opts, false);
  });
});

describe('auth validation, error handling, and rate limits', () => {
  let server;
  let baseUrl;
  let ipCounter = 1;

  const nextIp = () => `10.0.0.${ipCounter++}`;

  before(async () => {
    const app = createApp({
      sessionStore: new session.MemoryStore(),
      sessionSecret: 'test-secret',
      isProduction: false,
    });
    ({ server, baseUrl } = await startServer(app));
  });

  after(async () => {
    if (server) {
      await closeServer(server);
    }
  });

  it('rejects non-string and malformed payloads on /api/auth/register with 400 JSON', async () => {
    const invalidBodies = [
      { email: 123, password: 'validpassword' },
      { email: null, password: 'validpassword' },
      { email: {}, password: 'validpassword' },
      { email: 'user@example.com', password: 123 },
      { email: 'user@example.com', password: [] },
      [1, 2, 3],
      { email: '   ', password: 'validpassword' },
      { email: 'user@example.com', password: '' },
      { email: 'not-an-email', password: 'validpassword' },
      { email: `${'a'.repeat(250)}@b.com`, password: 'validpassword' },
      { email: 'user@example.com', password: 'short' },
      { email: 'user@example.com', password: 'a'.repeat(129) },
    ];

    for (const body of invalidBodies) {
      const res = await fetch(`${baseUrl}/api/auth/register`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-forwarded-for': nextIp(),
        },
        body: JSON.stringify(body),
      });
      assert.equal(res.status, 400, `Expected 400 for body ${JSON.stringify(body)}`);
      const data = await res.json();
      assert.equal(typeof data.error, 'string');
      assert.ok(data.error.length > 0);
    }
  });

  it('rejects non-string, empty, and overlong payloads on /api/auth/login without 500', async () => {
    const badRequestBodies = [
      { email: 123, password: 'validpassword' },
      { email: null, password: 'validpassword' },
      { email: {}, password: 'validpassword' },
      { email: 'user@example.com', password: 123 },
      { email: 'user@example.com', password: [] },
      [1, 2, 3],
      { email: '   ', password: 'validpassword' },
      { email: 'user@example.com', password: '' },
    ];

    for (const body of badRequestBodies) {
      const res = await fetch(`${baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-forwarded-for': nextIp(),
        },
        body: JSON.stringify(body),
      });
      assert.equal(res.status, 400, `Expected 400 for body ${JSON.stringify(body)}`);
      const data = await res.json();
      assert.equal(typeof data.error, 'string');
      assert.ok(data.error.length > 0);
    }

    const overlongRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-forwarded-for': nextIp(),
      },
      body: JSON.stringify({ email: 'user@example.com', password: 'a'.repeat(129) }),
    });
    assert.equal(overlongRes.status, 401);
    assert.deepEqual(await overlongRes.json(), { error: 'Invalid credentials' });
  });

  it('returns 400 JSON for malformed JSON request bodies', async () => {
    const res = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-forwarded-for': nextIp(),
      },
      body: '{"email": "broken",',
    });
    assert.equal(res.status, 400);
    assert.deepEqual(await res.json(), { error: 'Invalid JSON request body' });
  });

  it('rate-limits /api/auth/login after 10 requests per IP with 429 JSON', async () => {
    const ip = '10.1.0.1';
    for (let i = 0; i < 10; i++) {
      const res = await fetch(`${baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-forwarded-for': ip,
        },
        body: JSON.stringify({ email: 123, password: 456 }),
      });
      assert.equal(res.status, 400, `Request ${i + 1} should pass limiter`);
    }

    const limitedRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-forwarded-for': ip,
      },
      body: JSON.stringify({ email: 123, password: 456 }),
    });
    assert.equal(limitedRes.status, 429);
    assert.match(limitedRes.headers.get('content-type') || '', /application\/json/);
    assert.ok(limitedRes.headers.get('ratelimit-limit'));
    assert.equal(limitedRes.headers.get('x-ratelimit-limit'), null);
    assert.deepEqual(await limitedRes.json(), {
      error: 'Too many login attempts. Try again in a minute.',
    });
  });

  it('rate-limits codeLookupLimiter after 10 requests per IP with 429 JSON', async () => {
    const limiterApp = express();
    limiterApp.set('trust proxy', 1);
    limiterApp.get('/lookup', codeLookupLimiter, (req, res) => {
      res.json({ ok: true });
    });

    const { server: limServer, baseUrl: limUrl } = await startServer(limiterApp);
    try {
      const ip = '10.2.0.1';
      for (let i = 0; i < 10; i++) {
        const res = await fetch(`${limUrl}/lookup`, {
          headers: { 'x-forwarded-for': ip },
        });
        assert.equal(res.status, 200, `Request ${i + 1} should pass limiter`);
      }

      const limitedRes = await fetch(`${limUrl}/lookup`, {
        headers: { 'x-forwarded-for': ip },
      });
      assert.equal(limitedRes.status, 429);
      assert.match(limitedRes.headers.get('content-type') || '', /application\/json/);
      assert.ok(limitedRes.headers.get('ratelimit-limit'));
      assert.equal(limitedRes.headers.get('x-ratelimit-limit'), null);
      assert.deepEqual(await limitedRes.json(), {
        error: 'Too many code lookups. Try again in a minute.',
      });
    } finally {
      await closeServer(limServer);
    }
  });
});

describe('production same-origin static serving', () => {
  let tempDir;
  let server;
  let baseUrl;
  const htmlContent = '<!doctype html><html><body>File Share SPA</body></html>';

  before(async () => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'csi-dist-'));
    fs.writeFileSync(path.join(tempDir, 'index.html'), htmlContent, 'utf8');

    const app = createApp({
      sessionStore: new session.MemoryStore(),
      sessionSecret: 'test-secret',
      isProduction: true,
      clientDistDir: tempDir,
    });
    ({ server, baseUrl } = await startServer(app));
  });

  after(async () => {
    if (server) {
      await closeServer(server);
    }
    if (tempDir) {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it('serves index.html for / and SPA routes like /s/ABCD2345', async () => {
    const rootRes = await fetch(`${baseUrl}/`);
    assert.equal(rootRes.status, 200);
    assert.match(rootRes.headers.get('content-type') || '', /text\/html/);
    assert.equal(await rootRes.text(), htmlContent);

    const spaRes = await fetch(`${baseUrl}/s/ABCD2345`);
    assert.equal(spaRes.status, 200);
    assert.match(spaRes.headers.get('content-type') || '', /text\/html/);
    assert.equal(await spaRes.text(), htmlContent);
  });

  it('returns 404 JSON for unknown /api routes instead of index.html', async () => {
    const res = await fetch(`${baseUrl}/api/nonexistent`);
    assert.equal(res.status, 404);
    assert.match(res.headers.get('content-type') || '', /application\/json/);
    assert.deepEqual(await res.json(), { error: 'Not found' });
  });

  it('serves /api/health as JSON', async () => {
    const res = await fetch(`${baseUrl}/api/health`);
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { status: 'ok' });
  });
});

describe('direct startup environment validation', () => {
  it('exits 1 when DATABASE_URL is missing', () => {
    const result = spawnSync(process.execPath, [SERVER_ENTRY], {
      cwd: os.tmpdir(),
      env: { PATH: process.env.PATH || '' },
      encoding: 'utf8',
    });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /FATAL: DATABASE_URL/);
  });

  it('exits 1 when SESSION_SECRET is missing', () => {
    const result = spawnSync(process.execPath, [SERVER_ENTRY], {
      cwd: os.tmpdir(),
      env: {
        PATH: process.env.PATH || '',
        DATABASE_URL: 'postgres://unused:unused@127.0.0.1:5432/unused',
      },
      encoding: 'utf8',
    });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /FATAL: SESSION_SECRET/);
  });
});

function createMockAuthPool(initialUsers = []) {
  const usersByEmail = new Map();
  const usersById = new Map();
  let nextId = 1;
  let forceInsertRaceEmail = null;

  for (const user of initialUsers) {
    const record = {
      id: user.id ?? `user-${nextId++}`,
      email: user.email,
      password_hash: user.password_hash,
      created_at: user.created_at ?? new Date().toISOString(),
    };
    usersByEmail.set(record.email, record);
    usersById.set(record.id, record);
  }

  return {
    setForceInsertRaceEmail(email) {
      forceInsertRaceEmail = email;
    },
    async query(sql, params = []) {
      const normalized = sql.replace(/\s+/g, ' ').trim();

      if (normalized === 'SELECT id FROM users WHERE email = $1') {
        const email = params[0];
        if (forceInsertRaceEmail === email) {
          return { rows: [] };
        }
        const existing = usersByEmail.get(email);
        return { rows: existing ? [{ id: existing.id }] : [] };
      }

      if (
        normalized ===
        'INSERT INTO users (email, password_hash) VALUES ($1, $2) RETURNING id, email, created_at'
      ) {
        const [email, passwordHash] = params;
        if (usersByEmail.has(email) || forceInsertRaceEmail === email) {
          const dupErr = new Error('duplicate key value violates unique constraint');
          dupErr.code = '23505';
          throw dupErr;
        }
        const record = {
          id: `user-${nextId++}`,
          email,
          password_hash: passwordHash,
          created_at: new Date().toISOString(),
        };
        usersByEmail.set(email, record);
        usersById.set(record.id, record);
        return {
          rows: [{ id: record.id, email: record.email, created_at: record.created_at }],
        };
      }

      if (normalized === 'SELECT id, email, password_hash FROM users WHERE email = $1') {
        const user = usersByEmail.get(params[0]);
        return {
          rows: user
            ? [{ id: user.id, email: user.email, password_hash: user.password_hash }]
            : [],
        };
      }

      if (normalized === 'SELECT id, email, created_at FROM users WHERE id = $1') {
        const user = usersById.get(params[0]);
        return {
          rows: user
            ? [{ id: user.id, email: user.email, created_at: user.created_at }]
            : [],
        };
      }

      throw new Error(`Unexpected SQL query in mock auth pool: ${normalized}`);
    },
  };
}

function extractSessionCookie(res) {
  const setCookie = res.headers.get('set-cookie');
  if (!setCookie) return null;
  return setCookie.split(';')[0];
}

describe('auth session lifecycle and regeneration safety', () => {
  let server;
  let baseUrl;
  let mockPool;
  let ipCounter = 1;

  const nextIp = () => `10.9.0.${ipCounter++}`;
  const userBEmail = 'user-b@example.com';
  const userBPassword = 'PasswordB123!';

  before(async () => {
    const userBHash = await bcrypt.hash(userBPassword, 4);
    mockPool = createMockAuthPool([
      {
        id: 'user-b-id',
        email: userBEmail,
        password_hash: userBHash,
      },
    ]);

    const app = createApp({
      sessionStore: new session.MemoryStore(),
      sessionSecret: 'test-secret',
      isProduction: false,
      dbPool: mockPool,
    });
    ({ server, baseUrl } = await startServer(app));
  });

  after(async () => {
    if (server) {
      await closeServer(server);
    }
  });

  afterEach(() => {
    mockPool.setForceInsertRaceEmail(null);
  });

  it('registers User A, invalidates User A on logout, and isolates User B login session', async () => {
    const registerRes = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-forwarded-for': nextIp(),
      },
      body: JSON.stringify({ email: 'user-a@example.com', password: 'PasswordA123!' }),
    });
    assert.equal(registerRes.status, 201);
    const registerData = await registerRes.json();
    assert.equal(registerData.user.email, 'user-a@example.com');
    const userACookie = extractSessionCookie(registerRes);
    assert.ok(userACookie, 'Expected session cookie from register');

    const meARes = await fetch(`${baseUrl}/api/auth/me`, {
      headers: { cookie: userACookie },
    });
    assert.equal(meARes.status, 200);
    const meAData = await meARes.json();
    assert.equal(meAData.user.id, registerData.user.id);
    assert.equal(meAData.user.email, 'user-a@example.com');

    const logoutRes = await fetch(`${baseUrl}/api/auth/logout`, {
      method: 'POST',
      headers: { cookie: userACookie },
    });
    assert.equal(logoutRes.status, 200);
    assert.deepEqual(await logoutRes.json(), { success: true });

    const meAfterLogoutRes = await fetch(`${baseUrl}/api/auth/me`, {
      headers: { cookie: userACookie },
    });
    assert.equal(meAfterLogoutRes.status, 401);

    const loginBRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-forwarded-for': nextIp(),
      },
      body: JSON.stringify({ email: userBEmail, password: userBPassword }),
    });
    assert.equal(loginBRes.status, 200);
    const loginBData = await loginBRes.json();
    assert.equal(loginBData.user.id, 'user-b-id');
    assert.equal(loginBData.user.email, userBEmail);
    const userBCookie = extractSessionCookie(loginBRes);
    assert.ok(userBCookie, 'Expected session cookie from login');
    assert.notEqual(userBCookie, userACookie);

    const meBRes = await fetch(`${baseUrl}/api/auth/me`, {
      headers: { cookie: userBCookie },
    });
    assert.equal(meBRes.status, 200);
    const meBData = await meBRes.json();
    assert.equal(meBData.user.id, 'user-b-id');
    assert.equal(meBData.user.email, userBEmail);

    const staleMeARes = await fetch(`${baseUrl}/api/auth/me`, {
      headers: { cookie: userACookie },
    });
    assert.equal(staleMeARes.status, 401);
  });

  it('preserves existing session when duplicate registration returns 409 (including 23505 race)', async () => {
    const email = 'user-a-dup@example.com';
    const registerRes = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-forwarded-for': nextIp(),
      },
      body: JSON.stringify({ email, password: 'PasswordA123!' }),
    });
    assert.equal(registerRes.status, 201);
    const { user: userA } = await registerRes.json();
    const userACookie = extractSessionCookie(registerRes);
    assert.ok(userACookie);

    // Duplicate detected by SELECT before INSERT
    const dupRes = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        cookie: userACookie,
        'x-forwarded-for': nextIp(),
      },
      body: JSON.stringify({ email, password: 'AnotherPassword123!' }),
    });
    assert.equal(dupRes.status, 409);
    assert.deepEqual(await dupRes.json(), { error: 'Email already registered' });

    const meAfterDup = await fetch(`${baseUrl}/api/auth/me`, {
      headers: { cookie: userACookie },
    });
    assert.equal(meAfterDup.status, 200);
    const meAfterDupData = await meAfterDup.json();
    assert.equal(meAfterDupData.user.id, userA.id);
    assert.equal(meAfterDupData.user.email, userA.email);

    // Simulate race: SELECT returns empty, INSERT throws 23505
    mockPool.setForceInsertRaceEmail(email);
    const raceRes = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        cookie: userACookie,
        'x-forwarded-for': nextIp(),
      },
      body: JSON.stringify({ email, password: 'AnotherPassword123!' }),
    });
    assert.equal(raceRes.status, 409);
    assert.deepEqual(await raceRes.json(), { error: 'Email already registered' });

    const meAfterRace = await fetch(`${baseUrl}/api/auth/me`, {
      headers: { cookie: userACookie },
    });
    assert.equal(meAfterRace.status, 200);
    const meAfterRaceData = await meAfterRace.json();
    assert.equal(meAfterRaceData.user.id, userA.id);
    assert.equal(meAfterRaceData.user.email, userA.email);
  });

  it('rotates session when switching directly from User A to User B without logout and preserves User A on failed login', async () => {
    const email = 'user-a-direct@example.com';
    const registerRes = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-forwarded-for': nextIp(),
      },
      body: JSON.stringify({ email, password: 'PasswordA123!' }),
    });
    assert.equal(registerRes.status, 201);
    const { user: userA } = await registerRes.json();
    const userACookie = extractSessionCookie(registerRes);
    assert.ok(userACookie);

    // Failed login (401) while holding User A's cookie must preserve User A's session
    const failedLoginRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        cookie: userACookie,
        'x-forwarded-for': nextIp(),
      },
      body: JSON.stringify({ email: userBEmail, password: 'WrongPassword123!' }),
    });
    assert.equal(failedLoginRes.status, 401);
    assert.deepEqual(await failedLoginRes.json(), { error: 'Invalid credentials' });

    const meAfterFailedLogin = await fetch(`${baseUrl}/api/auth/me`, {
      headers: { cookie: userACookie },
    });
    assert.equal(meAfterFailedLogin.status, 200);
    const meAfterFailedData = await meAfterFailedLogin.json();
    assert.equal(meAfterFailedData.user.id, userA.id);
    assert.equal(meAfterFailedData.user.email, userA.email);

    // Direct login as User B while holding User A's cookie (no /logout)
    const switchLoginRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        cookie: userACookie,
        'x-forwarded-for': nextIp(),
      },
      body: JSON.stringify({ email: userBEmail, password: userBPassword }),
    });
    assert.equal(switchLoginRes.status, 200);
    const switchLoginData = await switchLoginRes.json();
    assert.equal(switchLoginData.user.id, 'user-b-id');
    assert.equal(switchLoginData.user.email, userBEmail);
    const userBCookie = extractSessionCookie(switchLoginRes);
    assert.ok(userBCookie);
    assert.notEqual(userBCookie, userACookie);

    // User B's new session works
    const meBRes = await fetch(`${baseUrl}/api/auth/me`, {
      headers: { cookie: userBCookie },
    });
    assert.equal(meBRes.status, 200);
    const meBData = await meBRes.json();
    assert.equal(meBData.user.id, 'user-b-id');
    assert.equal(meBData.user.email, userBEmail);

    // User A's old cookie is immediately invalidated
    const oldMeARes = await fetch(`${baseUrl}/api/auth/me`, {
      headers: { cookie: userACookie },
    });
    assert.equal(oldMeARes.status, 401);
  });
});
