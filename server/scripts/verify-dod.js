import crypto from 'node:crypto';

const PART_SIZE_BYTES = 8 * 1024 * 1024;
const DEFAULT_USER_A_BYTES = 17 * 1024 * 1024; // 3 parts (8 + 8 + 1 MiB)
const FULL_USER_A_BYTES = 500 * 1024 * 1024;   // 63 parts
const USER_B_BYTES = 1 * 1024 * 1024;          // 1 part
const SHARE_UNAVAILABLE_ERROR = 'Share code is invalid or no longer available';
const SHARE_CODE_RE = /^[23456789ABCDEFGHJKMNPQRSTUVWXYZ]{8}$/;

function parseArgs(argv) {
  let full500mb = false;
  let baseUrl = 'http://localhost:3000';

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--full-500mb') {
      full500mb = true;
    } else if (arg === '--base-url') {
      const next = argv[i + 1];
      if (!next || next.startsWith('-')) {
        throw new Error('Missing value for --base-url');
      }
      baseUrl = next.trim();
      if (!baseUrl) {
        throw new Error('Missing value for --base-url');
      }
      i += 1;
    } else if (arg.startsWith('--base-url=')) {
      baseUrl = arg.slice('--base-url='.length).trim();
      if (!baseUrl) {
        throw new Error('Missing value for --base-url');
      }
    } else if (arg === '--help' || arg === '-h') {
      console.log('Usage: node scripts/verify-dod.js [--full-500mb] [--base-url http://localhost:3000]');
      process.exit(0);
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }

  let parsed;
  try {
    parsed = new URL(baseUrl);
  } catch {
    throw new Error(`Invalid --base-url value: ${baseUrl}`);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`Unsupported --base-url protocol (${parsed.protocol}); expected http: or https:`);
  }

  return {
    full500mb,
    baseUrl: `${parsed.origin}${parsed.pathname}`.replace(/\/+$/, ''),
  };
}

function safeUrlPath(rawUrl) {
  try {
    const u = new URL(rawUrl);
    return `${u.origin}${u.pathname}`;
  } catch {
    return '<invalid-url>';
  }
}

function assertOk(condition, message) {
  if (!condition) {
    throw new Error(message);
  }
}

function logPass(step, detail) {
  console.log(`[PASS] ${step}${detail ? ` — ${detail}` : ''}`);
}

function logFail(step, err) {
  console.error(`[FAIL] ${step} — ${err?.message || String(err)}`);
}

/**
 * Deterministically generate a part Buffer quickly using a part-salted SHA-256 tile
 * so every part is unique and compressible-resistant without slow byte-by-byte loops.
 */
function makeDeterministicChunk(seed, partNumber, length) {
  const tileSize = 64 * 1024;
  const tile = Buffer.allocUnsafe(tileSize);
  let state = crypto.createHash('sha256').update(`${seed}:part:${partNumber}`).digest();

  for (let offset = 0; offset < tileSize; offset += 32) {
    state = crypto.createHash('sha256').update(state).digest();
    const copyLen = Math.min(32, tileSize - offset);
    state.copy(tile, offset, 0, copyLen);
  }

  const out = Buffer.allocUnsafe(length);
  for (let offset = 0; offset < length; offset += tileSize) {
    const copyLen = Math.min(tileSize, length - offset);
    tile.copy(out, offset, 0, copyLen);
  }
  return out;
}

function md5Base64(buffer) {
  return crypto.createHash('md5').update(buffer).digest('base64');
}

function createCookieClient(baseUrl) {
  const cookies = new Map();

  function captureCookies(headers) {
    const setCookies = typeof headers.getSetCookie === 'function'
      ? headers.getSetCookie()
      : (headers.get('set-cookie') ? [headers.get('set-cookie')] : []);
    for (const raw of setCookies) {
      const pair = raw.split(';')[0];
      const eq = pair.indexOf('=');
      if (eq > 0) {
        const name = pair.slice(0, eq).trim();
        const value = pair.slice(eq + 1).trim();
        cookies.set(name, value);
      }
    }
  }

  function buildCookieHeader() {
    if (cookies.size === 0) return '';
    return [...cookies.entries()].map(([k, v]) => `${k}=${v}`).join('; ');
  }

  async function json(path, { method = 'GET', body } = {}) {
    const headers = {};
    const cookieHeader = buildCookieHeader();
    if (cookieHeader) {
      headers.cookie = cookieHeader;
    }
    if (body !== undefined) {
      headers['content-type'] = 'application/json';
    }
    const res = await fetch(`${baseUrl}${path}`, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    captureCookies(res.headers);
    const text = await res.text();
    let data = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      data = { raw: text };
    }
    return { status: res.status, ok: res.ok, data };
  }

  return { json };
}

