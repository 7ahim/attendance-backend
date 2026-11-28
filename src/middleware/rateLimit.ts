import rateLimit from 'express-rate-limit';

// Limits failed login attempts per IP. Successful logins are not counted.
// The counter lives in memory, so it resets on restart and is per instance.
export function createLoginLimiter(maxFailures = 10) {
  return rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: maxFailures,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    skipSuccessfulRequests: true,
    handler: (_req, res) => {
      res.status(429).json({ error: 'Too many login attempts. Try again later.' });
    },
  });
}
