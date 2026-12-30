import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  PART_SIZE,
  MAX_CONCURRENCY,
  MAX_PART_RETRIES,
  BASE_RETRY_DELAY_MS,
  MAX_RETRY_DELAY_MS,
  formatBytes,
  computeRetryDelayMs,
  isRetryablePartError,
  createUploadEngine,
} from '../src/utils/uploadCore.js';

function makeFakeFile(size, { name = 'sample.bin', type = 'application/octet-stream', fillByte = 0x41 } = {}) {
  const data = new Uint8Array(size);
  for (let i = 0; i < size; i++) {
    data[i] = (fillByte + Math.floor(i / PART_SIZE) + (i % 251)) & 0xff;
  }
  return {
    name,
    type,
    size,
    slice(start, end) {
      const sliceBytes = data.subarray(start, end);
      return {
        size: sliceBytes.byteLength,
        async arrayBuffer() {
          return sliceBytes.buffer.slice(sliceBytes.byteOffset, sliceBytes.byteOffset + sliceBytes.byteLength);
        },
      };
    },
  };
}

async function nodeMd5Base64(chunk) {
  const buf = Buffer.from(await chunk.arrayBuffer());
  return createHash('md5').update(buf).digest('base64');
}

function createDeferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

test('formatBytes handles PostgreSQL BIGINT strings and edge cases', () => {
  assert.equal(formatBytes('0'), '0 Bytes');
  assert.equal(formatBytes(0), '0 Bytes');
  assert.equal(formatBytes(-10), '0 Bytes');
  assert.equal(formatBytes(null), '0 Bytes');
  assert.equal(formatBytes('1048576'), '1 MB');
  assert.equal(formatBytes(1024), '1 KB');
  assert.equal(formatBytes(String(500 * 1024 * 1024)), '500 MB');
});

test('computeRetryDelayMs obeys equal-jitter exponential backoff bounds', () => {
  for (let attempt = 1; attempt <= 6; attempt++) {
    const exp = Math.min(MAX_RETRY_DELAY_MS, BASE_RETRY_DELAY_MS * Math.pow(2, attempt - 1));
    const minDelay = computeRetryDelayMs(attempt, { randomFn: () => 0 });
    const maxDelay = computeRetryDelayMs(attempt, { randomFn: () => 1 });
    assert.equal(minDelay, Math.round(exp * 0.5));
    assert.equal(maxDelay, Math.round(exp));
    assert.ok(minDelay <= maxDelay);
  }
  // Capped at MAX_RETRY_DELAY_MS
  assert.equal(computeRetryDelayMs(10, { randomFn: () => 1 }), MAX_RETRY_DELAY_MS);
  assert.equal(computeRetryDelayMs(10, { randomFn: () => 0 }), Math.round(MAX_RETRY_DELAY_MS * 0.5));
});

test('isRetryablePartError classifies HTTP and network errors correctly', () => {
  assert.equal(isRetryablePartError({ status: 500 }), true);
  assert.equal(isRetryablePartError({ status: 503 }), true);
  assert.equal(isRetryablePartError({ status: 403 }), true);
  assert.equal(isRetryablePartError({ status: 408 }), true);
  assert.equal(isRetryablePartError({ status: 429 }), true);
  assert.equal(isRetryablePartError({ isNetworkError: true }), true);
  assert.equal(isRetryablePartError({ status: 0 }), true);

  assert.equal(isRetryablePartError({ status: 400 }), false);
  assert.equal(isRetryablePartError({ status: 401 }), false);
  assert.equal(isRetryablePartError({ status: 404 }), false);
  assert.equal(isRetryablePartError({ status: 409 }), false);
  assert.equal(isRetryablePartError({ status: 500, nonRetryable: true }), false);
  assert.equal(isRetryablePartError(new DOMException('aborted', 'AbortError')), false);
});

test('RESM-01: enforces max concurrency <= 3 across 6 parts and emits monotonic live byte progress', async () => {
  const file = makeFakeFile(PART_SIZE * 6);
  let activePuts = 0;
  let maxActivePuts = 0;
  const recordedParts = [];
  const progressEvents = [];
  const statuses = [];
  const partStarts = new Map();

  const engine = createUploadEngine({
    initUpload: async (payload) => ({
      file: { id: 101, name: payload.name, size: payload.size, status: 'uploading', part_size: PART_SIZE },
      parts: payload.parts.map((p) => ({ part_number: p.partNumber, size: p.size, md5: p.md5, etag: null })),
      uploadedParts: [],
    }),
    getFile: async () => {
      throw new Error('unexpected getFile');
    },
    getPartUrl: async (_fileId, partNumber) => ({
      url: `https://b2.example/part/${partNumber}`,
      contentMd5: null,
    }),
    putPart: async ({ url, blob, onUploadProgress }) => {
      activePuts++;
      maxActivePuts = Math.max(maxActivePuts, activePuts);
      const partNum = Number(url.split('/').pop());
      partStarts.set(partNum, true);

      // Emit mid-chunk progress before completing so byte-level progress is exercised
      onUploadProgress(Math.floor(blob.size / 2), blob.size);
      await new Promise((r) => setTimeout(r, 15));
      onUploadProgress(blob.size, blob.size);

      activePuts--;
      return { etag: `"etag-${partNum}"` };
    },
    recordPart: async (_fileId, part) => {
      recordedParts.push(part);
      return { part };
    },
    completeUpload: async (fileId) => ({
      file: { id: fileId, name: file.name, size: file.size, status: 'ready', share_code: 'ABCD1234' },
    }),
    abortUpload: async () => {},
    computeMd5: nodeMd5Base64,
    isOnline: () => true,
    waitForOnline: async () => {},
    sleep: async () => {},
  });

  const result = await engine.uploadFile({
    file,
    onProgress: (pct, info) => progressEvents.push({ pct, ...info }),
    onStatusChange: (status) => statuses.push(status),
  });

  assert.equal(result.file.status, 'ready');
  assert.equal(maxActivePuts, MAX_CONCURRENCY);
  assert.ok(maxActivePuts <= 3);
  assert.equal(recordedParts.length, 6);
  assert.equal(partStarts.size, 6);
  assert.deepEqual(statuses, ['preparing', 'uploading', 'completing']);

  // Verify live progress started at 0, included intermediate values, stayed monotonic, and ended at 100
  assert.equal(progressEvents[0].pct, 0);
  assert.equal(progressEvents[progressEvents.length - 1].pct, 100);
  assert.ok(progressEvents.some((e) => e.pct > 0 && e.pct < 100));
  for (let i = 1; i < progressEvents.length; i++) {
    assert.ok(
      progressEvents[i].pct >= progressEvents[i - 1].pct,
      `Progress regressed from ${progressEvents[i - 1].pct} to ${progressEvents[i].pct}`
    );
    assert.ok(
      progressEvents[i].uploadedBytes >= progressEvents[i - 1].uploadedBytes,
      `uploadedBytes regressed from ${progressEvents[i - 1].uploadedBytes} to ${progressEvents[i].uploadedBytes}`
    );
  }
});

