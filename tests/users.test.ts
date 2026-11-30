import request from 'supertest';
import { app } from '../src/app';
import { loginCookie, TEST_PASSWORD } from './helpers/auth';
import { closePool, createDepartment, createUser, pool, resetDb } from './helpers/db';

const ids: Record<string, string> = {};
const cookies: Record<string, string> = {};

const get = (path: string, who: string) => request(app).get(path).set('Cookie', cookies[who]);
const post = (path: string, who: string) => request(app).post(path).set('Cookie', cookies[who]);
const del = (path: string, who: string) => request(app).delete(path).set('Cookie', cookies[who]);

beforeAll(async () => {
  await resetDb();
  ids.eng = await createDepartment('Engineering');

  const users: Array<[string, 'admin' | 'manager' | 'employee', string | null]> = [
    ['admin', 'admin', null],
    ['admin2', 'admin', null],
    ['mgr', 'manager', ids.eng],
    ['emp', 'employee', ids.eng],
  ];
  for (const [key, role, departmentId] of users) {
    const email = `${key}@example.com`;
    ids[key] = await createUser({ email, password: TEST_PASSWORD, role, departmentId, name: key });
    cookies[key] = await loginCookie(email);
  }
});

afterAll(closePool);

const validBody = () => ({
  name: 'New Person',
  email: 'New.Person@Example.com',
  password: 'a-long-enough-password',
  role: 'employee',
  departmentId: ids.eng,
});

describe('who may manage accounts', () => {
  it('requires login', async () => {
    expect((await request(app).get('/users')).status).toBe(401);
    expect((await request(app).post('/users').send(validBody())).status).toBe(401);
  });

  it.each(['mgr', 'emp'])('blocks %s from every /users endpoint', async (who) => {
    expect((await get('/users', who)).status).toBe(403);
    expect((await post('/users', who).send(validBody())).status).toBe(403);
    expect((await del(`/users/${ids.emp}`, who)).status).toBe(403);
  });
});

describe('POST /users', () => {
  it('creates an account, lowercases the email, never returns the hash, and audits it', async () => {
    const res = await post('/users', 'admin').send(validBody());
    expect(res.status).toBe(201);
    expect(res.body.user).toMatchObject({
      name: 'New Person',
      email: 'new.person@example.com',
      role: 'employee',
      departmentId: ids.eng,
    });
    expect(JSON.stringify(res.body)).not.toMatch(/password|hash/i);
    ids.created = res.body.user.id;

    const { rows } = await pool.query('SELECT action, actor_id, details FROM audit_log WHERE entity_id = $1', [
      ids.created,
    ]);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ action: 'user.created', actor_id: ids.admin });
    expect(JSON.stringify(rows[0].details)).not.toMatch(/password|hash/i);
  });

  it('the new user can log in with the password that was set', async () => {
    const res = await request(app)
      .post('/auth/login')
      .send({ email: 'new.person@example.com', password: 'a-long-enough-password' });
    expect(res.status).toBe(200);
  });

  it('creates a manager and an admin (an admin has no department)', async () => {
    const mgr = await post('/users', 'admin').send({
      ...validBody(),
      email: 'mgr2@example.com',
      role: 'manager',
    });
    expect(mgr.status).toBe(201);

    const admin = await post('/users', 'admin').send({
      name: 'Another Admin',
      email: 'admin3@example.com',
      password: 'a-long-enough-password',
      role: 'admin',
    });
    expect(admin.status).toBe(201);
    expect(admin.body.user.departmentId).toBeNull();
  });

  it('rejects a duplicate email (any letter case) with 409', async () => {
    const res = await post('/users', 'admin').send({ ...validBody(), email: 'MGR@example.com' });
    expect(res.status).toBe(409);
  });

  it('rejects an unknown department with 400', async () => {
    const res = await post('/users', 'admin').send({
      ...validBody(),
      email: 'x1@example.com',
      departmentId: '11111111-1111-4111-8111-111111111111',
    });
    expect(res.status).toBe(400);
  });

  it.each([
    ['employee without a department', { departmentId: undefined }],
    ['manager without a department', { role: 'manager', departmentId: null }],
    ['admin with a department', { role: 'admin' }],
    ['short password', { password: 'short' }],
    ['password over 72 characters', { password: 'x'.repeat(73) }],
    ['bad email', { email: 'not-an-email' }],
    ['empty name', { name: '   ' }],
    ['unknown role', { role: 'owner' }],
    ['extra field', { isActive: false }],
  ])('rejects %s with 400', async (_label, override) => {
    const res = await post('/users', 'admin').send({ ...validBody(), email: 'x2@example.com', ...override });
    expect(res.status).toBe(400);
  });
});

describe('GET /users', () => {
  it('lists active accounts without password data', async () => {
    const res = await get('/users', 'admin');
    expect(res.status).toBe(200);
    expect(res.body.total).toBeGreaterThanOrEqual(4);
    expect(JSON.stringify(res.body)).not.toMatch(/password|hash/i);
    const emp = res.body.data.find((u: { id: string }) => u.id === ids.emp);
    expect(emp).toMatchObject({ role: 'employee', departmentName: 'Engineering' });
  });
});

