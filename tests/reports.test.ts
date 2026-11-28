import request from 'supertest';
import { app } from '../src/app';
import { loginCookie, TEST_PASSWORD } from './helpers/auth';
import {
  closePool,
  createDepartment,
  createUser,
  insertAttendance,
  pool,
  resetDb,
} from './helpers/db';

const EVIL_NAME = '=HYPERLINK("http://evil.example","click")';

const ids: Record<string, string> = {};
const cookies: Record<string, string> = {};

const get = (path: string, who: string) => request(app).get(path).set('Cookie', cookies[who]);

beforeAll(async () => {
  await resetDb();
  ids.eng = await createDepartment('Engineering');
  ids.sales = await createDepartment('Sales');

  const users: Array<[string, 'admin' | 'manager' | 'employee', string | null, string]> = [
    ['admin', 'admin', null, 'admin'],
    ['mgrEng', 'manager', ids.eng, 'mgrEng'],
    ['mgrSales', 'manager', ids.sales, 'mgrSales'],
    ['empA', 'employee', ids.eng, 'empA'],
    ['empB', 'employee', ids.eng, 'empB'],
    ['empE', 'employee', ids.sales, 'empE'],
    ['evil', 'employee', ids.eng, EVIL_NAME],
  ];
  for (const [key, role, departmentId, name] of users) {
    const email = `${key.toLowerCase()}@example.com`;
    ids[key] = await createUser({ email, password: TEST_PASSWORD, role, departmentId, name });
    cookies[key] = await loginCookie(email);
  }

  // empA, November 2026: 4 days present, 1 late, 1 left early, 480 + 390 + 480 minutes worked
  // (4 Nov is still open, so it counts as present but adds no hours).
  await insertAttendance({
    userId: ids.empA, workDate: '2026-11-02',
    checkInAt: '2026-11-02T09:00:00Z', checkOutAt: '2026-11-02T17:00:00Z', workedMinutes: 480,
  });
  await insertAttendance({
    userId: ids.empA, workDate: '2026-11-03',
    checkInAt: '2026-11-03T09:30:00Z', checkOutAt: '2026-11-03T16:00:00Z',
    isLate: true, leftEarly: true, workedMinutes: 390,
  });
  await insertAttendance({
    userId: ids.empA, workDate: '2026-11-04', checkInAt: '2026-11-04T09:00:00Z',
  });
  await insertAttendance({
    userId: ids.empA, workDate: '2026-11-11',
    checkInAt: '2026-11-11T09:00:00Z', checkOutAt: '2026-11-11T17:00:00Z', workedMinutes: 480,
  });
  // Days next to the month must NOT be counted.
  await insertAttendance({
    userId: ids.empA, workDate: '2026-10-31',
    checkInAt: '2026-10-31T09:00:00Z', checkOutAt: '2026-10-31T17:00:00Z', workedMinutes: 480,
  });
  await insertAttendance({
    userId: ids.empA, workDate: '2026-12-01',
    checkInAt: '2026-12-01T09:00:00Z', checkOutAt: '2026-12-01T17:00:00Z', workedMinutes: 480,
  });
  await insertAttendance({
    userId: ids.empB, workDate: '2026-11-02',
    checkInAt: '2026-11-02T09:00:00Z', checkOutAt: '2026-11-02T17:00:00Z', workedMinutes: 480,
  });
  await insertAttendance({
    userId: ids.empE, workDate: '2026-11-02',
    checkInAt: '2026-11-02T09:00:00Z', checkOutAt: '2026-11-02T17:00:00Z', workedMinutes: 480,
  });

  // empA leave. Only approved leave counts, and a day with an attendance record is not "on leave":
  // - approved 10-12 Nov: 10 and 12 count (11 Nov has a record)            -> 2
  // - approved 30 Oct - 2 Nov: only 1 Nov counts (2 Nov has a record, Oct is another month) -> 1
  // - pending and rejected requests are ignored
  const insertLeave = (start: string, end: string, status: string) =>
    pool.query(
      `INSERT INTO leave_requests
         (user_id, start_date, end_date, reason, status, reviewed_by, reviewed_at)
       VALUES ($1, $2, $3, 'test', $4, $5, CASE WHEN $4 = 'pending' THEN NULL ELSE now() END)`,
      [ids.empA, start, end, status, status === 'pending' ? null : ids.mgrEng],
    );
  await insertLeave('2026-11-10', '2026-11-12', 'approved');
  await insertLeave('2026-10-30', '2026-11-02', 'approved');
  await insertLeave('2026-11-20', '2026-11-22', 'pending');
  await insertLeave('2026-11-25', '2026-11-26', 'rejected');
});

afterAll(closePool);

