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

// A generous limit for every request, per IP. It stops floods and scripted abuse without
// getting in the way of normal use. /health is skipped so uptime checks are never blocked.
// The counter lives in memory, so it resets on restart and is per instance.
export function createApiLimiter(max = 600) {
  return rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: max,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    skip: (req) => req.path === '/health',
    handler: (_req, res) => {
      res.status(429).json({ error: 'Too many requests. Please wait a few minutes and try again.' });
    },
  });
}

// A tighter limit for sensitive admin actions (creating and deleting accounts), per IP.
export function createAdminWriteLimiter(max = 60) {
  return rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: max,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    handler: (_req, res) => {
      res.status(429).json({ error: 'Too many account changes. Please wait a few minutes and try again.' });
    },
  });
}