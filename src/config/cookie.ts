import { CookieOptions } from 'express';
import { env } from './env';

export const COOKIE_NAME = 'token';

// httpOnly: JavaScript in the browser cannot read the token (limits XSS damage).
// secure: HTTPS only in production. sameSite: configured by COOKIE_SAMESITE.
export const cookieOptions: CookieOptions = {
  httpOnly: true,
  secure: env.NODE_ENV === 'production',
  sameSite: env.COOKIE_SAMESITE,
  path: '/',
};

export const cookieMaxAgeMs = env.JWT_EXPIRES_IN_HOURS * 60 * 60 * 1000;
