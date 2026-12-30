export const PG_INT4_MAX = 2147483647;
export const PART_SIZE_BYTES = 8 * 1024 * 1024;
export const MAX_FILE_SIZE_BYTES = 500 * 1024 * 1024;
export const ALLOWED_EXPIRY_HOURS = new Set([1, 24, 168]);
export const USER_QUOTA_BYTES = 2 * 1024 * 1024 * 1024; // 2 GiB
export const GLOBAL_QUOTA_BYTES = Math.round(9.0 * 1024 * 1024 * 1024); // 9.0 GiB (~9.66 decimal GB)
export const QUOTA_LOCK_KEY = 73910421; // fixed 32-bit pg_advisory_xact_lock key

/**
 * Strictly parse a positive safe integer within [min, max].
 * Accepts safe integer numbers or digit-only strings (after trim).
 * Returns null for invalid types, decimals, trailing chars, or out-of-range values.
 */
export function parsePositiveInt(value, { min = 1, max = Number.MAX_SAFE_INTEGER, trim = true } = {}) {
  if (typeof value === 'number') {
    return Number.isSafeInteger(value) && value >= min && value <= max ? value : null;
  }

  if (typeof value === 'string') {
    const candidate = trim ? value.trim() : value;
    if (!/^\d+$/.test(candidate)) return null;
    const n = Number(candidate);
    return Number.isSafeInteger(n) && n >= min && n <= max ? n : null;
  }

  return null;
}

/**
 * Strictly parse a PostgreSQL INT4 file ID (1 .. 2147483647).
 */
export function parseFileId(rawId) {
  return parsePositiveInt(rawId, { min: 1, max: PG_INT4_MAX, trim: false });
}

/**
 * Normalize an MD5 digest from 32-char hex or canonical 24-char base64
 * into canonical base64 (16 raw bytes). Returns null if invalid.
 */
export function normalizePartMd5(rawMd5) {
  if (typeof rawMd5 !== 'string') return null;
  const trimmed = rawMd5.trim();

  if (/^[0-9a-fA-F]{32}$/.test(trimmed)) {
    return Buffer.from(trimmed, 'hex').toString('base64');
  }

  if (/^[A-Za-z0-9+/]{22}==$/.test(trimmed)) {
    const buf = Buffer.from(trimmed, 'base64');
    if (buf.length === 16 && buf.toString('base64') === trimmed) {
      return trimmed;
    }
  }

  return null;
}

/**
 * Validate a multipart upload manifest against totalSize and partSize.
 * Returns { parts: [{ partNumber, size, md5 }] } on success or { error } on failure.
 */
export function validatePartsManifest(parts, totalSize, partSize = PART_SIZE_BYTES) {
  if (!Number.isSafeInteger(totalSize) || totalSize < 1 || !Number.isSafeInteger(partSize) || partSize < 1) {
    return { error: 'Invalid total size or part size for manifest validation' };
  }

  const expectedCount = Math.ceil(totalSize / partSize);
  if (!Array.isArray(parts) || parts.length !== expectedCount) {
    return { error: `Expected ${expectedCount} part(s) in manifest` };
  }

  const normalizedParts = [];

  for (let i = 0; i < expectedCount; i++) {
    const item = parts[i];
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      return { error: `Invalid manifest entry for part ${i + 1}` };
    }

    const expectedPartNumber = i + 1;
    const expectedPartSize = i < expectedCount - 1 ? partSize : totalSize - i * partSize;

    const partNumber = parsePositiveInt(item.partNumber, { min: 1, max: 10000 });
    if (partNumber !== expectedPartNumber) {
      return { error: `Invalid partNumber at index ${i}: expected ${expectedPartNumber}` };
    }

    const size = parsePositiveInt(item.size, { min: 1, max: partSize });
    if (size !== expectedPartSize) {
      return { error: `Invalid size for part ${expectedPartNumber}: expected ${expectedPartSize}` };
    }

    const md5 = normalizePartMd5(item.md5);
    if (!md5) {
      return { error: `Invalid MD5 digest for part ${expectedPartNumber}` };
    }

    normalizedParts.push({ partNumber, size, md5 });
  }

  return { parts: normalizedParts };
}