describe('DELETE /users/:id', () => {
  it('an admin cannot delete themselves', async () => {
    const res = await del(`/users/${ids.admin}`, 'admin');
    expect(res.status).toBe(400);
    const { rows } = await pool.query('SELECT is_active FROM users WHERE id = $1', [ids.admin]);
    expect(rows[0].is_active).toBe(true);
  });

  it('returns 404 for an unknown user and 400 for a bad id', async () => {
    expect((await del('/users/11111111-1111-4111-8111-111111111111', 'admin')).status).toBe(404);
    expect((await del('/users/not-a-uuid', 'admin')).status).toBe(400);
  });

  it('deactivates the account, keeps its history, audits it and ends its access', async () => {
    const before = await loginCookie('emp@example.com');
    expect((await request(app).get('/auth/me').set('Cookie', before)).status).toBe(200);

    const res = await del(`/users/${ids.emp}`, 'admin');
    expect(res.status).toBe(204);

    // The row is still there (history stays intact) but inactive.
    const { rows } = await pool.query('SELECT is_active FROM users WHERE id = $1', [ids.emp]);
    expect(rows[0].is_active).toBe(false);

    const audit = await pool.query('SELECT actor_id, action FROM audit_log WHERE entity_id = $1', [ids.emp]);
    expect(audit.rows).toEqual([{ actor_id: ids.admin, action: 'user.deleted' }]);

    // An already-issued session stops working, and a new login is refused.
    expect((await request(app).get('/auth/me').set('Cookie', before)).status).toBe(401);
    const login = await request(app).post('/auth/login').send({ email: 'emp@example.com', password: TEST_PASSWORD });
    expect(login.status).toBe(401);

    // Gone from the list.
    const list = await get('/users', 'admin');
    expect(list.body.data.some((u: { id: string }) => u.id === ids.emp)).toBe(false);
  });

  it('deleting the same account again returns 404', async () => {
    expect((await del(`/users/${ids.emp}`, 'admin')).status).toBe(404);
  });

  it('an admin can delete another admin', async () => {
    expect((await del(`/users/${ids.admin2}`, 'admin')).status).toBe(204);
  });
});

describe('a department always keeps at least one manager', () => {
  const isActive = async (id: string) =>
    (await pool.query<{ is_active: boolean }>('SELECT is_active FROM users WHERE id = $1', [id])).rows[0]
      .is_active;

  async function addManager(email: string, departmentId: string): Promise<string> {
    const res = await post('/users', 'admin').send({
      name: email,
      email,
      password: 'a-long-enough-password',
      role: 'manager',
      departmentId,
    });
    expect(res.status).toBe(201);
    return res.body.user.id;
  }

  it('refuses to delete the only manager of a department, and changes nothing', async () => {
    ids.sales = await createDepartment('Sales');
    ids.soloMgr = await addManager('solo@example.com', ids.sales);

    const res = await del(`/users/${ids.soloMgr}`, 'admin');
    expect(res.status).toBe(409);
    expect(res.body.error).toMatch(/last manager/i);
    expect(await isActive(ids.soloMgr)).toBe(true);

    const audit = await pool.query('SELECT 1 FROM audit_log WHERE entity_id = $1 AND action = $2', [
      ids.soloMgr,
      'user.deleted',
    ]);
    expect(audit.rows).toHaveLength(0);
  });

  it('allows it once the department has another active manager, then protects the new last one', async () => {
    ids.secondMgr = await addManager('second@example.com', ids.sales);

    expect((await del(`/users/${ids.soloMgr}`, 'admin')).status).toBe(204);
    expect((await del(`/users/${ids.secondMgr}`, 'admin')).status).toBe(409);
    expect(await isActive(ids.secondMgr)).toBe(true);
  });

  it("another department's manager does not count", async () => {
    // ids.mgr / created managers are in Engineering; secondMgr is the only one in Sales.
    expect((await del(`/users/${ids.secondMgr}`, 'admin')).status).toBe(409);
  });

  it('two admins deleting the last two managers at once: exactly one succeeds', async () => {
    ids.ops = await createDepartment('Ops');
    const a = await addManager('ops-a@example.com', ids.ops);
    const b = await addManager('ops-b@example.com', ids.ops);

    const responses = await Promise.all([del(`/users/${a}`, 'admin'), del(`/users/${b}`, 'admin')]);
    expect(responses.map((r) => r.status).sort()).toEqual([204, 409]);

    const { rows } = await pool.query<{ n: number }>(
      "SELECT count(*)::int AS n FROM users WHERE department_id = $1 AND role = 'manager' AND is_active",
      [ids.ops],
    );
    expect(rows[0].n).toBe(1);
  });

  it('deleting an employee is not affected', async () => {
    const emp = await post('/users', 'admin').send({
      name: 'Temp',
      email: 'temp@example.com',
      password: 'a-long-enough-password',
      role: 'employee',
      departmentId: ids.sales,
    });
    expect((await del(`/users/${emp.body.user.id}`, 'admin')).status).toBe(204);
  });
});