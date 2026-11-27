import { ErrorRequestHandler, RequestHandler } from 'express';
import { ZodError } from 'zod';
import { env } from '../config/env';
import { HttpError } from '../utils/httpError';

export const notFoundHandler: RequestHandler = (_req, res) => {
  res.status(404).json({ error: 'Not found' });
};

function isInvalidJsonError(err: unknown): boolean {
  return (
    typeof err === 'object' &&
    err !== null &&
    (err as { type?: string }).type === 'entity.parse.failed'
  );
}

// Express recognises an error handler by its 4 arguments, so _next must stay.
export const errorHandler: ErrorRequestHandler = (err, _req, res, _next) => {
  if (err instanceof ZodError) {
    res.status(400).json({
      error: 'Validation failed',
      details: err.issues.map((issue) => ({
        path: issue.path.join('.'),
        message: issue.message,
      })),
    });
    return;
  }

  if (err instanceof HttpError) {
    res.status(err.status).json({ error: err.message });
    return;
  }

  if (isInvalidJsonError(err)) {
    res.status(400).json({ error: 'Invalid JSON body' });
    return;
  }

  // Unknown error: log server-side, send a generic message to the client.
  // Stack trace is logged only outside production and never sent in the response.
  if (env.NODE_ENV === 'production') {
    console.error('Unhandled error:', err instanceof Error ? err.message : 'unknown');
  } else {
    console.error('Unhandled error:', err);
  }
  res.status(500).json({ error: 'Internal server error' });
};