async function uploadSinglePart(client, fileId, seed, partSpec, { recordPart = true } = {}) {
  const urlRes = await client.json(`/api/files/${fileId}/part-url`, {
    method: 'POST',
    body: { partNumber: partSpec.partNumber },
  });
  assertOk(
    urlRes.status === 200 && typeof urlRes.data?.url === 'string',
    `part-url failed for file ${fileId} part ${partSpec.partNumber}: HTTP ${urlRes.status}`
  );

  const chunk = makeDeterministicChunk(seed, partSpec.partNumber, partSpec.size);
  const putRes = await fetch(urlRes.data.url, {
    method: 'PUT',
    body: chunk,
    headers: { 'Content-MD5': partSpec.md5 },
  });
  assertOk(
    putRes.ok,
    `B2 PUT failed for ${safeUrlPath(urlRes.data.url)} part ${partSpec.partNumber}: HTTP ${putRes.status}`
  );
  const etag = putRes.headers.get('etag');
  assertOk(Boolean(etag), `B2 PUT missing ETag header for part ${partSpec.partNumber}`);

  if (recordPart) {
    const recRes = await client.json(`/api/files/${fileId}/parts`, {
      method: 'POST',
      body: {
        partNumber: partSpec.partNumber,
        size: partSpec.size,
        md5: partSpec.md5,
        etag,
      },
    });
    assertOk(
      recRes.status === 200,
      `POST /api/files/${fileId}/parts failed for part ${partSpec.partNumber}: HTTP ${recRes.status}`
    );
  }

  return etag;
}

