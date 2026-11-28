import express from 'express';
import request from 'supertest';
import { assertCanAccessUser, canAccessDepartment, canAccessUser, requireRole } from '../src/middleware/rbac';
import { errorHandler } from '../src/middleware/errorHandler';
import { AuthUser, Role } from '../src/types/auth';
import { HttpError } from '../src/utils/httpError';

function makeUser(role: Role, id: string, departmentId: string | null): AuthUser {
  return { id, name: 'T', email: `${id}@example.com`, role, departmentId };
}

// Tiny app: a fake "authenticate" reads the role from a header, so no database is needed here.
const testApp = express();
testApp.use((req, _res, next) => {
  const role = req.get('x-role');
  if (role) req.user = makeUser(role as Role, 'u1', null);
  next();
});
testApp.get('/admin-only', requireRole('admin'), (_req, res) => {
  res.json({ ok: true });
});
testApp.get('/staff', requireRole('admin', 'manager'), (_req, res) => {
  res.json({ ok: true });
});
testApp.use(errorHandler);

describe('requireRole', () => {
  it('returns 401 when nobody is logged in', async () => {
    expect((await request(testApp).get('/admin-only')).status).toBe(401);
  });

  it('blocks an employee from admin-only routes', async () => {
    expect((await request(testApp).get('/admin-only').set('x-role', 'employee')).status).toBe(403);
  });

  it('blocks a manager from admin-only routes', async () => {
    expect((await request(testApp).get('/admin-only').set('x-role', 'manager')).status).toBe(403);
  });

  it('lets an admin through', async () => {
    expect((await request(testApp).get('/admin-only').set('x-role', 'admin')).status).toBe(200);
  });

  it('lets managers into staff routes but not employees', async () => {
    expect((await request(testApp).get('/staff').set('x-role', 'manager')).status).toBe(200);
    expect((await request(testApp).get('/staff').set('x-role', 'employee')).status).toBe(403);
  });
});

describe('department and ownership helpers', () => {
  const admin = makeUser('admin', 'a1', null);
  const managerEng = makeUser('manager', 'm1', 'dept-eng');
  const employeeEng = makeUser('employee', 'e1', 'dept-eng');

  it('canAccessDepartment: admin all, manager own only, employee none', () => {
    expect(canAccessDepartment(admin, 'dept-sales')).toBe(true);
    expect(canAccessDepartment(managerEng, 'dept-eng')).toBe(true);
    expect(canAccessDepartment(managerEng, 'dept-sales')).toBe(false);
    expect(canAccessDepartment(employeeEng, 'dept-eng')).toBe(false);
  });

  it('canAccessUser: admin anyone, manager own department, employee only self', () => {
    const sameDept = { id: 'e2', departmentId: 'dept-eng' };
    const otherDept = { id: 'e3', departmentId: 'dept-sales' };
    expect(canAccessUser(admin, otherDept)).toBe(true);
    expect(canAccessUser(managerEng, sameDept)).toBe(true);
    expect(canAccessUser(managerEng, otherDept)).toBe(false);
    expect(canAccessUser(employeeEng, { id: 'e1', departmentId: 'dept-eng' })).toBe(true);
    expect(canAccessUser(employeeEng, sameDept)).toBe(false);
  });

  it('a manager without a department can access nobody else', () => {
    const lost = makeUser('manager', 'm9', null);
    expect(canAccessUser(lost, { id: 'x', departmentId: null })).toBe(false);
  });

  it('assertCanAccessUser throws a 403 HttpError when blocked', () => {
    expect(() => assertCanAccessUser(managerEng, { id: 'e3', departmentId: 'dept-sales' })).toThrow(
      HttpError,
    );
  });
});
