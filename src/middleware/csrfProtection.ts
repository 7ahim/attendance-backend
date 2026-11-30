import { RequestHandler } from 'express';
import { HttpError } from '../utils/httpError';

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

// Name and value of the header our frontend adds to every request that changes data.
export const CSRF_HEADER = 'x-requested-with';
export const CSRF_HEADER_VALUE = 'XMLHttpRequest';

// CSRF protection for cookie auth, using the "custom request header" technique.
// A web page on another site cannot add a custom header to a request without first passing the
// browser's CORS preflight, and our CORS setup only allows our own frontends. So a request that
// changes data from a browser (it always carries an Origin header) must carry this header.
// Requests with no Origin (curl, server-to-server) are not browser requests and carry no
// browser cookies, so they are not a CSRF risk. This works together with originCheck.
export const csrfProtection: RequestHandler = (req, _res, next) => {
  if (SAFE_METHODS.has(req.method) || req.get('origin') === undefined) {
    next();
    return;
  }
  if (req.get(CSRF_HEADER) !== CSRF_HEADER_VALUE) {
    throw new HttpError(403, 'Missing CSRF header');
  }
  next();
};