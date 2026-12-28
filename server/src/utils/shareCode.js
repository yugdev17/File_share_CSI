import { randomBytes } from 'crypto';

const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

export function generateShareCode(length = 8) {
  const buffer = randomBytes(length);
  const result = [];
  for (let i = 0; i < length; i++) {
    const idx = buffer.readUInt8(i) % ALPHABET.length;
    result.push(ALPHABET[idx]);
  }
  return result.join('');
}
