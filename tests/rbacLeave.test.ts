import { canReviewLeave } from '../src/middleware/rbac';
import { AuthUser, Role } from '../src/types/auth';

function user(role: Role, id: string, departmentId: string | null): AuthUser {
  return { id, name: id, email: `${id}@example.com`, role, departmentId };
}

const admin = user('admin', 'admin1', null);
const mgrEng = user('manager', 'mgrEng', 'eng');
const mgrSales = user('manager', 'mgrSales', 'sales');
const empEng = user('employee', 'empEng', 'eng');

describe('canReviewLeave', () => {
  it('nobody can review their own request (not even an admin)', () => {
    expect(canReviewLeave(admin, { id: 'admin1', role: 'admin', departmentId: null })).toBe(false);
    expect(canReviewLeave(mgrEng, { id: 'mgrEng', role: 'manager', departmentId: 'eng' })).toBe(false);
  });

  it("an admin can review managers' requests, in any department", () => {
    expect(canReviewLeave(admin, { id: 'm', role: 'manager', departmentId: 'eng' })).toBe(true);
    expect(canReviewLeave(admin, { id: 'm2', role: 'manager', departmentId: 'sales' })).toBe(true);
  });

  it("an admin cannot review an employee's request (that is the manager's job)", () => {
    expect(canReviewLeave(admin, { id: 'x', role: 'employee', departmentId: 'sales' })).toBe(false);
  });

  it('a manager can review employees of their own department', () => {
    expect(canReviewLeave(mgrEng, { id: 'x', role: 'employee', departmentId: 'eng' })).toBe(true);
  });

  it('a manager cannot review employees of another department', () => {
    expect(canReviewLeave(mgrSales, { id: 'x', role: 'employee', departmentId: 'eng' })).toBe(false);
  });

  it('a manager cannot review another manager, even in the same department', () => {
    expect(canReviewLeave(mgrEng, { id: 'm2', role: 'manager', departmentId: 'eng' })).toBe(false);
  });

  it('an employee can never review', () => {
    expect(canReviewLeave(empEng, { id: 'x', role: 'employee', departmentId: 'eng' })).toBe(false);
  });
});