describe('GET /reports/monthly', () => {
  it('requires login', async () => {
    expect((await request(app).get('/reports/monthly?month=2026-11')).status).toBe(401);
  });

  it('validates the query (missing, malformed, impossible month, unknown parameter)', async () => {
    expect((await get('/reports/monthly', 'admin')).status).toBe(400);
    expect((await get('/reports/monthly?month=2026-13', 'admin')).status).toBe(400);
    expect((await get('/reports/monthly?month=11-2026', 'admin')).status).toBe(400);
    expect((await get('/reports/monthly?month=2026-11&userId=abc', 'admin')).status).toBe(400);
    expect((await get('/reports/monthly?month=2026-11&role=admin', 'admin')).status).toBe(400);
  });

  it('gives an employee their own summary, counting only that month', async () => {
    const res = await get('/reports/monthly?month=2026-11', 'empA');
    expect(res.status).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.body.month).toBe('2026-11');
    expect(res.body.data).toHaveLength(1);
    expect(res.body.data[0]).toMatchObject({
      userId: ids.empA,
      daysPresent: 4,
      lateCount: 1,
      earlyLeaveCount: 1,
      leaveDays: 3,
      totalMinutes: 1350,
      totalHours: 22.5,
    });
  });

  it('shows zeros for a month without records', async () => {
    const res = await get('/reports/monthly?month=2026-09', 'empA');
    expect(res.body.data[0]).toMatchObject({
      daysPresent: 0, lateCount: 0, earlyLeaveCount: 0, leaveDays: 0, totalMinutes: 0, totalHours: 0,
    });
  });

  it('blocks an employee from another employee, and from a department filter', async () => {
    expect((await get(`/reports/monthly?month=2026-11&userId=${ids.empB}`, 'empA')).status).toBe(403);
    expect((await get(`/reports/monthly?month=2026-11&departmentId=${ids.eng}`, 'empA')).status).toBe(403);
  });

  it('lets an employee request their own id explicitly', async () => {
    const res = await get(`/reports/monthly?month=2026-11&userId=${ids.empA}`, 'empA');
    expect(res.status).toBe(200);
    expect(res.body.data).toHaveLength(1);
  });

  it('shows a manager only their own department', async () => {
    const res = await get('/reports/monthly?month=2026-11', 'mgrEng');
    expect(res.status).toBe(200);
    const departments = new Set(res.body.data.map((row: { departmentName: string }) => row.departmentName));
    expect([...departments]).toEqual(['Engineering']);
    const userIds = res.body.data.map((row: { userId: string }) => row.userId);
    expect(userIds).toEqual(expect.arrayContaining([ids.empA, ids.empB, ids.mgrEng]));
    expect(userIds).not.toContain(ids.empE);
    expect(userIds).not.toContain(ids.mgrSales);
  });

  it('lets a manager see one employee of their own department', async () => {
    const res = await get(`/reports/monthly?month=2026-11&userId=${ids.empB}`, 'mgrEng');
    expect(res.status).toBe(200);
    expect(res.body.data).toHaveLength(1);
    expect(res.body.data[0].userId).toBe(ids.empB);
  });

  it('blocks a manager from another department (user, department, unknown user)', async () => {
    expect((await get(`/reports/monthly?month=2026-11&userId=${ids.empE}`, 'mgrEng')).status).toBe(403);
    expect((await get(`/reports/monthly?month=2026-11&departmentId=${ids.sales}`, 'mgrEng')).status).toBe(403);
    const unknown = '00000000-0000-4000-8000-000000000000';
    expect((await get(`/reports/monthly?month=2026-11&userId=${unknown}`, 'mgrEng')).status).toBe(403);
  });

  it('shows an admin everyone, and can narrow by department', async () => {
    const all = await get('/reports/monthly?month=2026-11', 'admin');
    expect(all.body.data).toHaveLength(7);

    const sales = await get(`/reports/monthly?month=2026-11&departmentId=${ids.sales}`, 'admin');
    expect(sales.body.data).toHaveLength(2);
  });
});

describe('GET /reports/monthly/export', () => {
  it('requires login', async () => {
    expect((await request(app).get('/reports/monthly/export?month=2026-11')).status).toBe(401);
  });

  it('downloads a CSV with the right headers and numbers', async () => {
    const res = await get('/reports/monthly/export?month=2026-11', 'empA');
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toContain('text/csv');
    expect(res.headers['content-disposition']).toBe('attachment; filename="attendance-report-2026-11.csv"');
    expect(res.headers['cache-control']).toBe('no-store');

    const lines = res.text.trim().split('\r\n');
    expect(lines[0]).toBe(
      'Name,Email,Department,Days present,Late count,Early leave count,Leave days,Total hours',
    );
    expect(lines[1]).toBe('empA,empa@example.com,Engineering,4,1,1,3,22.5');
    expect(lines).toHaveLength(2);
  });

  it('neutralises formulas in names (CSV injection)', async () => {
    const res = await get('/reports/monthly/export?month=2026-11', 'mgrEng');
    expect(res.status).toBe(200);
    // Leading quote added, and the cell wrapped in quotes with inner quotes doubled.
    expect(res.text).toContain(`"'=HYPERLINK(""http://evil.example"",""click"")"`);
    // No cell may start with a raw formula character.
    for (const line of res.text.trim().split('\r\n').slice(1)) {
      expect(line).not.toMatch(/^[=+\-@]/);
    }
  });

  it('applies the same department rules as the JSON report', async () => {
    expect((await get(`/reports/monthly/export?month=2026-11&userId=${ids.empE}`, 'mgrEng')).status).toBe(403);
    expect((await get(`/reports/monthly/export?month=2026-11&userId=${ids.empB}`, 'empA')).status).toBe(403);

    const manager = await get('/reports/monthly/export?month=2026-11', 'mgrEng');
    expect(manager.text).not.toContain('empE');
    expect(manager.text).not.toContain('mgrSales');
  });

  it('rejects an invalid month', async () => {
    expect((await get('/reports/monthly/export?month=nope', 'admin')).status).toBe(400);
  });
});
