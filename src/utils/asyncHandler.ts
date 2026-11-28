import { NextFunction, Request, RequestHandler, Response } from 'express';

// Express 4 does not catch errors from async handlers. This forwards them to the error handler.
export function asyncHandler(
  fn: (req: Request, res: Response, next: NextFunction) => Promise<void>,
): RequestHandler {
  return (req, res, next) => {
    fn(req, res, next).catch(next);
  };
}