async function main() {
  const { full500mb, baseUrl } = parseArgs(process.argv.slice(2));
  const userASize = full500mb ? FULL_USER_A_BYTES : DEFAULT_USER_A_BYTES;
  const userAFileName = full500mb ? 'dod-verify-500mb.bin' : 'dod-verify-17mb.bin';
  const userAPartCount = Math.ceil(userASize / PART_SIZE_BYTES);
  const seedA = `dod-a-${crypto.randomBytes(6).toString('hex')}`;
  const seedB = `dod-b-${crypto.randomBytes(6).toString('hex')}`;
  const emailA = `dod-a-${crypto.randomBytes(6).toString('hex')}@example.com`;
  const emailB = `dod-b-${crypto.randomBytes(6).toString('hex')}@example.com`;
  const tempPassword = `DoD-${crypto.randomBytes(12).toString('base64url')}`;

  console.log(`Target: ${baseUrl}`);
  console.log(`User A file size: ${(userASize / (1024 * 1024)).toFixed(0)} MiB (${userAPartCount} part(s))`);

  // Pre-flight health check
  try {
    const healthRes = await fetch(`${baseUrl}/api/health`);
    if (!healthRes.ok) {
      throw new Error(`HTTP ${healthRes.status}`);
    }
  } catch (err) {
    console.error(`Server unreachable at ${baseUrl}/api/health (${err?.message || err}).`);
    console.error('Start the server first: cd server && npm run dev');
    process.exit(1);
  }

  const clientA = createCookieClient(baseUrl);
  const clientB = createCookieClient(baseUrl);
  const createdFiles = []; // { client, fileId, label }

  let failedStep = null;

  try {
    // 1. Register User A & User B
    failedStep = '1. Register User A & User B';
    const regA = await clientA.json('/api/auth/register', {
      method: 'POST',
      body: { email: emailA, password: tempPassword },
    });
    assertOk(regA.status === 201, `User A register returned HTTP ${regA.status}`);
    const regB = await clientB.json('/api/auth/register', {
      method: 'POST',
      body: { email: emailB, password: tempPassword },
    });
    assertOk(regB.status === 201, `User B register returned HTTP ${regB.status}`);
    logPass(failedStep, `registered ${emailA} and ${emailB}`);

    // 2. Build part manifest chunk-by-chunk + running SHA-256 (constant RAM)
    failedStep = '2. Build chunked part manifest & expected SHA-256';
    const hasherA = crypto.createHash('sha256');
    const manifestA = [];
    for (let partNumber = 1; partNumber <= userAPartCount; partNumber++) {
      const start = (partNumber - 1) * PART_SIZE_BYTES;
      const size = Math.min(PART_SIZE_BYTES, userASize - start);
      const chunk = makeDeterministicChunk(seedA, partNumber, size);
      hasherA.update(chunk);
      manifestA.push({ partNumber, size, md5: md5Base64(chunk) });
    }
    const expectedSha256A = hasherA.digest('hex');
    logPass(failedStep, `${manifestA.length} part(s), sha256=${expectedSha256A.slice(0, 12)}...`);

    // 3. Initialize User A upload
    failedStep = '3. Initialize User A upload';
    const initA = await clientA.json('/api/files/init', {
      method: 'POST',
      body: {
        name: userAFileName,
        size: userASize,
        mimeType: 'application/octet-stream',
        partSize: PART_SIZE_BYTES,
        idempotencyKey: `dod-a-${crypto.randomUUID()}`,
        expiresInHours: 1,
        parts: manifestA,
      },
    });
    assertOk(initA.status === 201 && initA.data?.file?.id, `User A init returned HTTP ${initA.status}`);
    const fileIdA = initA.data.file.id;
    createdFiles.push({ client: clientA, fileId: fileIdA, label: 'User A' });
    logPass(failedStep, `fileId=${fileIdA}`);

    // 4. Wrong-MD5 rejection on Part 1
    failedStep = '4. Wrong-MD5 rejection';
    const badUrlRes = await clientA.json(`/api/files/${fileIdA}/part-url`, {
      method: 'POST',
      body: { partNumber: 1 },
    });
    assertOk(badUrlRes.status === 200 && badUrlRes.data?.url, `Part 1 URL failed: HTTP ${badUrlRes.status}`);
    const corruptedPart1 = makeDeterministicChunk(seedA, 1, manifestA[0].size);
    corruptedPart1[0] ^= 0xff;
    const badPutRes = await fetch(badUrlRes.data.url, {
      method: 'PUT',
      body: corruptedPart1,
      headers: { 'Content-MD5': manifestA[0].md5 },
    });
    await badPutRes.body?.cancel?.();
    assertOk(
      badPutRes.status === 400,
      `Expected HTTP 400 on corrupted PUT to ${safeUrlPath(badUrlRes.data.url)}, got HTTP ${badPutRes.status}`
    );
    logPass(failedStep, `corrupted Part 1 rejected with HTTP ${badPutRes.status}`);

    // 5. Upload valid Part 1 to B2 WITHOUT recording it
    failedStep = '5. Upload valid Part 1 (simulate lost reply)';
    await uploadSinglePart(clientA, fileIdA, seedA, manifestA[0], { recordPart: false });
    logPass(failedStep, 'Part 1 PUT succeeded without POST /parts');

    // 6. Lost-reply reconciliation via GET /api/files/:id
    failedStep = '6. Lost-reply reconciliation (ListParts)';
    const statusRes = await clientA.json(`/api/files/${fileIdA}`);
    assertOk(statusRes.status === 200, `GET /api/files/${fileIdA} returned HTTP ${statusRes.status}`);
    const uploadedNums = (statusRes.data?.uploadedParts || []).map((p) => Number(p.part_number));
    assertOk(
      uploadedNums.includes(1),
      `Expected uploadedParts to include part 1, got [${uploadedNums.join(', ')}]`
    );
    logPass(failedStep, `reconciled uploadedParts=[${uploadedNums.join(', ')}]`);

    // 7. Simultaneous multi-user upload + cross-user 404 isolation
    failedStep = '7. Simultaneous multi-user upload & cross-user 404 isolation';
    const userBChunk = makeDeterministicChunk(seedB, 1, USER_B_BYTES);
    const manifestB = [{ partNumber: 1, size: USER_B_BYTES, md5: md5Base64(userBChunk) }];

    let stopUploads = false;

    const uploadUserB = async () => {
      const initB = await clientB.json('/api/files/init', {
        method: 'POST',
        body: {
          name: 'dod-user-b-1mb.bin',
          size: USER_B_BYTES,
          mimeType: 'application/octet-stream',
          partSize: PART_SIZE_BYTES,
          idempotencyKey: `dod-b-${crypto.randomUUID()}`,
          expiresInHours: 1,
          parts: manifestB,
        },
      });
      assertOk(initB.status === 201 && initB.data?.file?.id, `User B init returned HTTP ${initB.status}`);
      const fileIdB = initB.data.file.id;
      createdFiles.push({ client: clientB, fileId: fileIdB, label: 'User B' });

      await uploadSinglePart(clientB, fileIdB, seedB, manifestB[0], { recordPart: true });
      const completeB = await clientB.json(`/api/files/${fileIdB}/complete`, { method: 'POST' });
      assertOk(completeB.status === 200, `User B complete returned HTTP ${completeB.status}`);
      return completeB.data.file;
    };

    const uploadRemainingA = async () => {
      for (let i = 1; i < manifestA.length; i++) {
        if (stopUploads) {
          throw new Error('Stopped remaining User A uploads after concurrent failure');
        }
        await uploadSinglePart(clientA, fileIdA, seedA, manifestA[i], { recordPart: true });
      }
    };

    const [settledB, settledA] = await Promise.allSettled([
      uploadUserB().catch((err) => {
        stopUploads = true;
        throw err;
      }),
      uploadRemainingA().catch((err) => {
        stopUploads = true;
        throw err;
      }),
    ]);
    if (settledB.status === 'rejected') {
      throw settledB.reason;
    }
    if (settledA.status === 'rejected') {
      throw settledA.reason;
    }
    const fileB = settledB.value;
    assertOk(SHARE_CODE_RE.test(fileB.share_code), 'User B share code format invalid');

    const crossGet = await clientB.json(`/api/files/${fileIdA}`);
    assertOk(crossGet.status === 404, `Cross-user GET expected 404, got ${crossGet.status}`);
    const crossRevoke = await clientB.json(`/api/files/${fileIdA}/revoke`, { method: 'POST' });
    assertOk(crossRevoke.status === 404, `Cross-user revoke expected 404, got ${crossRevoke.status}`);
    const crossDelete = await clientB.json(`/api/files/${fileIdA}`, { method: 'DELETE' });
    assertOk(crossDelete.status === 404, `Cross-user DELETE expected 404, got ${crossDelete.status}`);
    logPass(failedStep, `concurrent uploads finished; User B blocked with 404 on User A file ${fileIdA}`);

    // 8. Complete User A, stream anonymous download SHA-256, verify history, revoke & uniform 404
    failedStep = '8. Complete, anonymous SHA-256 stream, history, revoke & uniform 404';
    const completeA = await clientA.json(`/api/files/${fileIdA}/complete`, { method: 'POST' });
    assertOk(completeA.status === 200, `User A complete returned HTTP ${completeA.status}`);
    const shareCodeA = completeA.data?.file?.share_code;
    assertOk(SHARE_CODE_RE.test(shareCodeA), 'User A share code format invalid');

    const anonMetaRes = await fetch(`${baseUrl}/api/share/${shareCodeA}`);
    assertOk(anonMetaRes.status === 200, `Anonymous GET /api/share/${shareCodeA} returned HTTP ${anonMetaRes.status}`);
    const anonMeta = await anonMetaRes.json();
    assertOk(
      anonMeta?.file?.name === userAFileName && Number(anonMeta?.file?.size) === userASize,
      `Anonymous metadata mismatch: expected ${userAFileName} (${userASize} bytes)`
    );

    const anonDlRes = await fetch(`${baseUrl}/api/share/${shareCodeA}/download`, { method: 'POST' });
    assertOk(anonDlRes.status === 200, `Anonymous POST download returned HTTP ${anonDlRes.status}`);
    const anonDlData = await anonDlRes.json();
    assertOk(typeof anonDlData?.url === 'string', 'Download response missing signed URL');

    const dlStreamRes = await fetch(anonDlData.url);
    assertOk(
      dlStreamRes.ok && dlStreamRes.body,
      `Signed download failed (${safeUrlPath(anonDlData.url)}): HTTP ${dlStreamRes.status}`
    );

    const actualHasher = crypto.createHash('sha256');
    let downloadedBytes = 0;
    const reader = dlStreamRes.body.getReader();
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      actualHasher.update(value);
      downloadedBytes += value.byteLength;
    }
    const actualSha256A = actualHasher.digest('hex');
    assertOk(downloadedBytes === userASize, `Byte count mismatch: expected ${userASize}, got ${downloadedBytes}`);
    assertOk(actualSha256A === expectedSha256A, `SHA-256 mismatch: expected ${expectedSha256A}, got ${actualSha256A}`);

    const histRes = await clientA.json('/api/history');
    assertOk(histRes.status === 200, `GET /api/history returned HTTP ${histRes.status}`);
    const events = histRes.data?.events || [];
    assertOk(
      events.some((e) => e.file_id === fileIdA && e.type === 'upload' && e.result === 'success'),
      'Missing upload/success history event for User A file'
    );
    assertOk(
      events.some(
        (e) => e.file_id === fileIdA && e.type === 'download' && e.result === 'success' && e.is_anonymous === true
      ),
      'Missing anonymous download/success history event for User A file'
    );

    const revokeRes = await clientA.json(`/api/files/${fileIdA}/revoke`, { method: 'POST' });
    assertOk(
      revokeRes.status === 200 && revokeRes.data?.file?.status === 'revoked',
      `Revoke failed: HTTP ${revokeRes.status}`
    );

    for (const checkCode of [shareCodeA, 'ZZZZZZZZ']) {
      const gRes = await fetch(`${baseUrl}/api/share/${checkCode}`);
      const gBody = await gRes.json();
      assertOk(
        gRes.status === 404 && gBody?.error === SHARE_UNAVAILABLE_ERROR,
        `GET /api/share/${checkCode} expected uniform 404, got HTTP ${gRes.status}`
      );

      const pRes = await fetch(`${baseUrl}/api/share/${checkCode}/download`, { method: 'POST' });
      const pBody = await pRes.json();
      assertOk(
        pRes.status === 404 && pBody?.error === SHARE_UNAVAILABLE_ERROR,
        `POST /api/share/${checkCode}/download expected uniform 404, got HTTP ${pRes.status}`
      );
    }

    logPass(
      failedStep,
      `downloaded ${(downloadedBytes / (1024 * 1024)).toFixed(0)} MiB with exact SHA-256 match, history audited, revoked with uniform 404`
    );

    console.log('\nAll 8 live Definition-of-Done checks PASSED.');
  } catch (err) {
    logFail(failedStep || 'Execution', err);
    process.exitCode = 1;
  } finally {
    // Always delete every created test file so zero test data stays in Backblaze B2
    for (const entry of createdFiles) {
      try {
        const delRes = await entry.client.json(`/api/files/${entry.fileId}`, { method: 'DELETE' });
        if (delRes.status === 200) {
          console.log(`[CLEANUP] Deleted ${entry.label} test file ${entry.fileId}`);
        } else {
          console.warn(`[CLEANUP] Failed to delete ${entry.label} test file ${entry.fileId}: HTTP ${delRes.status}`);
        }
      } catch (cleanupErr) {
        console.warn(`[CLEANUP] Error deleting ${entry.label} test file ${entry.fileId}: ${cleanupErr?.message || cleanupErr}`);
      }
    }
    console.log(
      '\nNote: The two temporary dod-*@example.com user accounts remain empty (0 files) after cleanup.'
    );
    console.log(
      'Tip: Run with --full-500mb only when you want to spend 500 MB of Backblaze B2\'s 1 GB/day download egress quota.'
    );
  }
}

main().catch((err) => {
  console.error('Fatal error:', err?.message || err);
  process.exit(1);
});
