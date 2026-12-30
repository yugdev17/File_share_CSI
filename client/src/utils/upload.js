import SparkMD5 from 'spark-md5';
import {
  initUpload,
  getFile,
  getPartUrl,
  recordPart,
  completeUpload,
  abortUpload,
} from '@/api/client';
import {
  PART_SIZE,
  MAX_FILE_SIZE,
  formatBytes,
  createAbortError,
  createUploadEngine,
} from './uploadCore';
import { browserChunkStore } from './uploadCache';

const XHR_PART_TIMEOUT_MS = 180_000;

export async function computeChunkMD5(chunk) {
  const arrayBuffer = await chunk.arrayBuffer();
  const rawBinary = SparkMD5.ArrayBuffer.hash(arrayBuffer, true);
  return btoa(rawBinary);
}

function putPartWithXHR({ url, blob, contentMd5, signal, onUploadProgress }) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(createAbortError());
      return;
    }

    const xhr = new XMLHttpRequest();
    let settled = false;

    const cleanup = () => {
      signal?.removeEventListener('abort', handleAbort);
    };

    const settleResolve = (value) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(value);
    };

    const settleReject = (err) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(err);
    };

    const handleAbort = () => {
      xhr.abort();
    };

    signal?.addEventListener('abort', handleAbort, { once: true });

    xhr.upload.onprogress = (e) => {
      if (!settled && e.lengthComputable) {
        onUploadProgress?.(e.loaded, e.total);
      }
    };

    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        const etag = xhr.getResponseHeader('ETag');
        if (!etag) {
          const err = new Error(
            'Object store did not return ETag header. Ensure bucket CORS exposes ETag (ExposeHeaders: ["ETag"]).'
          );
          err.nonRetryable = true;
          settleReject(err);
          return;
        }
        settleResolve({ etag });
        return;
      }

      if (xhr.status === 400) {
        const err = new Error('Integrity check failed (corrupted data rejected by storage)');
        err.status = 400;
        err.responseText = xhr.responseText || '';
        err.nonRetryable = true;
        settleReject(err);
        return;
      }

      const err = new Error(`Object store rejected part upload: ${xhr.status}`);
      err.status = xhr.status;
      err.responseText = xhr.responseText || '';
      settleReject(err);
    };

    xhr.onerror = () => {
      const err = new Error('Network error while uploading part');
      err.isNetworkError = true;
      settleReject(err);
    };

    xhr.ontimeout = () => {
      const err = new Error('Timed out while uploading part');
      err.status = 408;
      err.isNetworkError = true;
      settleReject(err);
    };

    xhr.onabort = () => {
      settleReject(createAbortError());
    };

    try {
      xhr.open('PUT', url, true);
      xhr.timeout = XHR_PART_TIMEOUT_MS;
      xhr.setRequestHeader('Content-MD5', contentMd5);
      xhr.send(blob);
    } catch (err) {
      settleReject(err);
    }
  });
}

function isOnline() {
  return typeof navigator === 'undefined' ? true : navigator.onLine !== false;
}

function waitForOnline(signal) {
  if (isOnline()) {
    return Promise.resolve();
  }
  if (signal?.aborted) {
    return Promise.reject(createAbortError());
  }

  return new Promise((resolve, reject) => {
    const cleanup = () => {
      window.removeEventListener('online', handleOnline);
      signal?.removeEventListener('abort', handleAbort);
    };

    const handleOnline = () => {
      cleanup();
      resolve();
    };

    const handleAbort = () => {
      cleanup();
      reject(createAbortError());
    };

    window.addEventListener('online', handleOnline, { once: true });
    signal?.addEventListener('abort', handleAbort, { once: true });
  });
}

function sleepWithAbort(ms, signal) {
  if (signal?.aborted) {
    return Promise.reject(createAbortError());
  }

  return new Promise((resolve, reject) => {
    const handleAbort = () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', handleAbort);
      reject(createAbortError());
    };

    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', handleAbort);
      resolve();
    }, ms);

    signal?.addEventListener('abort', handleAbort, { once: true });
  });
}

const engine = createUploadEngine({
  initUpload,
  getFile,
  getPartUrl,
  recordPart,
  completeUpload,
  abortUpload,
  putPart: putPartWithXHR,
  computeMd5: computeChunkMD5,
  isOnline,
  waitForOnline,
  sleep: sleepWithAbort,
  chunkStore: browserChunkStore,
});

export { PART_SIZE, MAX_FILE_SIZE, formatBytes };
export const uploadFile = engine.uploadFile;
export const resumeUpload = engine.resumeUpload;
export const resumeCachedUpload = engine.resumeCachedUpload;
