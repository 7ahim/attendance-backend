import request from 'supertest';
import { app } from '../src/app';
import { clock } from '../src/utils/clock';
import {
  closePool,
  createDepartment,
  createUser,
  insertAttendance,
  pool,
  resetDb,
} from './helpers/db';

const PASSWORD = 'Str0ng-test-password';

const ids: Record<string, string> = {};
const cookies: Record<string, string> = {};

async function loginAs(key: string, email: string): Promise<void> {
  const res = await request(app).post('/auth/login').send({ email, password: PASSWORD });
  const raw = ([] as string[]).concat(res.headers['set-cookie'] ?? []);
  cookies[key] = raw.map((cookie) => cookie.split(';')[0]).join('; ');
}

// Pretend the server clock shows this moment. The test database/office zone is UTC.
function setNow(iso: string): void {
  jest.spyOn(clock, 'now').mockReturnValue(new Date(iso));
}

const post = (path: string, who: string) => request(app).post(path).set('Cookie', cookies[who]);
const get = (path: string, who: string) => request(app).get(path).set('Cookie', cookies[who]);

async function countRows(userId: string, workDate: string): Promise<number> {
  const { rows } = await pool.query<{ n: number }>(
    'SELECT count(*)::int AS n FROM attendance WHERE user_id = $1 AND work_date = $2',
    [userId, workDate],
  );
  return rows[0].n;
}

beforeAll(async () => {
  await resetDb();
  const eng = await createDepartment('Engineering');
  const sales = await createDepartment('Sales');
  ids.eng = eng;
  ids.sales = sales;

  const users: Array<[string, 'admin' | 'manager' | 'employee', string | null]> = [
    ['admin', 'admin', null],
    ['mgrEng', 'manager', eng],
    ['mgrSales', 'manager', sales],
    ['empA', 'employee', eng],
    ['empB', 'employee', eng],
    ['empE', 'employee', sales],
  ];
  for (const [key, role, departmentId] of users) {
    const email = `${key.toLowerCase()}@example.com`;
    ids[key] = await createUser({ email, password: PASSWORD, role, departmentId, name: key });
    await loginAs(key, email);
  }

  // Fixtures in February 2026 (the API tests below only use March 2026).
  await insertAttendance({
    userId: ids.empA, workDate: '2026-02-23',
    checkInAt: '2026-02-23T09:00:00Z', checkOutAt: '2026-02-23T17:00:00Z', workedMinutes: 480,
  });
  await insertAttendance({
    userId: ids.empA, workDate: '2026-02-24',
    checkInAt: '2026-02-24T09:30:00Z', checkOutAt: '2026-02-24T16:00:00Z',
    isLate: true, leftEarly: true, workedMinutes: 390,
  });
  await insertAttendance({
    userId: ids.empA, workDate: '2026-02-25', checkInAt: '2026-02-25T09:00:00Z',
  });
  await insertAttendance({
    userId: ids.empB, workDate: '2026-02-23',
    checkInAt: '2026-02-23T09:00:00Z', checkOutAt: '2026-02-23T17:00:00Z', workedMinutes: 480,
  });
  await insertAttendance({
    userId: ids.empE, workDate: '2026-02-23',
    checkInAt: '2026-02-23T09:00:00Z', checkOutAt: '2026-02-23T17:00:00Z', workedMinutes: 480,
  });
  await insertAttendance({
    userId: ids.empE, workDate: '2026-02-24', checkInAt: '2026-02-24T09:00:00Z',
  });
});

afterEach(() => {
  jest.restoreAllMocks();
});

afterAll(closePool);

