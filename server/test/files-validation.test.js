import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';

import { PG_INT4_MAX, parsePositiveInt, parseFileId } from '../src/utils/validation.js';
import filesRouter from '../src/api/files.js';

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
    server.closeAllConnections?.();
    server.close((err) => (err ? reject(err) : resolve()));
  });
}

describe('validation helpers', () => {
  it('parsePositiveInt accepts valid safe integers and digit-only strings', () => {
    assert.equal(parsePositiveInt(1), 1);
    assert.equal(parsePositiveInt(42), 42);
    assert.equal(parsePositiveInt('1'), 1);
    assert.equal(parsePositiveInt('  12345  '), 12345);
    assert.equal(parsePositiveInt(5, { min: 5, max: 10 }), 5);
    assert.equal(parsePositiveInt('10', { min: 5, max: 10 }), 10);
    assert.equal(parsePositiveInt(Number.MAX_SAFE_INTEGER), Number.MAX_SAFE_INTEGER);
  });

  it('parsePositiveInt rejects invalid strings, decimals, negatives, bounds, and non-numeric types', () => {
    const invalidValues = [
      '100abc',
      '1.5',
      '1e3',
      '+5',
      '-1',
      '-5',
      '',
      '   ',
      0,
      -1,
      1.5,
      NaN,
      Infinity,
      -Infinity,
      null,
      undefined,
      true,
      false,
      {},
      [],
      [1],
      Number.MAX_SAFE_INTEGER + 1,
    ];

    for (const val of invalidValues) {
      assert.equal(parsePositiveInt(val), null, `Expected null for ${String(val)}`);
    }

    assert.equal(parsePositiveInt(4, { min: 5, max: 10 }), null);
    assert.equal(parsePositiveInt(11, { min: 5, max: 10 }), null);
    assert.equal(parsePositiveInt('4', { min: 5, max: 10 }), null);
    assert.equal(parsePositiveInt('11', { min: 5, max: 10 }), null);
  });

  it('parseFileId enforces PostgreSQL INT4 bounds', () => {
    assert.equal(PG_INT4_MAX, 2147483647);
    assert.equal(parseFileId(1), 1);
    assert.equal(parseFileId('42'), 42);
    assert.equal(parseFileId(PG_INT4_MAX), PG_INT4_MAX);
    assert.equal(parseFileId(String(PG_INT4_MAX)), PG_INT4_MAX);

    const invalidIds = [
      0,
      -5,
      '0',
      '-5',
      ' 1 ',
      'abc',
      '12abc',
      '1.5',
      '',
      '   ',
      PG_INT4_MAX + 1,
      String(PG_INT4_MAX + 1),
      99999999999,
      '99999999999',
      null,
      undefined,
      true,
      {},
      [],
    ];

    for (const id of invalidIds) {
      assert.equal(parseFileId(id), null, `Expected null fileId for ${String(id)}`);
    }
  });
});

