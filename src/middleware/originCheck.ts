import { RequestHandler } from 'express';
import { env } from '../config/env';
import { HttpError } from '../utils/httpError';

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

// CSRF defence for cookie auth: a browser always sends Origin on cross-site POST/PUT/PATCH/DELETE.
// If it is present it must be one of our allowed frontends. Requests with no Origin
// (curl, server-to-server) cannot be CSRF attacks because they carry no browser cookies.
export const originCheck: RequestHandler = (req, _res, next) => {
  if (SAFE_METHODS.has(req.method)) {
    next();
    return;
  }
  const origin = req.get('origin');
  if (origin !== undefined && !env.CORS_ORIGIN.includes(origin)) {
    throw new HttpError(403, 'Origin not allowed');
  }
  next();
};