test('RESM-02: retries transient 500, 403, and network errors with fresh URLs and backoff; fails fast on 400/409', async () => {
  const file = makeFakeFile(PART_SIZE);
  let urlVersion = 0;
  const seenUrls = [];
  const sleepDelays = [];
  let putCalls = 0;

  const makeEngine = (putImpl) =>
    createUploadEngine({
      initUpload: async (payload) => ({
        file: { id: 202, name: payload.name, size: payload.size, status: 'uploading', part_size: PART_SIZE },
        parts: payload.parts.map((p) => ({ part_number: p.partNumber, size: p.size, md5: p.md5, etag: null })),
        uploadedParts: [],
      }),
      getFile: async () => {
        throw new Error('unexpected getFile');
      },
      getPartUrl: async (_fileId, partNumber) => {
        urlVersion++;
        return { url: `https://b2.example/part/${partNumber}?v=${urlVersion}`, contentMd5: null };
      },
      putPart: putImpl,
      recordPart: async (_fileId, part) => ({ part }),
      completeUpload: async (fileId) => ({
        file: { id: fileId, status: 'ready', share_code: 'RETRY123' },
      }),
      abortUpload: async () => {},
      computeMd5: nodeMd5Base64,
      isOnline: () => true,
      waitForOnline: async () => {},
      sleep: async (ms) => {
        sleepDelays.push(ms);
      },
      randomFn: () => 1, // deterministic upper bound of equal-jitter backoff
    });

  // Case A: 500 -> 403 -> network error -> success (all using fresh URLs)
  const transientEngine = makeEngine(async ({ url }) => {
    seenUrls.push(url);
    putCalls++;
    if (putCalls === 1) {
      const err = new Error('Server error');
      err.status = 500;
      throw err;
    }
    if (putCalls === 2) {
      const err = new Error('Expired signature');
      err.status = 403;
      throw err;
    }
    if (putCalls === 3) {
      const err = new Error('Network error');
      err.isNetworkError = true;
      throw err;
    }
    return { etag: '"etag-ok"' };
  });

  const okRes = await transientEngine.uploadFile({ file });
  assert.equal(okRes.file.status, 'ready');
  assert.equal(putCalls, 4);
  assert.equal(new Set(seenUrls).size, 4, 'Every retry must request a fresh presigned URL');
  assert.deepEqual(sleepDelays, [500, 1000, 2000]);

  // Case B: Exceeding 5 retries rejects cleanly after 6 total attempts
  let exhaustCalls = 0;
  sleepDelays.length = 0;
  const exhaustEngine = makeEngine(async () => {
    exhaustCalls++;
    const err = new Error('Persistent 503');
    err.status = 503;
    throw err;
  });

  await assert.rejects(() => exhaustEngine.uploadFile({ file }), /Persistent 503/);
  assert.equal(exhaustCalls, 1 + MAX_PART_RETRIES);
  assert.equal(sleepDelays.length, MAX_PART_RETRIES);

  // Case C: Non-retryable 400 (BadDigest) fails immediately on attempt 1
  let badDigestCalls = 0;
  sleepDelays.length = 0;
  const badDigestEngine = makeEngine(async () => {
    badDigestCalls++;
    const err = new Error('BadDigest');
    err.status = 400;
    err.responseText = '<Code>BadDigest</Code>';
    throw err;
  });

  await assert.rejects(() => badDigestEngine.uploadFile({ file }), /BadDigest/);
  assert.equal(badDigestCalls, 1);
  assert.equal(sleepDelays.length, 0);

  // Case D: Non-retryable 409 fails immediately on attempt 1
  let conflictCalls = 0;
  sleepDelays.length = 0;
  const conflictEngine = makeEngine(async () => {
    conflictCalls++;
    const err = new Error('Conflict');
    err.status = 409;
    throw err;
  });

  await assert.rejects(() => conflictEngine.uploadFile({ file }), /Conflict/);
  assert.equal(conflictCalls, 1);
  assert.equal(sleepDelays.length, 0);
});

test('RESM-02: transient recordPart failure retries recording the same ETag without re-uploading chunk', async () => {
  const file = makeFakeFile(PART_SIZE);
  let putCalls = 0;
  const recordedEtags = [];

  const engine = createUploadEngine({
    initUpload: async (payload) => ({
      file: { id: 303, name: payload.name, size: payload.size, status: 'uploading', part_size: PART_SIZE },
      parts: payload.parts.map((p) => ({ part_number: p.partNumber, size: p.size, md5: p.md5, etag: null })),
      uploadedParts: [],
    }),
    getFile: async () => {
      throw new Error('unexpected getFile');
    },
    getPartUrl: async () => ({ url: 'https://b2.example/part/1', contentMd5: null }),
    putPart: async () => {
      putCalls++;
      return { etag: '"stable-etag-1"' };
    },
    recordPart: async (_fileId, part) => {
      recordedEtags.push(part.etag);
      if (recordedEtags.length < 3) {
        const err = new Error('Temporary DB blip');
        err.response = { status: 500 };
        throw err;
      }
      return { part };
    },
    completeUpload: async (fileId) => ({ file: { id: fileId, status: 'ready' } }),
    abortUpload: async () => {},
    computeMd5: nodeMd5Base64,
    isOnline: () => true,
    waitForOnline: async () => {},
    sleep: async () => {},
  });

  const res = await engine.uploadFile({ file });
  assert.equal(res.file.status, 'ready');
  assert.equal(putCalls, 1, 'Chunk bytes must NOT be re-uploaded when only recordPart fails');
  assert.deepEqual(recordedEtags, ['"stable-etag-1"', '"stable-etag-1"', '"stable-etag-1"']);
});

