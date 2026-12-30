import { randomInt } from 'crypto';

export const SHARE_CODE_ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';
export const SHARE_CODE_LENGTH = 8;

export function generateShareCode(length = SHARE_CODE_LENGTH) {
  const result = [];
  for (let i = 0; i < length; i++) {
    result.push(SHARE_CODE_ALPHABET[randomInt(0, SHARE_CODE_ALPHABET.length)]);
  }
  return result.join('');
}
