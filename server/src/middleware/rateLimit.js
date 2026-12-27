import rateLimit from 'express-rate-limit';

// Rate limit login: 10 requests per minute per IP
export const loginLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 10,
  message: 'Too many login attempts. Try again in a minute.',
});

// Rate limit code lookups: 10 requests per minute per IP
export const codeLookupLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 10,
  message: 'Too many code lookups. Try again in a minute.',
});