test('RESM-03: offline drop pauses without burning retry attempts and resumes to completion', async () => {
  const file = makeFakeFile(PART_SIZE);
  let online = true;
  let onlineDeferred = null;
  let putAttempts = 0;
  const statuses = [];
  const sleeps = [];

  const engine = createUploadEngine({
    initUpload: async (payload) => ({
      file: { id: 404, name: payload.name, size: payload.size, status: 'uploading', part_size: PART_SIZE },
      parts: payload.parts.map((p) => ({ part_number: p.partNumber, size: p.size, md5: p.md5, etag: null })),
      uploadedParts: [],
    }),
    getFile: async () => {
      throw new Error('unexpected getFile');
    },
    getPartUrl: async () => ({ url: 'https://b2.example/part/1', contentMd5: null }),
    putPart: async () => {
      putAttempts++;
      if (putAttempts <= 3) {
        // Simulate going offline mid-transfer multiple times
        online = false;
        onlineDeferred = createDeferred();
        setTimeout(() => {
          online = true;
          onlineDeferred.resolve();
        }, 5);
        const err = new Error('Network error while offline');
        err.isNetworkError = true;
        throw err;
      }
      return { etag: '"etag-after-offline"' };
    },
    recordPart: async (_fileId, part) => ({ part }),
    completeUpload: async (fileId) => ({ file: { id: fileId, status: 'ready' } }),
    abortUpload: async () => {},
    computeMd5: nodeMd5Base64,
    isOnline: () => online,
    waitForOnline: async () => {
      if (!online && onlineDeferred) {
        await onlineDeferred.promise;
      }
    },
    sleep: async (ms) => {
      sleeps.push(ms);
    },
    maxRetries: 1, // Even with retry limit of 1, offline pauses must NOT burn retry attempts
  });

  const res = await engine.uploadFile({
    file,
    onStatusChange: (status) => statuses.push(status),
  });

  assert.equal(res.file.status, 'ready');
  assert.equal(putAttempts, 4);
  assert.equal(sleeps.length, 0, 'Offline waits should pause via waitForOnline instead of burning backoff retries');
  assert.ok(statuses.includes('paused'));
  assert.ok(statuses.includes('uploading'));
  assert.equal(statuses[statuses.length - 1], 'completing');
});

test('RESM-05: resumeUpload verifies size/MD5 and uploads only missing parts starting from uploaded byte progress', async () => {
  const file = makeFakeFile(PART_SIZE * 4, { fillByte: 0x10 });
  const wrongSizeFile = makeFakeFile(PART_SIZE * 3, { fillByte: 0x10 });
  const wrongMd5File = makeFakeFile(PART_SIZE * 4, { fillByte: 0x99 });

  const serverParts = [];
  for (let i = 0; i < 4; i++) {
    const start = i * PART_SIZE;
    const len = PART_SIZE;
    const md5 = await nodeMd5Base64(file.slice(start, start + len));
    serverParts.push({
      part_number: i + 1,
      size: len,
      md5,
      etag: i < 2 ? `"existing-etag-${i + 1}"` : null,
    });
  }

  let getPartUrlCalls = [];
  let putCalls = [];
  let progressEvents = [];

  const engine = createUploadEngine({
    initUpload: async () => {
      throw new Error('unexpected initUpload');
    },
    getFile: async (fileId) => ({
      file: {
        id: fileId,
        name: file.name,
        size: String(file.size), // BIGINT string from PostgreSQL
        status: 'uploading',
        part_size: String(PART_SIZE),
      },
      parts: [...serverParts].reverse(), // unsorted to verify sorting logic
      uploadedParts: serverParts.filter((p) => Boolean(p.etag)),
    }),
    getPartUrl: async (_fileId, partNumber) => {
      getPartUrlCalls.push(partNumber);
      return { url: `https://b2.example/part/${partNumber}`, contentMd5: null };
    },
    putPart: async ({ url, blob, onUploadProgress }) => {
      const partNum = Number(url.split('/').pop());
      putCalls.push(partNum);
      onUploadProgress(blob.size, blob.size);
      return { etag: `"resumed-etag-${partNum}"` };
    },
    recordPart: async (_fileId, part) => ({ part }),
    completeUpload: async (fileId) => ({ file: { id: fileId, status: 'ready' } }),
    abortUpload: async () => {},
    computeMd5: nodeMd5Base64,
    isOnline: () => true,
    waitForOnline: async () => {},
    sleep: async () => {},
  });

  // Wrong file size rejected without touching storage
  await assert.rejects(
    () => engine.resumeUpload({ fileId: 505, file: wrongSizeFile }),
    /file size mismatch/i
  );
  assert.equal(getPartUrlCalls.length, 0);
  assert.equal(putCalls.length, 0);

  // Wrong chunk MD5 rejected without touching storage
  await assert.rejects(
    () => engine.resumeUpload({ fileId: 505, file: wrongMd5File }),
    /checksum mismatch/i
  );
  assert.equal(getPartUrlCalls.length, 0);
  assert.equal(putCalls.length, 0);

  // Matching file uploads only missing parts 3 and 4, starting at 50%
  const res = await engine.resumeUpload({
    fileId: 505,
    file,
    onProgress: (pct, info) => progressEvents.push({ pct, ...info }),
  });

  assert.equal(res.file.status, 'ready');
  assert.deepEqual(getPartUrlCalls.sort((a, b) => a - b), [3, 4]);
  assert.deepEqual(putCalls.sort((a, b) => a - b), [3, 4]);
  assert.equal(progressEvents[0].pct, 50);
  assert.equal(progressEvents[0].uploadedBytes, PART_SIZE * 2);
  assert.equal(progressEvents[0].completedParts, 2);
  assert.equal(progressEvents[progressEvents.length - 1].pct, 100);
});

