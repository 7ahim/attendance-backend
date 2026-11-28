import { COOKIE_NAME } from '../config/cookie';
import { pool } from '../db/pool';
import { AuthUser, Role } from '../types/auth';
import { asyncHandler } from '../utils/asyncHandler';
import { HttpError } from '../utils/httpError';
import { verifyToken } from '../utils/token';

interface UserRow {
  id: string;
  name: string;
  email: string;
  role: Role;
  department_id: string | null;
  is_active: boolean;
}

// Runs before every protected route: cookie -> JWT -> user from the database -> req.user.
export const authenticate = asyncHandler(async (req, _res, next) => {
  const token: unknown = req.cookies?.[COOKIE_NAME];
  if (typeof token !== 'string' || token === '') {
    throw new HttpError(401, 'Authentication required');
  }

  const userId = verifyToken(token);
  if (userId === null) {
    throw new HttpError(401, 'Authentication required');
  }

  const { rows } = await pool.query<UserRow>(
    'SELECT id, name, email, role, department_id, is_active FROM users WHERE id = $1',
    [userId],
  );
  const row = rows[0];
  if (!row || !row.is_active) {
    throw new HttpError(401, 'Authentication required');
  }

  const user: AuthUser = {
    id: row.id,
    name: row.name,
    email: row.email,
    role: row.role,
    departmentId: row.department_id,
  };
  req.user = user;
  next();
});