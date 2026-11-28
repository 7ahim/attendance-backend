import jwt from 'jsonwebtoken';
import { z } from 'zod';
import { env } from '../config/env';

const uuid = z.string().uuid();

// The token holds only the user id (the "sub" claim). Role and department are
// read from the database on every request, so changes and deactivation apply at once.
export function signToken(userId: string): string {
  return jwt.sign({}, env.JWT_SECRET, {
    subject: userId,
    algorithm: 'HS256',
    expiresIn: env.JWT_EXPIRES_IN_HOURS * 3600,
  });
}

// Returns the user id, or null if the token is missing, forged, expired or malformed.
export function verifyToken(token: string): string | null {
  try {
    // Pinning the algorithm blocks "alg: none" and algorithm-confusion tricks.
    const payload = jwt.verify(token, env.JWT_SECRET, { algorithms: ['HS256'] });
    if (typeof payload === 'string') return null;
    const parsed = uuid.safeParse(payload.sub);
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}