test('RESM-05: early cancel while initUpload is in flight aborts the newly created server upload', async () => {
  const file = makeFakeFile(PART_SIZE);
  const initStarted = createDeferred();
  const initResponse = createDeferred();
  const abortedIds = [];
  let putCalled = false;

  const engine = createUploadEngine({
    initUpload: async (payload) => {
      initStarted.resolve();
      await initResponse.promise;
      return {
        file: { id: 606, name: payload.name, size: payload.size, status: 'uploading', part_size: PART_SIZE },
        parts: payload.parts.map((p) => ({ part_number: p.partNumber, size: p.size, md5: p.md5, etag: null })),
        uploadedParts: [],
      };
    },
    getFile: async () => {
      throw new Error('unexpected getFile');
    },
    getPartUrl: async () => {
      throw new Error('getPartUrl must not be called after early cancel');
    },
    putPart: async () => {
      putCalled = true;
      return { etag: '"never"' };
    },
    recordPart: async () => {
      throw new Error('recordPart must not be called after early cancel');
    },
    completeUpload: async () => {
      throw new Error('completeUpload must not be called after early cancel');
    },
    abortUpload: async (fileId) => {
      abortedIds.push(fileId);
      return { file: { id: fileId, status: 'cancelled' } };
    },
    computeMd5: nodeMd5Base64,
    isOnline: () => true,
    waitForOnline: async () => {},
    sleep: async () => {},
  });

  const controller = new AbortController();
  const uploadPromise = engine.uploadFile({ file, signal: controller.signal });

  await initStarted.promise;
  controller.abort();
  initResponse.resolve();

  await assert.rejects(uploadPromise, (err) => err?.name === 'AbortError');
  assert.deepEqual(abortedIds, [606]);
  assert.equal(putCalled, false);
});

test('RESM-03: offline drop during completeUpload emits paused, loops until online, and restores completing', async () => {
  const file = makeFakeFile(PART_SIZE);
  let online = true;
  let waitCalls = 0;
  let completeAttempts = 0;
  const statuses = [];

  const engine = createUploadEngine({
    initUpload: async (payload) => ({
      file: { id: 707, name: payload.name, size: payload.size, status: 'uploading', part_size: PART_SIZE },
      parts: payload.parts.map((p) => ({ part_number: p.partNumber, size: p.size, md5: p.md5, etag: null })),
      uploadedParts: [],
    }),
    getFile: async () => {
      throw new Error('unexpected getFile');
    },
    getPartUrl: async () => ({ url: 'https://b2.example/part/1', contentMd5: null }),
    putPart: async () => ({ etag: '"etag-1"' }),
    recordPart: async (_fileId, part) => ({ part }),
    completeUpload: async (fileId) => {
      completeAttempts++;
      if (completeAttempts === 1) {
        online = false;
        const err = new Error('Network dropped during complete');
        err.isNetworkError = true;
        throw err;
      }
      return { file: { id: fileId, status: 'ready', share_code: 'COMP1234' } };
    },
    abortUpload: async () => {},
    computeMd5: nodeMd5Base64,
    isOnline: () => online,
    waitForOnline: async () => {
      waitCalls++;
      // First wakeup still offline — verifies while(!isOnline()) loop
      if (waitCalls === 2) {
        online = true;
      }
    },
    sleep: async () => {},
  });

  const res = await engine.uploadFile({
    file,
    onStatusChange: (status) => statuses.push(status),
  });

  assert.equal(res.file.status, 'ready');
  assert.equal(completeAttempts, 2);
  assert.equal(waitCalls, 2);
  assert.deepEqual(statuses, ['preparing', 'uploading', 'completing', 'paused', 'completing']);
});

test('RESM-05: resumeUpload handles ready, non-uploading status, and cancel during preparing without aborting', async () => {
  const file = makeFakeFile(PART_SIZE * 2);
  const abortedIds = [];
  let computeCalls = 0;
  let putCalls = 0;
  let onInitCalled = false;

  const makeEngine = (getFileImpl, computeMd5Impl = nodeMd5Base64) =>
    createUploadEngine({
      initUpload: async () => {
        throw new Error('unexpected initUpload');
      },
      getFile: getFileImpl,
      getPartUrl: async () => {
        throw new Error('unexpected getPartUrl');
      },
      putPart: async () => {
        putCalls++;
        return { etag: '"never"' };
      },
      recordPart: async () => {
        throw new Error('unexpected recordPart');
      },
      completeUpload: async () => {
        throw new Error('unexpected completeUpload');
      },
      abortUpload: async (id) => {
        abortedIds.push(id);
      },
      computeMd5: async (chunk) => {
        computeCalls++;
        return computeMd5Impl(chunk);
      },
      isOnline: () => true,
      waitForOnline: async () => {},
      sleep: async () => {},
    });

  // Case A: already ready -> returns file with 100% progress without hashing/uploading
  const readyProgress = [];
  const readyEngine = makeEngine(async (fileId) => ({
    file: { id: fileId, name: file.name, size: file.size, status: 'ready', share_code: 'DONE1234' },
    parts: [],
    uploadedParts: [],
  }));
  const readyRes = await readyEngine.resumeUpload({
    fileId: 801,
    file,
    onProgress: (pct) => readyProgress.push(pct),
  });
  assert.equal(readyRes.file.status, 'ready');
  assert.equal(readyProgress[0], 100);
  assert.equal(computeCalls, 0);
  assert.equal(putCalls, 0);

  // Case B: non-uploading status -> rejects cleanly
  const cancelledEngine = makeEngine(async (fileId) => ({
    file: { id: fileId, name: file.name, size: file.size, status: 'cancelled' },
    parts: [],
    uploadedParts: [],
  }));
  await assert.rejects(
    () => cancelledEngine.resumeUpload({ fileId: 802, file }),
    /cannot be resumed.*cancelled/i
  );

  // Case C: cancel during preparing -> AbortError, onInit NOT called, abortUpload NOT called
  const controller = new AbortController();
  const preparingCancelEngine = makeEngine(
    async (fileId) => ({
      file: { id: fileId, name: file.name, size: file.size, status: 'uploading', part_size: PART_SIZE },
      parts: [],
      uploadedParts: [],
    }),
    async (chunk) => {
      controller.abort();
      return nodeMd5Base64(chunk);
    }
  );
  await assert.rejects(
    () =>
      preparingCancelEngine.resumeUpload({
        fileId: 803,
        file,
        signal: controller.signal,
        onInit: () => {
          onInitCalled = true;
        },
      }),
    (err) => err?.name === 'AbortError'
  );
  assert.equal(onInitCalled, false);
  assert.deepEqual(abortedIds, []);
  assert.equal(putCalls, 0);
});

