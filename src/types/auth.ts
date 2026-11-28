export const ROLES = ['admin', 'manager', 'employee'] as const;
export type Role = (typeof ROLES)[number];

// The logged-in user, loaded fresh from the database on every request.
export interface AuthUser {
  id: string;
  name: string;
  email: string;
  role: Role;
  departmentId: string | null;
}

// Lets handlers read req.user with the right type.
declare module 'express-serve-static-core' {
  interface Request {
    user?: AuthUser;
  }
}