describe('POST /attendance/check-in', () => {
  it('requires login', async () => {
    const res = await request(app).post('/attendance/check-in');
    expect(res.status).toBe(401);
  });

  it('records an on-time check-in for today', async () => {
    setNow('2026-03-02T08:55:00Z');
    const res = await post('/attendance/check-in', 'empA');
    expect(res.status).toBe(201);
    expect(res.body.attendance).toMatchObject({
      userId: ids.empA,
      workDate: '2026-03-02',
      isLate: false,
      checkOutAt: null,
      workedMinutes: null,
    });
  });

  it('marks a check-in after shift start + grace as late', async () => {
    setNow('2026-03-02T09:30:00Z');
    const res = await post('/attendance/check-in', 'empB');
    expect(res.status).toBe(201);
    expect(res.body.attendance.isLate).toBe(true);
  });

  it('rejects a second check-in on the same day with 409 and keeps one row', async () => {
    setNow('2026-03-02T12:00:00Z');
    const res = await post('/attendance/check-in', 'empA');
    expect(res.status).toBe(409);
    expect(res.body).toEqual({ error: 'Already checked in today' });
    expect(await countRows(ids.empA, '2026-03-02')).toBe(1);
  });

  it('lets exactly one of many parallel check-ins win (database-level uniqueness)', async () => {
    setNow('2026-03-05T09:00:00Z');
    const responses = await Promise.all(
      Array.from({ length: 5 }, () => post('/attendance/check-in', 'mgrSales')),
    );
    const statuses = responses.map((r) => r.status).sort();
    expect(statuses).toEqual([201, 409, 409, 409, 409]);
    expect(await countRows(ids.mgrSales, '2026-03-05')).toBe(1);
  });

  it('allows a new check-in on the next day', async () => {
    setNow('2026-03-03T09:00:00Z');
    const res = await post('/attendance/check-in', 'empA');
    expect(res.status).toBe(201);
    expect(res.body.attendance.workDate).toBe('2026-03-03');
  });

  it('rejects unexpected body fields', async () => {
    setNow('2026-03-06T09:00:00Z');
    const res = await post('/attendance/check-in', 'empB').send({ userId: ids.empA });
    expect(res.status).toBe(400);
    expect(await countRows(ids.empB, '2026-03-06')).toBe(0);
  });
});

describe('POST /attendance/check-out', () => {
  it('requires login', async () => {
    const res = await request(app).post('/attendance/check-out');
    expect(res.status).toBe(401);
  });

  it('calculates worked minutes and does not flag a normal check-out', async () => {
    setNow('2026-03-02T17:05:00Z');
    const res = await post('/attendance/check-out', 'empA');
    expect(res.status).toBe(200);
    expect(res.body.attendance).toMatchObject({
      leftEarly: false,
      workedMinutes: 490, // 08:55 -> 17:05
    });
    expect(res.body.attendance.checkOutAt).not.toBeNull();
  });

  it('rejects a second check-out', async () => {
    setNow('2026-03-02T17:30:00Z');
    const res = await post('/attendance/check-out', 'empA');
    expect(res.status).toBe(409);
    expect(res.body).toEqual({ error: 'Already checked out today' });
  });

  it('flags leaving before shift end - grace as early leave', async () => {
    setNow('2026-03-03T15:00:00Z');
    const res = await post('/attendance/check-out', 'empA');
    expect(res.status).toBe(200);
    expect(res.body.attendance).toMatchObject({ leftEarly: true, workedMinutes: 360 });
  });

  it('returns 404 when there is no check-in today', async () => {
    setNow('2026-03-04T17:00:00Z');
    const res = await post('/attendance/check-out', 'empE');
    expect(res.status).toBe(404);
  });
});