test('RESM-02: missing ETag fails immediately on attempt 1 without retrying', async () => {
  const file = makeFakeFile(PART_SIZE);
  let putCalls = 0;
  const sleeps = [];

  const engine = createUploadEngine({
    initUpload: async (payload) => ({
      file: { id: 909, name: payload.name, size: payload.size, status: 'uploading', part_size: PART_SIZE },
      parts: payload.parts.map((p) => ({ part_number: p.partNumber, size: p.size, md5: p.md5, etag: null })),
      uploadedParts: [],
    }),
    getFile: async () => {
      throw new Error('unexpected getFile');
    },
    getPartUrl: async () => ({ url: 'https://b2.example/part/1', contentMd5: null }),
    putPart: async () => {
      putCalls++;
      return { etag: null };
    },
    recordPart: async () => {
      throw new Error('recordPart must not be called when ETag is missing');
    },
    completeUpload: async () => {
      throw new Error('completeUpload must not be called when ETag is missing');
    },
    abortUpload: async () => {},
    computeMd5: nodeMd5Base64,
    isOnline: () => true,
    waitForOnline: async () => {},
    sleep: async (ms) => {
      sleeps.push(ms);
    },
  });

  await assert.rejects(() => engine.uploadFile({ file }), /ETag/i);
  assert.equal(putCalls, 1);
  assert.equal(sleeps.length, 0);
});

test('RESM-05: early cancel while initUpload rejects throws AbortError instead of masking cancel', async () => {
  const file = makeFakeFile(PART_SIZE);
  const initStarted = createDeferred();
  const initResponse = createDeferred();

  const engine = createUploadEngine({
    initUpload: async () => {
      initStarted.resolve();
      await initResponse.promise;
      const err = new Error('Network error during init');
      err.isNetworkError = true;
      throw err;
    },
    getFile: async () => {
      throw new Error('unexpected getFile');
    },
    getPartUrl: async () => {
      throw new Error('unexpected getPartUrl');
    },
    putPart: async () => {
      throw new Error('unexpected putPart');
    },
    recordPart: async () => {
      throw new Error('unexpected recordPart');
    },
    completeUpload: async () => {
      throw new Error('unexpected completeUpload');
    },
    abortUpload: async () => {},
    computeMd5: nodeMd5Base64,
    isOnline: () => true,
    waitForOnline: async () => {},
    sleep: async () => {},
  });

  const controller = new AbortController();
  const uploadPromise = engine.uploadFile({ file, signal: controller.signal });

  await initStarted.promise;
  controller.abort();
  initResponse.resolve();

  await assert.rejects(uploadPromise, (err) => err?.name === 'AbortError');
});

function createFakeChunkStore() {
  const uploads = new Map();
  const chunks = new Map();
  const calls = {
    saveChunks: [],
    getChunk: [],
    deleteChunk: [],
    deleteUpload: [],
  };

  const makeUploadKey = (userId, fileId) => `${String(userId)}:${String(fileId)}`;
  const makeChunkKey = (userId, fileId, partNumber) =>
    `${String(userId)}:${String(fileId)}:${Number(partNumber)}`;

  return {
    uploads,
    chunks,
    calls,
    async saveChunks({ userId, fileId, file, chunks: pendingChunks }) {
      calls.saveChunks.push({
        userId,
        fileId,
        partNumbers: pendingChunks.map((c) => c.partNumber),
      });
      const uploadKey = makeUploadKey(userId, fileId);
      uploads.set(uploadKey, { userId: String(userId), fileId, size: file.size, complete: true });
      for (const chunk of pendingChunks) {
        const blob = file.slice(chunk.offset, chunk.offset + chunk.length);
        chunks.set(makeChunkKey(userId, fileId, chunk.partNumber), {
          uploadKey,
          partNumber: chunk.partNumber,
          md5: chunk.md5,
          blob,
        });
      }
      return true;
    },
    async getChunk({ userId, fileId, partNumber }) {
      calls.getChunk.push({ userId, fileId, partNumber });
      return chunks.get(makeChunkKey(userId, fileId, partNumber))?.blob || null;
    },
    async deleteChunk({ userId, fileId, partNumber }) {
      calls.deleteChunk.push({ userId, fileId, partNumber });
      chunks.delete(makeChunkKey(userId, fileId, partNumber));
    },
    async deleteUpload({ userId, fileId }) {
      calls.deleteUpload.push({ userId, fileId });
      const uploadKey = makeUploadKey(userId, fileId);
      uploads.delete(uploadKey);
      for (const [key, entry] of chunks.entries()) {
        if (entry.uploadKey === uploadKey) {
          chunks.delete(key);
        }
      }
    },
  };
}

