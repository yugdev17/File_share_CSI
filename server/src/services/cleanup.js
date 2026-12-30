import { pool } from '../config/db.js';
import * as defaultStorage from './storage.js';

export const DEFAULT_CLEANUP_INTERVAL_MS = 15 * 60 * 1000;
export const ABANDONED_UPLOAD_HOURS = 24;

function isNotFoundError(err) {
  return (
    err?.name === 'NotFound' ||
    err?.name === 'NoSuchKey' ||
    err?.Code === 'NotFound' ||
    err?.Code === 'NoSuchKey' ||
    err?.$metadata?.httpStatusCode === 404
  );
}

function isNoSuchUploadError(err) {
  return (
    err?.name === 'NoSuchUpload' ||
    err?.Code === 'NoSuchUpload' ||
    /NoSuchUpload/i.test(err?.message || '')
  );
}

/**
 * Execute one cleanup pass:
 * - Phase A: Abort abandoned `uploading` uploads older than `abandonedHours`
 * - Phase B: Transition due `ready` files to `expired`
 * - Phase C: Delete B2 objects for `expired` and `revoked` files with `storage_deleted_at IS NULL`
 */
export async function runCleanup({
  dbPool = pool,
  storage = defaultStorage,
  abandonedHours = ABANDONED_UPLOAD_HOURS,
} = {}) {
  let abortedUploads = 0;
  let expiredFiles = 0;
  let deletedObjects = 0;
  let errors = 0;

  // Phase A: Abort abandoned uploading files
  const abandonedRes = await dbPool.query(
    `SELECT id, owner_id, storage_key, upload_id
     FROM files
     WHERE status = 'uploading' AND created_at < NOW() - $1 * interval '1 hour'`,
    [abandonedHours]
  );

  for (const row of abandonedRes.rows) {
    const claimRes = await dbPool.query(
      `UPDATE files
       SET status = 'failed'
       WHERE id = $1 AND status = 'uploading'
       RETURNING id`,
      [row.id]
    );
    if (claimRes.rows.length === 0) {
      continue;
    }

    if (row.upload_id) {
      try {
        await storage.abortMultipartUpload({ key: row.storage_key, uploadId: row.upload_id });
      } catch (err) {
        if (isNoSuchUploadError(err) || isNotFoundError(err)) {
          console.warn('Cleanup abort already absent:', err?.message);
        } else {
          console.warn('Cleanup abortMultipartUpload failed:', err?.message);
          errors += 1;
        }
      }
    }

    try {
      await dbPool.query(
        "INSERT INTO transfer_history (file_id, user_id, type, result) VALUES ($1, $2, 'upload', 'failed')",
        [row.id, row.owner_id]
      );
    } catch (histErr) {
      console.warn('Cleanup history insert failed:', histErr?.message);
    }

    abortedUploads += 1;
  }

  // Phase B: Mark due ready files as expired
  const expireRes = await dbPool.query(
    `UPDATE files
     SET status = 'expired'
     WHERE status = 'ready' AND expires_at IS NOT NULL AND expires_at <= NOW()
     RETURNING id`
  );
  expiredFiles = expireRes.rows.length;

  // Phase C: Delete B2 objects for expired and revoked files
  const deleteCandidatesRes = await dbPool.query(
    `SELECT id, storage_key
     FROM files
     WHERE status IN ('expired', 'revoked') AND storage_deleted_at IS NULL`
  );

  for (const row of deleteCandidatesRes.rows) {
    let deleted = false;
    try {
      await storage.deleteObject({ key: row.storage_key });
      deleted = true;
    } catch (err) {
      if (isNotFoundError(err)) {
        console.warn('Cleanup deleteObject already absent:', err?.message);
        deleted = true;
      } else {
        console.warn('Cleanup deleteObject failed:', err?.message);
        errors += 1;
      }
    }

    if (deleted) {
      await dbPool.query(
        'UPDATE files SET storage_deleted_at = NOW() WHERE id = $1',
        [row.id]
      );
      deletedObjects += 1;
    }
  }

  return { abortedUploads, expiredFiles, deletedObjects, errors };
}

/**
 * Create a cleanup runner with an in-process overlap guard.
 */
export function createCleanupRunner({
  dbPool = pool,
  storage = defaultStorage,
  intervalMs = DEFAULT_CLEANUP_INTERVAL_MS,
  abandonedHours = ABANDONED_UPLOAD_HOURS,
} = {}) {
  let running = false;

  async function runOnce() {
    if (running) {
      return { skipped: true };
    }
    running = true;
    try {
      return await runCleanup({ dbPool, storage, abandonedHours });
    } finally {
      running = false;
    }
  }

  function start() {
    void runOnce().catch((err) => console.error('Cleanup startup error:', err));
    const timer = setInterval(() => {
      void runOnce().catch((err) => console.error('Cleanup interval error:', err));
    }, intervalMs);
    timer.unref?.();

    return {
      stop: () => clearInterval(timer),
      runOnce,
    };
  }

  return { runOnce, start };
}

export function startCleanupScheduler(opts) {
  return createCleanupRunner(opts).start();
}
