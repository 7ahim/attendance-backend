import request from 'supertest';
import { app } from '../src/app';
import { loginCookie, TEST_PASSWORD } from './helpers/auth';
import { closePool, createDepartment, createUser, pool, resetDb } from './helpers/db';

const ids: Record<string, string> = {};
const cookies: Record<string, string> = {};

const get = (path: string, who: string) => request(app).get(path).set('Cookie', cookies[who]);
const post = (path: string, who: string) => request(app).post(path).set('Cookie', cookies[who]);
const patch = (path: string, who: string) => request(app).patch(path).set('Cookie', cookies[who]);

async function auditCount(action: string): Promise<number> {
  const { rows } = await pool.query<{ n: number }>(
    'SELECT count(*)::int AS n FROM audit_log WHERE action = $1',
    [action],
  );
  return rows[0].n;
}

beforeAll(async () => {
  await resetDb();
  ids.eng = await createDepartment('Engineering');
  ids.sales = await createDepartment('Sales');

  const users: Array<[string, 'admin' | 'manager' | 'employee', string | null]> = [
    ['admin', 'admin', null],
    ['mgrEng', 'manager', ids.eng],
    ['mgrSales', 'manager', ids.sales],
    ['empA', 'employee', ids.eng],
    ['empE', 'employee', ids.sales],
  ];
  for (const [key, role, departmentId] of users) {
    const email = `${key.toLowerCase()}@example.com`;
    ids[key] = await createUser({ email, password: TEST_PASSWORD, role, departmentId, name: key });
    cookies[key] = await loginCookie(email);
  }
  // An inactive employee must not be counted as a member.
  await createUser({
    email: 'gone@example.com',
    password: TEST_PASSWORD,
    role: 'employee',
    departmentId: ids.eng,
    isActive: false,
  });
});

afterAll(closePool);

describe('GET /departments', () => {
  it('requires login', async () => {
    expect((await request(app).get('/departments')).status).toBe(401);
  });

  it('blocks employees', async () => {
    expect((await get('/departments', 'empA')).status).toBe(403);
  });

  it('admin sees all departments with active member counts', async () => {
    const res = await get('/departments', 'admin');
    expect(res.status).toBe(200);
    const byName = Object.fromEntries(
      res.body.data.map((d: { name: string; memberCount: number }) => [d.name, d.memberCount]),
    );
    expect(byName).toEqual({ Engineering: 2, Sales: 2 });
  });

  it('a manager sees only their own department', async () => {
    const res = await get('/departments', 'mgrEng');
    expect(res.body.data).toHaveLength(1);
    expect(res.body.data[0].id).toBe(ids.eng);
  });
});

describe('POST /departments', () => {
  it('blocks managers and employees', async () => {
    expect((await post('/departments', 'mgrEng').send({ name: 'Legal' })).status).toBe(403);
    expect((await post('/departments', 'empA').send({ name: 'Legal' })).status).toBe(403);
    expect(await auditCount('department.created')).toBe(0);
  });

  it('lets an admin create a department and writes an audit entry', async () => {
    const res = await post('/departments', 'admin').send({ name: '  Finance  ' });
    expect(res.status).toBe(201);
    expect(res.body.department.name).toBe('Finance'); // trimmed

    const { rows } = await pool.query(
      'SELECT actor_id, entity_type, entity_id, details FROM audit_log WHERE action = $1',
      ['department.created'],
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      actor_id: ids.admin,
      entity_type: 'department',
      entity_id: res.body.department.id,
      details: { name: 'Finance' },
    });
  });

  it('rejects duplicate names, ignoring case', async () => {
    expect((await post('/departments', 'admin').send({ name: 'Sales' })).status).toBe(409);
    expect((await post('/departments', 'admin').send({ name: 'sALES' })).status).toBe(409);
  });

  it.each([
    ['empty name', { name: '   ' }],
    ['missing name', {}],
    ['name too long', { name: 'x'.repeat(101) }],
    ['unknown field', { name: 'Ops', id: 'abc' }],
  ])('rejects %s with 400', async (_label, body) => {
    expect((await post('/departments', 'admin').send(body)).status).toBe(400);
  });
});