test('CACHE-01: uploadFile saves pending chunks, deletes each chunk after recordPart, and deletes upload on completion', async () => {
  const file = makeFakeFile(PART_SIZE * 3);
  const store = createFakeChunkStore();
  const events = [];

  const originalSaveChunks = store.saveChunks;
  const saveChunksStarted = createDeferred();
  let seenShouldSkipPart = null;
  let skipPart1BeforeRecord = null;
  let skipPart1AfterRecord = null;
  store.saveChunks = async (args) => {
    seenShouldSkipPart = args.shouldSkipPart;
    saveChunksStarted.resolve();
    events.push('saveChunks:start');
    try {
      return await originalSaveChunks(args);
    } finally {
      events.push('saveChunks:end');
    }
  };
  const originalDeleteChunk = store.deleteChunk;
  store.deleteChunk = async (args) => {
    if (args.partNumber === 1) {
      skipPart1AfterRecord = seenShouldSkipPart(1);
    }
    events.push(`deleteChunk:${args.partNumber}`);
    return originalDeleteChunk(args);
  };
  const originalDeleteUpload = store.deleteUpload;
  store.deleteUpload = async (args) => {
    events.push(`deleteUpload:${args.fileId}`);
    return originalDeleteUpload(args);
  };

  const engine = createUploadEngine({
    initUpload: async (payload) => ({
      file: { id: 1101, name: payload.name, size: payload.size, status: 'uploading', part_size: PART_SIZE },
      parts: payload.parts.map((p) => ({ part_number: p.partNumber, size: p.size, md5: p.md5, etag: null })),
      uploadedParts: [],
    }),
    getFile: async () => {
      throw new Error('unexpected getFile');
    },
    getPartUrl: async (_fileId, partNumber) => ({
      url: `https://b2.example/part/${partNumber}`,
      contentMd5: null,
    }),
    putPart: async ({ url }) => {
      const partNum = Number(url.split('/').pop());
      return { etag: `"etag-${partNum}"` };
    },
    recordPart: async (_fileId, part) => {
      if (part.partNumber === 1) {
        await saveChunksStarted.promise;
        skipPart1BeforeRecord = seenShouldSkipPart(1);
      }
      events.push(`recordPart:${part.partNumber}`);
      return { part };
    },
    completeUpload: async (fileId) => {
      events.push(`completeUpload:${fileId}`);
      return { file: { id: fileId, status: 'ready', share_code: 'CACHE101' } };
    },
    abortUpload: async () => {},
    computeMd5: nodeMd5Base64,
    isOnline: () => true,
    waitForOnline: async () => {},
    sleep: async () => {},
    chunkStore: store,
  });

  const res = await engine.uploadFile({ file, userId: 42 });
  assert.equal(res.file.status, 'ready');
  assert.equal(typeof seenShouldSkipPart, 'function');
  assert.equal(skipPart1BeforeRecord, false);
  assert.equal(skipPart1AfterRecord, true);
  assert.deepEqual(store.calls.saveChunks, [{ userId: 42, fileId: 1101, partNumbers: [1, 2, 3] }]);
  assert.equal(store.calls.deleteChunk.length, 3);
  assert.deepEqual(store.calls.deleteUpload, [{ userId: 42, fileId: 1101 }]);
  assert.equal(store.uploads.size, 0);
  assert.equal(store.chunks.size, 0);

  for (const partNum of [1, 2, 3]) {
    assert.ok(
      events.indexOf(`recordPart:${partNum}`) < events.indexOf(`deleteChunk:${partNum}`),
      `deleteChunk:${partNum} must happen after recordPart:${partNum}`
    );
  }
  assert.ok(events.indexOf('completeUpload:1101') < events.indexOf('deleteUpload:1101'));
  assert.ok(
    events.indexOf('saveChunks:end') < events.indexOf('deleteUpload:1101'),
    'deleteUpload must run after background saveChunks settles'
  );
});

test('CACHE-02: uploadFile continues and completes cleanly when chunkStore.saveChunks returns false or throws', async () => {
  const file = makeFakeFile(PART_SIZE * 2);

  const runWithSaveImpl = async (saveImpl) => {
    const store = createFakeChunkStore();
    store.saveChunks = saveImpl;

    const engine = createUploadEngine({
      initUpload: async (payload) => ({
        file: { id: 1202, name: payload.name, size: payload.size, status: 'uploading', part_size: PART_SIZE },
        parts: payload.parts.map((p) => ({ part_number: p.partNumber, size: p.size, md5: p.md5, etag: null })),
        uploadedParts: [],
      }),
      getFile: async () => {
        throw new Error('unexpected getFile');
      },
      getPartUrl: async (_fileId, partNumber) => ({
        url: `https://b2.example/part/${partNumber}`,
        contentMd5: null,
      }),
      putPart: async ({ url }) => ({ etag: `"etag-${url.split('/').pop()}"` }),
      recordPart: async (_fileId, part) => ({ part }),
      completeUpload: async (fileId) => ({ file: { id: fileId, status: 'ready' } }),
      abortUpload: async () => {},
      computeMd5: nodeMd5Base64,
      isOnline: () => true,
      waitForOnline: async () => {},
      sleep: async () => {},
      chunkStore: store,
    });

    return engine.uploadFile({ file, userId: 7 });
  };

  const resFalse = await runWithSaveImpl(async () => false);
  assert.equal(resFalse.file.status, 'ready');

  const resThrow = await runWithSaveImpl(async () => {
    throw new Error('QuotaExceededError');
  });
  assert.equal(resThrow.file.status, 'ready');
});

test('CACHE-03: resumeCachedUpload reconciles, deletes already-uploaded chunks, verifies MD5, and uploads only missing chunks', async () => {
  const file = makeFakeFile(PART_SIZE * 4, { fillByte: 0x33 });
  const store = createFakeChunkStore();

  const serverParts = [];
  const allChunks = [];
  for (let i = 0; i < 4; i++) {
    const offset = i * PART_SIZE;
    const length = PART_SIZE;
    const md5 = await nodeMd5Base64(file.slice(offset, offset + length));
    serverParts.push({
      part_number: i + 1,
      size: length,
      md5,
      etag: i < 2 ? `"server-etag-${i + 1}"` : null,
    });
    allChunks.push({ partNumber: i + 1, offset, length, md5 });
  }

  await store.saveChunks({ userId: 9, fileId: 1303, file, chunks: allChunks });

  const uploadedParts = [];
  const progressEvents = [];
  const statuses = [];

  const engine = createUploadEngine({
    initUpload: async () => {
      throw new Error('unexpected initUpload');
    },
    getFile: async (fileId) => ({
      file: {
        id: fileId,
        name: file.name,
        size: String(file.size),
        status: 'uploading',
        part_size: String(PART_SIZE),
      },
      parts: [...serverParts].reverse(),
      uploadedParts: serverParts.filter((p) => Boolean(p.etag)),
    }),
    getPartUrl: async (_fileId, partNumber) => ({
      url: `https://b2.example/part/${partNumber}`,
      contentMd5: null,
    }),
    putPart: async ({ url, blob, onUploadProgress }) => {
      const partNum = Number(url.split('/').pop());
      uploadedParts.push(partNum);
      onUploadProgress(blob.size, blob.size);
      return { etag: `"resumed-etag-${partNum}"` };
    },
    recordPart: async (_fileId, part) => ({ part }),
    completeUpload: async (fileId) => ({ file: { id: fileId, status: 'ready' } }),
    abortUpload: async () => {},
    computeMd5: nodeMd5Base64,
    isOnline: () => true,
    waitForOnline: async () => {},
    sleep: async () => {},
    chunkStore: store,
  });

  const res = await engine.resumeCachedUpload({
    fileId: 1303,
    userId: 9,
    onProgress: (pct, info) => progressEvents.push({ pct, ...info }),
    onStatusChange: (status) => statuses.push(status),
  });

  assert.equal(res.file.status, 'ready');
  assert.deepEqual(uploadedParts.sort((a, b) => a - b), [3, 4]);
  assert.deepEqual(
    store.calls.deleteChunk.map((c) => c.partNumber).sort((a, b) => a - b),
    [1, 2, 3, 4]
  );
  assert.deepEqual(store.calls.deleteUpload, [{ userId: 9, fileId: 1303 }]);
  assert.equal(store.uploads.size, 0);
  assert.equal(store.chunks.size, 0);
  assert.equal(progressEvents[0].pct, 50);
  assert.equal(progressEvents[progressEvents.length - 1].pct, 100);
  assert.deepEqual(statuses, ['reconciling', 'preparing', 'uploading', 'completing']);
});

