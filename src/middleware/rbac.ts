import { Request, RequestHandler } from 'express';
import { AuthUser, Role } from '../types/auth';
import { HttpError } from '../utils/httpError';

// Returns the logged-in user or throws 401. Use this instead of req.user!.
export function getUser(req: Request): AuthUser {
  if (!req.user) {
    throw new HttpError(401, 'Authentication required');
  }
  return req.user;
}

// Route guard: only the listed roles may continue. Put it after `authenticate`.
export function requireRole(...allowed: Role[]): RequestHandler {
  return (req, _res, next) => {
    const user = getUser(req);
    if (!allowed.includes(user.role)) {
      throw new HttpError(403, 'Forbidden');
    }
    next();
  };
}

// Admin: every department. Manager: only their own. Employee: none.
export function canAccessDepartment(user: AuthUser, departmentId: string): boolean {
  if (user.role === 'admin') return true;
  if (user.role === 'manager') return user.departmentId !== null && user.departmentId === departmentId;
  return false;
}

// Admin: anyone. Manager: users in their own department. Employee: only themselves.
export function canAccessUser(
  user: AuthUser,
  target: { id: string; departmentId: string | null },
): boolean {
  if (user.role === 'admin') return true;
  if (user.id === target.id) return true;
  if (user.role === 'manager') {
    return user.departmentId !== null && user.departmentId === target.departmentId;
  }
  return false;
}

export function assertCanAccessDepartment(user: AuthUser, departmentId: string): void {
  if (!canAccessDepartment(user, departmentId)) {
    throw new HttpError(403, 'Forbidden');
  }
}

export function assertCanAccessUser(
  user: AuthUser,
  target: { id: string; departmentId: string | null },
): void {
  if (!canAccessUser(user, target)) {
    throw new HttpError(403, 'Forbidden');
  }
}