describe('PATCH /departments/:id', () => {
  it('blocks managers', async () => {
    const res = await patch(`/departments/${ids.eng}`, 'mgrEng').send({ name: 'Hacked' });
    expect(res.status).toBe(403);
  });

  it('lets an admin rename and records old and new name', async () => {
    const res = await patch(`/departments/${ids.sales}`, 'admin').send({ name: 'Sales & Marketing' });
    expect(res.status).toBe(200);
    expect(res.body.department.name).toBe('Sales & Marketing');

    const { rows } = await pool.query('SELECT details FROM audit_log WHERE action = $1', [
      'department.renamed',
    ]);
    expect(rows[0].details).toEqual({ from: 'Sales', to: 'Sales & Marketing' });
  });

  it('returns 404 for an unknown department and 400 for a bad id', async () => {
    const unknown = '11111111-1111-4111-8111-111111111111';
    expect((await patch(`/departments/${unknown}`, 'admin').send({ name: 'X' })).status).toBe(404);
    expect((await patch('/departments/not-a-uuid', 'admin').send({ name: 'X' })).status).toBe(400);
  });

  it('returns 409 when renaming to an existing name, and changes nothing', async () => {
    const res = await patch(`/departments/${ids.eng}`, 'admin').send({ name: 'sales & marketing' });
    expect(res.status).toBe(409);
    const { rows } = await pool.query('SELECT name FROM departments WHERE id = $1', [ids.eng]);
    expect(rows[0].name).toBe('Engineering');
    expect(await auditCount('department.renamed')).toBe(1); // only the successful rename
  });
});

describe('GET /departments/:id/users', () => {
  it('blocks employees', async () => {
    expect((await get(`/departments/${ids.eng}/users`, 'empA')).status).toBe(403);
  });

  it('a manager sees members of their own department, without password data', async () => {
    const res = await get(`/departments/${ids.eng}/users`, 'mgrEng');
    expect(res.status).toBe(200);
    const emails = res.body.data.map((u: { email: string }) => u.email).sort();
    expect(emails).toEqual(['empa@example.com', 'gone@example.com', 'mgreng@example.com']);
    expect(JSON.stringify(res.body)).not.toMatch(/password|hash/i);
  });

  it("a manager is blocked from another department's members", async () => {
    const res = await get(`/departments/${ids.sales}/users`, 'mgrEng');
    expect(res.status).toBe(403);
  });

  it('a manager gets 403, not 404, for a department that does not exist', async () => {
    const res = await get('/departments/11111111-1111-4111-8111-111111111111/users', 'mgrEng');
    expect(res.status).toBe(403);
  });

  it('an admin can see any department, and gets 404 for an unknown one', async () => {
    expect((await get(`/departments/${ids.sales}/users`, 'admin')).status).toBe(200);
    const unknown = '11111111-1111-4111-8111-111111111111';
    expect((await get(`/departments/${unknown}/users`, 'admin')).status).toBe(404);
  });
});

describe('GET /audit-log', () => {
  it('requires login and the admin role', async () => {
    expect((await request(app).get('/audit-log')).status).toBe(401);
    expect((await get('/audit-log', 'mgrEng')).status).toBe(403);
    expect((await get('/audit-log', 'empA')).status).toBe(403);
  });

  it('lets an admin read entries, newest first, with the actor name', async () => {
    const res = await get('/audit-log', 'admin');
    expect(res.status).toBe(200);
    expect(res.body.total).toBe(2); // created + renamed
    expect(res.body.data[0]).toMatchObject({
      action: 'department.renamed',
      actorName: 'admin',
      entityType: 'department',
    });
    expect(res.body.data[1].action).toBe('department.created');
  });

  it('filters by entity type and validates the query', async () => {
    const none = await get('/audit-log?entityType=leave_request', 'admin');
    expect(none.body.total).toBe(0);
    expect((await get('/audit-log?actorId=nope', 'admin')).status).toBe(400);
    expect((await get('/audit-log?limit=500', 'admin')).status).toBe(400);
    expect((await get('/audit-log?foo=bar', 'admin')).status).toBe(400);
  });
});