test('CACHE-04: resumeCachedUpload rejects tampered cached chunk, wipes cache, and throws CACHE_INCOMPLETE', async () => {
  const file = makeFakeFile(PART_SIZE * 2, { fillByte: 0x21 });
  const tamperedFile = makeFakeFile(PART_SIZE * 2, { fillByte: 0x77 });
  const store = createFakeChunkStore();

  const serverParts = [];
  const allChunks = [];
  for (let i = 0; i < 2; i++) {
    const offset = i * PART_SIZE;
    const length = PART_SIZE;
    const md5 = await nodeMd5Base64(file.slice(offset, offset + length));
    serverParts.push({ part_number: i + 1, size: length, md5, etag: null });
    allChunks.push({ partNumber: i + 1, offset, length, md5 });
  }

  await store.saveChunks({ userId: 12, fileId: 1404, file: tamperedFile, chunks: allChunks });

  let putCalled = false;
  const engine = createUploadEngine({
    initUpload: async () => {
      throw new Error('unexpected initUpload');
    },
    getFile: async (fileId) => ({
      file: { id: fileId, name: file.name, size: file.size, status: 'uploading', part_size: PART_SIZE },
      parts: serverParts,
      uploadedParts: [],
    }),
    getPartUrl: async () => {
      throw new Error('getPartUrl must not be called for tampered cache');
    },
    putPart: async () => {
      putCalled = true;
      return { etag: '"never"' };
    },
    recordPart: async () => {
      throw new Error('recordPart must not be called for tampered cache');
    },
    completeUpload: async () => {
      throw new Error('completeUpload must not be called for tampered cache');
    },
    abortUpload: async () => {},
    computeMd5: nodeMd5Base64,
    isOnline: () => true,
    waitForOnline: async () => {},
    sleep: async () => {},
    chunkStore: store,
  });

  await assert.rejects(
    () => engine.resumeCachedUpload({ fileId: 1404, userId: 12 }),
    (err) => err?.code === 'CACHE_INCOMPLETE'
  );
  assert.equal(putCalled, false);
  assert.deepEqual(store.calls.deleteUpload, [{ userId: 12, fileId: 1404 }]);
  assert.equal(store.uploads.size, 0);
  assert.equal(store.chunks.size, 0);
});

test('CACHE-05: resumeCachedUpload rejects missing cached chunk, wipes cache, and throws CACHE_INCOMPLETE', async () => {
  const file = makeFakeFile(PART_SIZE * 2, { fillByte: 0x44 });
  const store = createFakeChunkStore();

  const serverParts = [];
  const chunk1Md5 = await nodeMd5Base64(file.slice(0, PART_SIZE));
  const chunk2Md5 = await nodeMd5Base64(file.slice(PART_SIZE, PART_SIZE * 2));
  serverParts.push({ part_number: 1, size: PART_SIZE, md5: chunk1Md5, etag: null });
  serverParts.push({ part_number: 2, size: PART_SIZE, md5: chunk2Md5, etag: null });

  // Only save chunk 1; chunk 2 is missing
  await store.saveChunks({
    userId: 15,
    fileId: 1505,
    file,
    chunks: [{ partNumber: 1, offset: 0, length: PART_SIZE, md5: chunk1Md5 }],
  });

  let putCalled = false;
  const engine = createUploadEngine({
    initUpload: async () => {
      throw new Error('unexpected initUpload');
    },
    getFile: async (fileId) => ({
      file: { id: fileId, name: file.name, size: file.size, status: 'uploading', part_size: PART_SIZE },
      parts: serverParts,
      uploadedParts: [],
    }),
    getPartUrl: async () => {
      throw new Error('getPartUrl must not be called for incomplete cache');
    },
    putPart: async () => {
      putCalled = true;
      return { etag: '"never"' };
    },
    recordPart: async () => {
      throw new Error('recordPart must not be called for incomplete cache');
    },
    completeUpload: async () => {
      throw new Error('completeUpload must not be called for incomplete cache');
    },
    abortUpload: async () => {},
    computeMd5: nodeMd5Base64,
    isOnline: () => true,
    waitForOnline: async () => {},
    sleep: async () => {},
    chunkStore: store,
  });

  await assert.rejects(
    () => engine.resumeCachedUpload({ fileId: 1505, userId: 15 }),
    (err) => err?.code === 'CACHE_INCOMPLETE'
  );
  assert.equal(putCalled, false);
  assert.deepEqual(store.calls.deleteUpload, [{ userId: 15, fileId: 1505 }]);
  assert.equal(store.uploads.size, 0);
  assert.equal(store.chunks.size, 0);
});

