export const PG_INT4_MAX = 2147483647;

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
