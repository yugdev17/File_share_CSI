export const PART_SIZE = 8 * 1024 * 1024; // 8 MiB
export const MAX_FILE_SIZE = 500 * 1024 * 1024; // 500 MiB
export const MAX_CONCURRENCY = 3;
export const MAX_PART_RETRIES = 5;
export const BASE_RETRY_DELAY_MS = 500;
export const MAX_RETRY_DELAY_MS = 15000;

export function formatBytes(bytes) {
  const num = Number(bytes);
  if (!Number.isFinite(num) || num <= 0) return '0 Bytes';
  const k = 1024;
  const sizes = ['Bytes', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.max(0, Math.min(Math.floor(Math.log(num) / Math.log(k)), sizes.length - 1));
  return parseFloat((num / Math.pow(k, i)).toFixed(2)) + ' ' + sizes[i];
}

export function createAbortError() {
  return new DOMException('Upload aborted', 'AbortError');
}

export function isAbortError(err) {
  return Boolean(
    err && (err.name === 'AbortError' || err.name === 'CanceledError' || err.code === 'ERR_CANCELED')
  );
}

export function computeRetryDelayMs(
  attempt,
  {
    baseDelayMs = BASE_RETRY_DELAY_MS,
    maxDelayMs = MAX_RETRY_DELAY_MS,
    randomFn = Math.random,
  } = {}
) {
  const exp = Math.min(maxDelayMs, baseDelayMs * Math.pow(2, Math.max(0, attempt - 1)));
  return Math.round(exp * (0.5 + randomFn() * 0.5));
}

export function isRetryablePartError(err) {
  if (!err || isAbortError(err) || err.nonRetryable === true) {
    return false;
  }
  const status = err.status ?? err.response?.status;
  if (status === 401 || status === 404 || status === 409) {
    return false;
  }
  if (status === 400) {
    // Both backend 400 and B2 400 BadDigest are non-retryable
    return false;
  }
  if (err.isNetworkError || status === undefined || status === 0) {
    return true;
  }
  if (status === 403 || status === 408 || status === 429 || (status >= 500 && status <= 599)) {
    return true;
  }
  return false;
}

function isNonRetryableStatusError(err) {
  if (!err || err.nonRetryable === true) {
    return true;
  }
  const status = err.status ?? err.response?.status;
  return status === 400 || status === 401 || status === 404 || status === 409;
}

export async function buildFileManifest(
  file,
  { partSize = PART_SIZE, computeMd5, signal, onHashProgress } = {}
) {
  const allChunks = [];
  const manifestParts = [];
  const totalParts = Math.ceil(file.size / partSize);
  let offset = 0;
  let partNumber = 1;

  while (offset < file.size) {
    if (signal?.aborted) {
      throw createAbortError();
    }
    const length = Math.min(partSize, file.size - offset);
    const chunkBlob = file.slice(offset, offset + length);
    const md5 = await computeMd5(chunkBlob);
    if (signal?.aborted) {
      throw createAbortError();
    }
    manifestParts.push({ partNumber, size: length, md5 });
    allChunks.push({ partNumber, offset, length, md5 });
    onHashProgress?.(Math.round((partNumber / totalParts) * 100));
    offset += partSize;
    partNumber++;
  }

  return { allChunks, manifestParts };
}

function validateFileSize(file) {
  if (!file || file.size <= 0) {
    throw new Error('File cannot be empty (0 bytes)');
  }
  if (file.size > MAX_FILE_SIZE) {
    throw new Error('File must be 500 MB or smaller');
  }
}

export function createUploadEngine({
  initUpload,
  getFile,
  getPartUrl,
  recordPart,
  completeUpload,
  abortUpload,
  putPart,
  computeMd5,
  isOnline,
  waitForOnline,
  sleep,
  chunkStore = null,
  randomFn = Math.random,
  maxConcurrency = MAX_CONCURRENCY,
  maxRetries = MAX_PART_RETRIES,
  baseRetryDelayMs = BASE_RETRY_DELAY_MS,
  maxRetryDelayMs = MAX_RETRY_DELAY_MS,
}) {
  const safeDeleteCachedUpload = async (userId, fileId) => {
    if (!chunkStore || userId == null || fileId == null) return;
    try {
      await chunkStore.deleteUpload?.({ userId, fileId });
    } catch {
      // Cache cleanup failure must never fail an upload
    }
  };

  const safeDeleteCachedChunk = async (userId, fileId, partNumber) => {
    if (!chunkStore || userId == null || fileId == null || partNumber == null) return;
    try {
      await chunkStore.deleteChunk?.({ userId, fileId, partNumber });
    } catch {
      // Cache cleanup failure must never fail an upload
    }
  };

  function startBackgroundCache({
    userId,
    fileId,
    file,
    pendingChunks,
    completedPartNumbers,
    signal,
  }) {
    if (
      !chunkStore ||
      userId == null ||
      !file ||
      !Array.isArray(pendingChunks) ||
      pendingChunks.length === 0
    ) {
      return { stopAndAwait: async () => {} };
    }

    const bgController = new AbortController();
    const onCallerAbort = () => bgController.abort();
    if (signal) {
      if (signal.aborted) {
        bgController.abort();
      } else {
        signal.addEventListener('abort', onCallerAbort, { once: true });
      }
    }

    const bgPromise = Promise.resolve()
      .then(() =>
        chunkStore.saveChunks?.({
          userId,
          fileId,
          file,
          chunks: pendingChunks,
          signal: bgController.signal,
          shouldSkipPart: (partNumber) => completedPartNumbers.has(partNumber),
        })
      )
      .catch(() => false);

    return {
      stopAndAwait: async (shouldAbort = true) => {
        if (shouldAbort && !bgController.signal.aborted) {
          bgController.abort();
        }
        try {
          await bgPromise;
        } finally {
          signal?.removeEventListener('abort', onCallerAbort);
        }
      },
    };
  }

  async function runPartUploads({
    file,
    fileId,
    userId = null,
    totalBytes,
    allChunks,
    uploadedPartNumbers,
    getChunkBlob,
    cacheFileInBackground = false,
    onProgress,
    onStatusChange,
    signal,
  }) {
    const effectiveTotalBytes = Number.isFinite(totalBytes) ? totalBytes : file?.size || 0;
    const readBlob =
      getChunkBlob || ((chunk) => file.slice(chunk.offset, chunk.offset + chunk.length));
    const totalParts = allChunks.length;
    const partLoadedBytes = new Map();
    const completedPartNumbers = new Set(uploadedPartNumbers);

    for (const chunk of allChunks) {
      partLoadedBytes.set(
        chunk.partNumber,
        uploadedPartNumbers.has(chunk.partNumber) ? chunk.length : 0
      );
    }

    let completedParts = completedPartNumbers.size;
    let lastStatus = 'uploading';

    const emitStatus = (nextStatus) => {
      if (lastStatus !== nextStatus) {
        lastStatus = nextStatus;
        onStatusChange?.(nextStatus);
      }
    };

    const emitProgress = () => {
      let uploadedBytes = 0;
      for (const bytes of partLoadedBytes.values()) {
        uploadedBytes += bytes;
      }
      const pct =
        effectiveTotalBytes > 0
          ? Math.min(99, Math.floor((uploadedBytes / effectiveTotalBytes) * 100))
          : 0;
      onProgress?.(pct, {
        uploadedBytes,
        totalBytes: effectiveTotalBytes,
        completedParts,
        totalParts,
      });
    };

    // Emit immediately so resumed uploads start at their true already-uploaded percentage
    emitProgress();

    const pendingChunks = allChunks.filter((c) => !uploadedPartNumbers.has(c.partNumber));

    const ensureOnline = async (activeSignal, resumeStatus = 'uploading') => {
      if (activeSignal?.aborted) {
        throw createAbortError();
      }
      if (!isOnline()) {
        emitStatus('paused');
        while (!isOnline()) {
          await waitForOnline(activeSignal);
          if (activeSignal?.aborted) {
            throw createAbortError();
          }
        }
        emitStatus(resumeStatus);
      }
    };

    const retryLoop = async (
      fn,
      { activeSignal, onBeforeRetry, retryLimit = maxRetries, resumeStatus = 'uploading' }
    ) => {
      let attempt = 0;
      while (true) {
        if (activeSignal?.aborted) {
          throw createAbortError();
        }
        await ensureOnline(activeSignal, resumeStatus);
        try {
          return await fn();
        } catch (err) {
          if (isAbortError(err) || activeSignal?.aborted) {
            throw createAbortError();
          }
          if (!isOnline() && !isNonRetryableStatusError(err)) {
            onBeforeRetry?.();
            await ensureOnline(activeSignal, resumeStatus);
            continue;
          }
          if (!isRetryablePartError(err)) {
            throw err;
          }
          attempt++;
          if (attempt > retryLimit) {
            throw err;
          }
          onBeforeRetry?.();
          const delay = computeRetryDelayMs(attempt, {
            baseDelayMs: baseRetryDelayMs,
            maxDelayMs: maxRetryDelayMs,
            randomFn,
          });
          await sleep(delay, activeSignal);
        }
      }
    };

    if (signal?.aborted) {
      throw createAbortError();
    }

    const bgCache =
      cacheFileInBackground && chunkStore && userId != null && file && pendingChunks.length > 0
        ? startBackgroundCache({
            userId,
            fileId,
            file,
            pendingChunks,
            completedPartNumbers,
            signal,
          })
        : { stopAndAwait: async () => {} };

    try {
      if (pendingChunks.length > 0) {
        const poolController = new AbortController();
        const onCallerAbort = () => poolController.abort();
        signal?.addEventListener('abort', onCallerAbort, { once: true });

        let nextIndex = 0;
        let fatalError = null;

        const worker = async () => {
          while (!poolController.signal.aborted) {
            const idx = nextIndex++;
            if (idx >= pendingChunks.length) {
              return;
            }
            const chunk = pendingChunks[idx];

            try {
              const { effectiveMd5, etag } = await retryLoop(
                async () => {
                  const { url, contentMd5 } = await getPartUrl(fileId, chunk.partNumber, {
                    signal: poolController.signal,
                  });
                  const md5ToUse = contentMd5 || chunk.md5;
                  const chunkBlob = await readBlob(chunk);

                  const putResult = await putPart({
                    url,
                    blob: chunkBlob,
                    contentMd5: md5ToUse,
                    signal: poolController.signal,
                    onUploadProgress: (loaded) => {
                      partLoadedBytes.set(
                        chunk.partNumber,
                        Math.min(chunk.length, Math.max(0, loaded))
                      );
                      emitProgress();
                    },
                  });

                  const returnedEtag = putResult?.etag;
                  if (!returnedEtag) {
                    const etagErr = new Error(
                      'Object store did not return ETag header. Ensure bucket CORS exposes ETag (ExposeHeaders: ["ETag"]).'
                    );
                    etagErr.nonRetryable = true;
                    throw etagErr;
                  }

                  partLoadedBytes.set(chunk.partNumber, chunk.length);
                  emitProgress();
                  return { effectiveMd5: md5ToUse, etag: returnedEtag };
                },
                {
                  activeSignal: poolController.signal,
                  onBeforeRetry: () => {
                    partLoadedBytes.set(chunk.partNumber, 0);
                    emitProgress();
                  },
                }
              );

              // Retry recording the same ETag independently so we never re-upload an 8 MiB chunk
              await retryLoop(
                () =>
                  recordPart(
                    fileId,
                    {
                      partNumber: chunk.partNumber,
                      size: chunk.length,
                      md5: effectiveMd5,
                      etag,
                    },
                    { signal: poolController.signal }
                  ),
                { activeSignal: poolController.signal }
              );

              completedPartNumbers.add(chunk.partNumber);
              await safeDeleteCachedChunk(userId, fileId, chunk.partNumber);

              completedParts++;
              emitProgress();
            } catch (err) {
              if (!fatalError || signal?.aborted) {
                fatalError = signal?.aborted ? createAbortError() : err;
              }
              poolController.abort();
              return;
            }
          }
        };

        const workerCount = Math.min(maxConcurrency, pendingChunks.length);
        const workers = Array.from({ length: workerCount }, () => worker());

        try {
          await Promise.all(workers);
        } finally {
          signal?.removeEventListener('abort', onCallerAbort);
        }

        if (signal?.aborted) {
          throw createAbortError();
        }
        if (fatalError) {
          throw fatalError;
        }
      }

      if (signal?.aborted) {
        throw createAbortError();
      }

      emitStatus('completing');
      const result = await retryLoop(
        () => completeUpload(fileId, { signal }),
        {
          activeSignal: signal,
          retryLimit: Math.min(3, maxRetries),
          resumeStatus: 'completing',
        }
      );

      await bgCache.stopAndAwait(true);
      await safeDeleteCachedUpload(userId, fileId);
      onProgress?.(100, {
        uploadedBytes: effectiveTotalBytes,
        totalBytes: effectiveTotalBytes,
        completedParts: totalParts,
        totalParts,
      });
      return result;
    } catch (err) {
      await bgCache.stopAndAwait(true);
      if (isAbortError(err) || signal?.aborted) {
        throw createAbortError();
      }
      throw err;
    }
  }

  async function uploadFile({
    file,
    userId = null,
    expiresInHours = 24,
    idempotencyKey: providedKey,
    onProgress,
    onHashProgress,
    onStatusChange,
    onInit,
    signal,
  }) {
    validateFileSize(file);

    const idempotencyKey = providedKey || crypto.randomUUID();
    onStatusChange?.('preparing');

    const { allChunks, manifestParts } = await buildFileManifest(file, {
      partSize: PART_SIZE,
      computeMd5,
      signal,
      onHashProgress,
    });

    if (signal?.aborted) {
      throw createAbortError();
    }

    // Do NOT pass signal to initUpload so early cancel still learns whether a fileId was created
    let upload;
    try {
      upload = await initUpload({
        name: file.name,
        size: file.size,
        mimeType: file.type || 'application/octet-stream',
        partSize: PART_SIZE,
        idempotencyKey,
        expiresInHours,
        parts: manifestParts,
      });
    } catch (err) {
      if (signal?.aborted) {
        throw createAbortError();
      }
      throw err;
    }

    const fileRecord = upload?.file;
    const fileId = fileRecord?.id;
    if (!fileId) {
      throw new Error('Server did not return a file ID on upload init.');
    }

    if (signal?.aborted) {
      try {
        await abortUpload?.(fileId);
      } catch {
        // Best-effort cleanup of newly created server upload on early cancel
      }
      throw createAbortError();
    }

    onInit?.(fileRecord);

    const uploadedPartNumbers = new Set(
      (upload.uploadedParts || []).map((p) => Number(p.part_number))
    );

    onStatusChange?.('uploading');
    return runPartUploads({
      file,
      fileId,
      userId,
      totalBytes: file.size,
      allChunks,
      uploadedPartNumbers,
      cacheFileInBackground: true,
      onProgress,
      onStatusChange,
      signal,
    });
  }

  async function resumeUpload({
    fileId,
    file,
    userId = null,
    onProgress,
    onHashProgress,
    onStatusChange,
    onInit,
    signal,
  }) {
    validateFileSize(file);

    onStatusChange?.('reconciling');
    const state = await getFile(fileId, { signal });

    if (state?.file?.status === 'ready') {
      await safeDeleteCachedUpload(userId, fileId);
      onProgress?.(100, {
        uploadedBytes: file.size,
        totalBytes: file.size,
        completedParts: 1,
        totalParts: 1,
      });
      return { file: state.file };
    }

    if (state?.file?.status !== 'uploading') {
      await safeDeleteCachedUpload(userId, fileId);
      throw new Error(`Upload cannot be resumed (status: ${state?.file?.status || 'unknown'})`);
    }

    if (Number(state.file.size) !== file.size) {
      throw new Error(
        'Selected file does not match the unfinished upload (file size mismatch). Please select the exact same file to resume.'
      );
    }

    onStatusChange?.('preparing');
    const partSize = Number(state.file.part_size) || PART_SIZE;
    const { allChunks, manifestParts } = await buildFileManifest(file, {
      partSize,
      computeMd5,
      signal,
      onHashProgress,
    });

    const serverParts = [...(state.parts || [])].sort(
      (a, b) => Number(a.part_number) - Number(b.part_number)
    );

    const matchesManifest =
      serverParts.length === manifestParts.length &&
      manifestParts.every((part, idx) => {
        const row = serverParts[idx];
        return (
          Number(row.part_number) === part.partNumber &&
          Number(row.size) === part.size &&
          row.md5 === part.md5
        );
      });

    if (!matchesManifest) {
      throw new Error(
        'Selected file does not match the original upload (checksum mismatch). Please select the exact same file to resume.'
      );
    }

    const uploadedPartNumbers = new Set([
      ...(state.uploadedParts || []).map((p) => Number(p.part_number)),
      ...serverParts.filter((p) => Boolean(p.etag)).map((p) => Number(p.part_number)),
    ]);

    if (signal?.aborted) {
      throw createAbortError();
    }

    onInit?.(state.file);

    onStatusChange?.('uploading');

    return runPartUploads({
      file,
      fileId,
      userId,
      totalBytes: file.size,
      allChunks,
      uploadedPartNumbers,
      cacheFileInBackground: true,
      onProgress,
      onStatusChange,
      signal,
    });
  }

  async function resumeCachedUpload({
    fileId,
    userId,
    onProgress,
    onHashProgress,
    onStatusChange,
    onInit,
    signal,
  }) {
    const createCacheIncompleteError = (message, { nonRetryable = false } = {}) => {
      const err = new Error(message);
      err.code = 'CACHE_INCOMPLETE';
      if (nonRetryable) {
        err.nonRetryable = true;
      }
      return err;
    };

    if (!chunkStore || userId == null) {
      throw createCacheIncompleteError(
        'Cached upload data is unavailable. Please re-select the original file to resume.'
      );
    }

    onStatusChange?.('reconciling');
    const state = await getFile(fileId, { signal });

    if (state?.file?.status === 'ready') {
      await safeDeleteCachedUpload(userId, fileId);
      const readySize = Number(state.file.size) || 0;
      onProgress?.(100, {
        uploadedBytes: readySize,
        totalBytes: readySize,
        completedParts: 1,
        totalParts: 1,
      });
      return { file: state.file };
    }

    if (state?.file?.status !== 'uploading') {
      await safeDeleteCachedUpload(userId, fileId);
      throw new Error(`Upload cannot be resumed (status: ${state?.file?.status || 'unknown'})`);
    }

    const serverParts = [...(state.parts || [])].sort(
      (a, b) => Number(a.part_number) - Number(b.part_number)
    );

    const uploadedPartNumbers = new Set([
      ...(state.uploadedParts || []).map((p) => Number(p.part_number)),
      ...serverParts.filter((p) => Boolean(p.etag)).map((p) => Number(p.part_number)),
    ]);

    for (const partNumber of uploadedPartNumbers) {
      await safeDeleteCachedChunk(userId, fileId, partNumber);
    }

    const allChunks = serverParts.map((p) => ({
      partNumber: Number(p.part_number),
      length: Number(p.size),
      md5: p.md5,
    }));

    const pendingChunks = allChunks.filter((c) => !uploadedPartNumbers.has(c.partNumber));
    if (pendingChunks.length > 0) {
      onStatusChange?.('preparing');
      for (let i = 0; i < pendingChunks.length; i++) {
        if (signal?.aborted) {
          throw createAbortError();
        }
        const chunk = pendingChunks[i];
        let blob = null;
        try {
          blob = await chunkStore.getChunk({ userId, fileId, partNumber: chunk.partNumber });
        } catch {
          blob = null;
        }
        let hashMatches = false;
        if (blob && Number(blob.size) === chunk.length) {
          try {
            hashMatches = (await computeMd5(blob)) === chunk.md5;
          } catch {
            hashMatches = false;
          }
        }
        if (signal?.aborted) {
          throw createAbortError();
        }
        if (!hashMatches) {
          await safeDeleteCachedUpload(userId, fileId);
          throw createCacheIncompleteError(
            'Cached upload data is unavailable or corrupted. Please re-select the original file to resume.'
          );
        }
        onHashProgress?.(Math.round(((i + 1) / pendingChunks.length) * 100));
      }
    }

    if (signal?.aborted) {
      throw createAbortError();
    }

    onInit?.(state.file);
    onStatusChange?.('uploading');

    return runPartUploads({
      file: null,
      fileId,
      userId,
      totalBytes: Number(state.file.size),
      allChunks,
      uploadedPartNumbers,
      getChunkBlob: async (chunk) => {
        let blob = null;
        try {
          blob = await chunkStore.getChunk({ userId, fileId, partNumber: chunk.partNumber });
        } catch {
          blob = null;
        }
        if (!blob || Number(blob.size) !== chunk.length) {
          await safeDeleteCachedUpload(userId, fileId);
          throw createCacheIncompleteError(
            'Cached upload chunk is no longer available. Please re-select the original file to resume.',
            { nonRetryable: true }
          );
        }
        return blob;
      },
      cacheFileInBackground: false,
      onProgress,
      onStatusChange,
      signal,
    });
  }

  return { uploadFile, resumeUpload, resumeCachedUpload };
}