describe('files router validation and auth', () => {
  let unauthServer;
  let unauthBaseUrl;
  let authServer;
  let authBaseUrl;

  before(async () => {
    const unauthApp = express();
    unauthApp.use(express.json());
    unauthApp.use((req, res, next) => {
      req.session = {};
      next();
    });
    unauthApp.use('/api/files', filesRouter);
    ({ server: unauthServer, baseUrl: unauthBaseUrl } = await startServer(unauthApp));

    const authApp = express();
    authApp.use(express.json());
    authApp.use((req, res, next) => {
      req.session = { userId: 1 };
      next();
    });
    authApp.use('/api/files', filesRouter);
    ({ server: authServer, baseUrl: authBaseUrl } = await startServer(authApp));
  });

  after(async () => {
    if (unauthServer) await closeServer(unauthServer);
    if (authServer) await closeServer(authServer);
  });

  it('rejects unauthenticated GET /api/files with 401', async () => {
    const res = await fetch(`${unauthBaseUrl}/api/files`);
    assert.equal(res.status, 401);
    assert.deepEqual(await res.json(), { error: 'Authentication required' });
  });

  it('returns 404 for invalid :id on all file routes without 500', async () => {
    const invalidIds = ['abc', '12abc', '0', '-5', '99999999999'];
    const routes = [
      { method: 'GET', suffix: '' },
      { method: 'POST', suffix: '/part-url', body: { partNumber: 1 } },
      {
        method: 'POST',
        suffix: '/parts',
        body: { partNumber: 1, size: 1024, md5: 'd41d8cd98f00b204e9800998ecf8427e', etag: '"etag"' },
      },
      { method: 'POST', suffix: '/complete' },
      { method: 'POST', suffix: '/abort' },
      { method: 'DELETE', suffix: '' },
    ];

    for (const id of invalidIds) {
      for (const route of routes) {
        const res = await fetch(`${authBaseUrl}/api/files/${id}${route.suffix}`, {
          method: route.method,
          headers: route.body ? { 'content-type': 'application/json' } : undefined,
          body: route.body ? JSON.stringify(route.body) : undefined,
        });
        assert.equal(
          res.status,
          404,
          `Expected 404 for ${route.method} /api/files/${id}${route.suffix}, got ${res.status}`
        );
        assert.deepEqual(await res.json(), { error: 'File not found' });
      }
    }
  });

  it('rejects invalid POST /api/files/init payloads with 400 JSON', async () => {
    const valid = {
      name: 'report.pdf',
      size: 1024,
      partSize: 5 * 1024 * 1024,
      expiresInHours: 24,
      mimeType: 'application/pdf',
      idempotencyKey: 'key-123',
    };

    const invalidBodies = [
      [],
      { ...valid, size: 0 },
      { ...valid, size: 500 * 1024 * 1024 + 1 },
      { ...valid, size: '100abc' },
      { ...valid, partSize: '5242880px' },
      { ...valid, partSize: 5 * 1024 * 1024 - 1 },
      { ...valid, expiresInHours: '24h' },
      { ...valid, expiresInHours: 169 },
      { ...valid, mimeType: 123 },
      { ...valid, mimeType: { type: 'text/plain' } },
      { ...valid, name: '' },
      { ...valid, name: '   ' },
      { ...valid, name: 42 },
      { ...valid, name: 'a'.repeat(256) },
      { ...valid, idempotencyKey: '' },
      { ...valid, idempotencyKey: '   ' },
      { ...valid, idempotencyKey: 123 },
      { ...valid, idempotencyKey: 'k'.repeat(129) },
    ];

    for (const body of invalidBodies) {
      const res = await fetch(`${authBaseUrl}/api/files/init`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
      assert.equal(res.status, 400, `Expected 400 for body ${JSON.stringify(body)}, got ${res.status}`);
      const data = await res.json();
      assert.equal(typeof data.error, 'string');
      assert.ok(data.error.length > 0);
    }
  });

  it('rejects invalid POST /api/files/1/part-url payloads with 400 JSON', async () => {
    const invalidBodies = [
      { partNumber: '1abc' },
      { partNumber: 0 },
      { partNumber: 10001 },
      { partNumber: null },
      [],
    ];

    for (const body of invalidBodies) {
      const res = await fetch(`${authBaseUrl}/api/files/1/part-url`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
      assert.equal(res.status, 400, `Expected 400 for body ${JSON.stringify(body)}, got ${res.status}`);
      const data = await res.json();
      assert.equal(typeof data.error, 'string');
      assert.ok(data.error.length > 0);
    }
  });

  it('rejects invalid POST /api/files/1/parts payloads with 400 JSON', async () => {
    const valid = {
      partNumber: 1,
      size: 1024,
      md5: 'd41d8cd98f00b204e9800998ecf8427e',
      etag: '"etag123"',
    };

    const invalidBodies = [
      [],
      { ...valid, partNumber: '1x' },
      { ...valid, partNumber: 0 },
      { ...valid, partNumber: 10001 },
      { ...valid, size: '100kb' },
      { ...valid, size: 0 },
      { ...valid, size: 100 * 1024 * 1024 + 1 },
      { ...valid, md5: 12345 },
      { ...valid, md5: '   ' },
      { ...valid, etag: {} },
      { ...valid, etag: '   ' },
    ];

    for (const body of invalidBodies) {
      const res = await fetch(`${authBaseUrl}/api/files/1/parts`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
      assert.equal(res.status, 400, `Expected 400 for body ${JSON.stringify(body)}, got ${res.status}`);
      const data = await res.json();
      assert.equal(typeof data.error, 'string');
      assert.ok(data.error.length > 0);
    }
  });
});
