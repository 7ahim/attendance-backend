import { Router } from 'express';
import { z } from 'zod';
import { COOKIE_NAME, cookieMaxAgeMs, cookieOptions } from '../config/cookie';
import { pool } from '../db/pool';
import { authenticate } from '../middleware/auth';
import { createLoginLimiter } from '../middleware/rateLimit';
import { getUser } from '../middleware/rbac';
import { Role } from '../types/auth';
import { asyncHandler } from '../utils/asyncHandler';
import { HttpError } from '../utils/httpError';
import { verifyPassword } from '../utils/password';
import { signToken } from '../utils/token';

const loginSchema = z
  .object({
    email: z.string().trim().toLowerCase().email().max(254),
    // bcrypt only uses the first 72 bytes, so longer passwords are rejected.
    password: z.string().min(1).max(72),
  })
  .strict();

interface LoginRow {
  id: string;
  name: string;
  email: string;
  role: Role;
  department_id: string | null;
  password_hash: string;
  is_active: boolean;
}

export const authRouter = Router();

// Auth responses must never be cached by browsers or proxies.
authRouter.use((_req, res, next) => {
  res.set('Cache-Control', 'no-store');
  next();
});

authRouter.post(
  '/login',
  createLoginLimiter(),
  asyncHandler(async (req, res) => {
    const { email, password } = loginSchema.parse(req.body);

    const { rows } = await pool.query<LoginRow>(
      `SELECT id, name, email, role, department_id, password_hash, is_active
       FROM users WHERE email = $1`,
      [email],
    );
    const user = rows[0];

    const passwordOk = await verifyPassword(password, user?.password_hash);
    // One generic message for unknown email, wrong password and inactive account.
    if (!user || !passwordOk || !user.is_active) {
      throw new HttpError(401, 'Invalid email or password');
    }

    res.cookie(COOKIE_NAME, signToken(user.id), { ...cookieOptions, maxAge: cookieMaxAgeMs });
    res.status(200).json({
      user: {
        id: user.id,
        name: user.name,
        email: user.email,
        role: user.role,
        departmentId: user.department_id,
      },
    });
  }),
);

// Public on purpose: clearing a cookie needs no identity and is safe to repeat.
authRouter.post('/logout', (_req, res) => {
  res.clearCookie(COOKIE_NAME, cookieOptions);
  res.status(200).json({ message: 'Logged out' });
});

authRouter.get('/me', authenticate, (req, res) => {
  res.status(200).json({ user: getUser(req) });
});