describe('GET /attendance/me', () => {
  it('requires login', async () => {
    expect((await request(app).get('/attendance/me')).status).toBe(401);
  });

  it('returns only my own records, newest first', async () => {
    const res = await get('/attendance/me?from=2026-02-01&to=2026-02-28', 'empA');
    expect(res.status).toBe(200);
    expect(res.body.total).toBe(3);
    expect(res.body.data.map((r: { workDate: string }) => r.workDate)).toEqual([
      '2026-02-25',
      '2026-02-24',
      '2026-02-23',
    ]);
    expect(res.body.data.every((r: { userId: string }) => r.userId === ids.empA)).toBe(true);
  });

  it('applies the date filter', async () => {
    const res = await get('/attendance/me?from=2026-02-24&to=2026-02-24', 'empA');
    expect(res.body.total).toBe(1);
    expect(res.body.data[0]).toMatchObject({
      workDate: '2026-02-24',
      isLate: true,
      leftEarly: true,
      workedMinutes: 390,
    });
  });

  it('rejects a userId parameter (cannot read someone else this way)', async () => {
    const res = await get(`/attendance/me?userId=${ids.empB}`, 'empA');
    expect(res.status).toBe(400); // unknown query parameter is rejected
  });

  it.each([
    ['invalid date', '?from=2026-02-31'],
    ['from after to', '?from=2026-03-10&to=2026-03-01'],
    ['limit too large', '?limit=1000'],
    ['page zero', '?page=0'],
    ['sql injection attempt', "?from=2026-01-01';DROP TABLE attendance;--"],
  ])('rejects %s with 400', async (_label, qs) => {
    const res = await get(`/attendance/me${qs}`, 'empA');
    expect(res.status).toBe(400);
  });
});

describe('GET /attendance (admin / manager list)', () => {
  const FEB = 'from=2026-02-01&to=2026-02-28';
  const userIdsOf = (body: { data: Array<{ userId: string }> }) =>
    new Set(body.data.map((row) => row.userId));

  it('requires login', async () => {
    expect((await request(app).get('/attendance')).status).toBe(401);
  });

  it('blocks employees', async () => {
    const res = await get('/attendance', 'empA');
    expect(res.status).toBe(403);
  });

  it('admin sees every department', async () => {
    const res = await get(`/attendance?${FEB}`, 'admin');
    expect(res.status).toBe(200);
    expect(res.body.total).toBe(6);
    expect(userIdsOf(res.body)).toEqual(new Set([ids.empA, ids.empB, ids.empE]));
  });

  it('admin can filter by department', async () => {
    const res = await get(`/attendance?${FEB}&departmentId=${ids.sales}`, 'admin');
    expect(res.body.total).toBe(2);
    expect(userIdsOf(res.body)).toEqual(new Set([ids.empE]));
  });

  it('manager only sees their own department', async () => {
    const eng = await get(`/attendance?${FEB}`, 'mgrEng');
    expect(eng.body.total).toBe(4);
    expect(userIdsOf(eng.body)).toEqual(new Set([ids.empA, ids.empB]));

    const sales = await get(`/attendance?${FEB}`, 'mgrSales');
    expect(sales.body.total).toBe(2);
    expect(userIdsOf(sales.body)).toEqual(new Set([ids.empE]));
  });

  it("manager asking for another department gets 403", async () => {
    const res = await get(`/attendance?${FEB}&departmentId=${ids.sales}`, 'mgrEng');
    expect(res.status).toBe(403);
  });

  it("manager filtering by another department's user gets nothing", async () => {
    const res = await get(`/attendance?${FEB}&userId=${ids.empE}`, 'mgrEng');
    expect(res.status).toBe(200);
    expect(res.body.total).toBe(0);
    expect(res.body.data).toEqual([]);
  });

  it('includes user and department names', async () => {
    const res = await get(`/attendance?${FEB}&userId=${ids.empB}`, 'mgrEng');
    expect(res.body.data[0]).toMatchObject({
      userName: 'empB',
      departmentName: 'Engineering',
    });
  });

  it('paginates', async () => {
    const res = await get(`/attendance?${FEB}&limit=2&page=2`, 'admin');
    expect(res.body.total).toBe(6);
    expect(res.body.data).toHaveLength(2);
    expect(res.body.page).toBe(2);
  });

  it.each([
    ['userId is not a uuid', '?userId=abc'],
    ['departmentId is not a uuid', '?departmentId=1%20OR%201=1'],
    ['unknown parameter', '?role=admin'],
    ['limit too large', '?limit=101'],
  ])('rejects %s with 400', async (_label, qs) => {
    const res = await get(`/attendance${qs}`, 'admin');
    expect(res.status).toBe(400);
  });
});