test('CACHE-06: cancel during active upload and background saveChunks aborts cache, waits for cleanup, and rejects with AbortError', async () => {
  const file = makeFakeFile(PART_SIZE);
  const store = createFakeChunkStore();
  const saveStarted = createDeferred();
  const saveFinish = createDeferred();
  const bgAborted = createDeferred();
  const putStarted = createDeferred();
  const events = [];
  let bgSignal = null;

  const originalSaveChunks = store.saveChunks;
  store.saveChunks = async (args) => {
    bgSignal = args.signal;
    bgSignal?.addEventListener('abort', () => bgAborted.resolve(), { once: true });
    await originalSaveChunks(args);
    saveStarted.resolve();
    await saveFinish.promise;
    if (args.signal?.aborted) {
      await store.deleteUpload({ userId: args.userId, fileId: args.fileId });
      events.push('saveChunks:cleaned');
      return false;
    }
    return true;
  };

  const engine = createUploadEngine({
    initUpload: async (payload) => ({
      file: { id: 1606, name: payload.name, size: payload.size, status: 'uploading', part_size: PART_SIZE },
      parts: payload.parts.map((p) => ({ part_number: p.partNumber, size: p.size, md5: p.md5, etag: null })),
      uploadedParts: [],
    }),
    getFile: async () => {
      throw new Error('unexpected getFile');
    },
    getPartUrl: async (_fileId, partNumber) => ({
      url: `https://b2.example/part/${partNumber}`,
      contentMd5: null,
    }),
    putPart: async ({ signal }) => {
      putStarted.resolve();
      await new Promise((_resolve, reject) => {
        if (signal?.aborted) {
          reject(new DOMException('Upload aborted', 'AbortError'));
          return;
        }
        signal?.addEventListener('abort', () => reject(new DOMException('Upload aborted', 'AbortError')), {
          once: true,
        });
      });
    },
    recordPart: async () => {
      throw new Error('recordPart must not be called after cancel');
    },
    completeUpload: async () => {
      throw new Error('completeUpload must not be called after cancel');
    },
    abortUpload: async () => {},
    computeMd5: nodeMd5Base64,
    isOnline: () => true,
    waitForOnline: async () => {},
    sleep: async () => {},
    chunkStore: store,
  });

  const controller = new AbortController();
  let uploadSettled = false;
  const uploadPromise = engine.uploadFile({ file, userId: 21, signal: controller.signal }).catch((err) => {
    uploadSettled = true;
    events.push('upload:rejected');
    throw err;
  });

  await Promise.all([saveStarted.promise, putStarted.promise]);
  controller.abort();
  await bgAborted.promise;

  // Give microtasks a turn to prove uploadFile waits for background saveChunks to settle
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(bgSignal.aborted, true);
  assert.equal(uploadSettled, false, 'uploadFile must wait for background saveChunks cleanup before rejecting');

  saveFinish.resolve();

  await assert.rejects(uploadPromise, (err) => err?.name === 'AbortError');
  assert.ok(events.indexOf('saveChunks:cleaned') < events.indexOf('upload:rejected'));
  assert.deepEqual(store.calls.deleteUpload, [{ userId: 21, fileId: 1606 }]);
  assert.equal(store.uploads.size, 0);
  assert.equal(store.chunks.size, 0);
});

test('CACHE-07: putPart starts immediately while saveChunks is pending, and deleteUpload runs strictly after aborted saveChunks settles', async () => {
  const file = makeFakeFile(PART_SIZE * 2);
  const store = createFakeChunkStore();
  const saveStarted = createDeferred();
  const saveFinish = createDeferred();
  const bgAborted = createDeferred();
  const events = [];
  let bgSignal = null;
  let putCount = 0;

  const originalSaveChunks = store.saveChunks;
  store.saveChunks = async (args) => {
    bgSignal = args.signal;
    bgSignal?.addEventListener('abort', () => bgAborted.resolve(), { once: true });
    events.push('saveChunks:start');
    saveStarted.resolve();
    await saveFinish.promise;
    // Simulate a late write happening right before settling to prove deleteUpload wipes it afterwards
    if (args.signal?.aborted) {
      await originalSaveChunks(args);
      events.push('saveChunks:settled');
      return false;
    }
    await originalSaveChunks(args);
    events.push('saveChunks:settled');
    return true;
  };

  const originalDeleteUpload = store.deleteUpload;
  store.deleteUpload = async (args) => {
    events.push(`deleteUpload:${args.fileId}`);
    return originalDeleteUpload(args);
  };

  const engine = createUploadEngine({
    initUpload: async (payload) => ({
      file: { id: 1707, name: payload.name, size: payload.size, status: 'uploading', part_size: PART_SIZE },
      parts: payload.parts.map((p) => ({ part_number: p.partNumber, size: p.size, md5: p.md5, etag: null })),
      uploadedParts: [],
    }),
    getFile: async () => {
      throw new Error('unexpected getFile');
    },
    getPartUrl: async (_fileId, partNumber) => ({
      url: `https://b2.example/part/${partNumber}`,
      contentMd5: null,
    }),
    putPart: async ({ url }) => {
      putCount++;
      const partNum = Number(url.split('/').pop());
      events.push(`putPart:${partNum}`);
      return { etag: `"etag-${partNum}"` };
    },
    recordPart: async (_fileId, part) => {
      events.push(`recordPart:${part.partNumber}`);
      return { part };
    },
    completeUpload: async (fileId) => {
      events.push(`completeUpload:${fileId}`);
      return { file: { id: fileId, status: 'ready', share_code: 'BG1707OK' } };
    },
    abortUpload: async () => {},
    computeMd5: nodeMd5Base64,
    isOnline: () => true,
    waitForOnline: async () => {},
    sleep: async () => {},
    chunkStore: store,
  });

  let uploadSettled = false;
  const uploadPromise = engine.uploadFile({ file, userId: 33 }).then((res) => {
    uploadSettled = true;
    return res;
  });

  await saveStarted.promise;
  // Wait for completeUpload to fire while saveChunks is STILL blocked on saveFinish
  await bgAborted.promise;

  assert.equal(putCount, 2, 'putPart must start and finish without waiting for saveChunks');
  assert.ok(events.includes('completeUpload:1707'));
  assert.equal(bgSignal.aborted, true, 'saveChunks must receive abort signal after completeUpload finishes');
  assert.equal(uploadSettled, false, 'uploadFile must wait for background saveChunks to settle before resolving');
  assert.equal(store.calls.deleteUpload.length, 0, 'deleteUpload must NOT run while saveChunks is still pending');

  saveFinish.resolve();
  const res = await uploadPromise;

  assert.equal(res.file.status, 'ready');
  assert.ok(events.indexOf('completeUpload:1707') < events.indexOf('saveChunks:settled'));
  assert.ok(events.indexOf('saveChunks:settled') < events.indexOf('deleteUpload:1707'));
  assert.deepEqual(store.calls.deleteUpload, [{ userId: 33, fileId: 1707 }]);
  assert.equal(store.uploads.size, 0);
  assert.equal(store.chunks.size, 0);
});
