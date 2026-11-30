import request from 'supertest';
import { app } from '../src/app';
import { clock } from '../src/utils/clock';
import { loginCookie, TEST_PASSWORD } from './helpers/auth';
import {
  closePool,
  createDepartment,
  createUser,
  insertAttendance,
  pool,
  resetDb,
} from './helpers/db';

// The pretend "now" for every test: Monday 2 March 2026, 10:00 (office zone in tests is UTC).
const NOW = '2026-03-02T10:00:00Z';

const ids: Record<string, string> = {};
const cookies: Record<string, string> = {};
const leaveIds: Record<string, string> = {};

const get = (path: string, who: string) => request(app).get(path).set('Cookie', cookies[who]);
const post = (path: string, who: string) => request(app).post(path).set('Cookie', cookies[who]);

async function applyForLeave(who: string, startDate: string, endDate: string, reason = 'Family event') {
  return post('/leave', who).send({ startDate, endDate, reason });
}

async function leaveStatus(id: string): Promise<string> {
  const { rows } = await pool.query<{ status: string }>(
    'SELECT status FROM leave_requests WHERE id = $1',
    [id],
  );
  return rows[0].status;
}

async function auditCountFor(entityId: string): Promise<number> {
  const { rows } = await pool.query<{ n: number }>(
    'SELECT count(*)::int AS n FROM audit_log WHERE entity_id = $1',
    [entityId],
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
    ['mgrEng2', 'manager', ids.eng],
    ['mgrSales', 'manager', ids.sales],
    ['empA', 'employee', ids.eng],
    ['empB', 'employee', ids.eng],
    ['empE', 'employee', ids.sales],
  ];
  for (const [key, role, departmentId] of users) {
    const email = `${key.toLowerCase()}@example.com`;
    ids[key] = await createUser({ email, password: TEST_PASSWORD, role, departmentId, name: key });
    cookies[key] = await loginCookie(email);
  }
});

beforeEach(() => {
  jest.spyOn(clock, 'now').mockReturnValue(new Date(NOW));
});

afterEach(() => {
  jest.restoreAllMocks();
});

afterAll(closePool);

describe('POST /leave (apply)', () => {
  it('requires login', async () => {
    expect((await request(app).post('/leave').send({})).status).toBe(401);
  });

  it('an admin cannot apply for leave', async () => {
    const res = await applyForLeave('admin', '2026-03-10', '2026-03-12');
    expect(res.status).toBe(403);
    const { rows } = await pool.query('SELECT 1 FROM leave_requests WHERE user_id = $1', [ids.admin]);
    expect(rows).toHaveLength(0);
  });

  it('creates a pending request owned by the logged-in user', async () => {
    const res = await applyForLeave('empA', '2026-03-10', '2026-03-12');
    expect(res.status).toBe(201);
    expect(res.body.leaveRequest).toMatchObject({
      userId: ids.empA,
      startDate: '2026-03-10',
      endDate: '2026-03-12',
      status: 'pending',
      reviewedBy: null,
    });
    leaveIds.a1 = res.body.leaveRequest.id;
  });

  it('lets the same person book the next day (adjacent, not overlapping)', async () => {
    const res = await applyForLeave('empA', '2026-03-13', '2026-03-13');
    expect(res.status).toBe(201);
    leaveIds.a2 = res.body.leaveRequest.id;
  });

  it('rejects overlapping requests with 409', async () => {
    const res = await applyForLeave('empA', '2026-03-12', '2026-03-14');
    expect(res.status).toBe(409);
  });

  it('the same dates are fine for a different person', async () => {
    const b = await applyForLeave('empB', '2026-03-10', '2026-03-10');
    expect(b.status).toBe(201);
    leaveIds.b1 = b.body.leaveRequest.id;

    const e = await applyForLeave('empE', '2026-03-10', '2026-03-11');
    expect(e.status).toBe(201);
    leaveIds.e1 = e.body.leaveRequest.id;

    const m = await applyForLeave('mgrEng', '2026-03-20', '2026-03-21');
    expect(m.status).toBe(201);
    leaveIds.m1 = m.body.leaveRequest.id;

    const m2 = await applyForLeave('mgrEng2', '2026-03-25', '2026-03-25');
    expect(m2.status).toBe(201);
    leaveIds.m2 = m2.body.leaveRequest.id;
  });

  it.each([
    ['start date in the past', { startDate: '2026-03-01', endDate: '2026-03-05', reason: 'x' }],
    ['end before start', { startDate: '2026-04-05', endDate: '2026-04-01', reason: 'x' }],
    ['not a real date', { startDate: '2026-02-31', endDate: '2026-03-05', reason: 'x' }],
    ['longer than 60 days', { startDate: '2026-05-01', endDate: '2026-08-01', reason: 'x' }],
    ['empty reason', { startDate: '2026-04-01', endDate: '2026-04-02', reason: '   ' }],
    ['reason too long', { startDate: '2026-04-01', endDate: '2026-04-02', reason: 'x'.repeat(501) }],
    ['missing dates', { reason: 'x' }],
    [
      'a userId field (cannot apply for someone else)',
      { startDate: '2026-04-01', endDate: '2026-04-02', reason: 'x', userId: 'someone-else' },
    ],
    [
      'a status field (cannot self-approve)',
      { startDate: '2026-04-01', endDate: '2026-04-02', reason: 'x', status: 'approved' },
    ],
  ])('rejects %s with 400', async (_label, body) => {
    const res = await post('/leave', 'empA').send(body);
    expect(res.status).toBe(400);
  });
});

describe('approve / reject: who is blocked', () => {
  it('requires login', async () => {
    expect((await request(app).post(`/leave/${leaveIds.a1}/approve`)).status).toBe(401);
  });

  it('an employee cannot approve their own request', async () => {
    const res = await post(`/leave/${leaveIds.a1}/approve`, 'empA');
    expect(res.status).toBe(403);
    expect(await leaveStatus(leaveIds.a1)).toBe('pending');
  });

  it("an employee cannot approve a colleague's request", async () => {
    const res = await post(`/leave/${leaveIds.a1}/approve`, 'empB');
    expect(res.status).toBe(403);
    expect(await leaveStatus(leaveIds.a1)).toBe('pending');
  });

  it('a manager from ANOTHER department cannot approve or reject (and nothing is logged)', async () => {
    const approve = await post(`/leave/${leaveIds.a1}/approve`, 'mgrSales');
    const reject = await post(`/leave/${leaveIds.a1}/reject`, 'mgrSales');
    expect(approve.status).toBe(403);
    expect(reject.status).toBe(403);
    expect(await leaveStatus(leaveIds.a1)).toBe('pending');
    expect(await auditCountFor(leaveIds.a1)).toBe(0);
  });

  it('a manager cannot approve their own request', async () => {
    const res = await post(`/leave/${leaveIds.m1}/approve`, 'mgrEng');
    expect(res.status).toBe(403);
    expect(await leaveStatus(leaveIds.m1)).toBe('pending');
  });

  it("a manager cannot approve another manager's request, even in the same department", async () => {
    const res = await post(`/leave/${leaveIds.m2}/approve`, 'mgrEng');
    expect(res.status).toBe(403);
    expect(await leaveStatus(leaveIds.m2)).toBe('pending');
  });

  it("an admin cannot approve or reject an employee's request (that is the manager's job)", async () => {
    const approve = await post(`/leave/${leaveIds.a1}/approve`, 'admin');
    const reject = await post(`/leave/${leaveIds.a1}/reject`, 'admin');
    expect(approve.status).toBe(403);
    expect(reject.status).toBe(403);
    expect(await leaveStatus(leaveIds.a1)).toBe('pending');
    expect(await auditCountFor(leaveIds.a1)).toBe(0);
  });

  it('returns 404 for an unknown request and 400 for a bad id', async () => {
    const unknown = '11111111-1111-4111-8111-111111111111';
    expect((await post(`/leave/${unknown}/approve`, 'admin')).status).toBe(404);
    expect((await post('/leave/not-a-uuid/approve', 'admin')).status).toBe(400);
  });

  it('rejects a body on approve', async () => {
    const res = await post(`/leave/${leaveIds.a1}/approve`, 'mgrEng').send({ status: 'approved' });
    expect(res.status).toBe(400);
  });
});

describe('approve / reject: allowed paths', () => {
  it('a manager of the same department approves an employee and the audit log records it', async () => {
    const res = await post(`/leave/${leaveIds.a1}/approve`, 'mgrEng');
    expect(res.status).toBe(200);
    expect(res.body.leaveRequest).toMatchObject({ status: 'approved', reviewedBy: ids.mgrEng });
    expect(res.body.leaveRequest.reviewedAt).not.toBeNull();

    const { rows } = await pool.query(
      'SELECT actor_id, action, entity_type, details FROM audit_log WHERE entity_id = $1',
      [leaveIds.a1],
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      actor_id: ids.mgrEng,
      action: 'leave.approved',
      entity_type: 'leave_request',
      details: { requesterId: ids.empA, startDate: '2026-03-10', endDate: '2026-03-12' },
    });
  });

  it('a decided request cannot be decided again', async () => {
    expect((await post(`/leave/${leaveIds.a1}/approve`, 'mgrEng')).status).toBe(409);
    expect((await post(`/leave/${leaveIds.a1}/reject`, 'mgrEng')).status).toBe(409);
    expect(await leaveStatus(leaveIds.a1)).toBe('approved');
    expect(await auditCountFor(leaveIds.a1)).toBe(1);
  });

  it('a manager can reject, and a rejected request frees the dates', async () => {
    const res = await post(`/leave/${leaveIds.b1}/reject`, 'mgrEng');
    expect(res.status).toBe(200);
    expect(res.body.leaveRequest.status).toBe('rejected');

    const again = await applyForLeave('empB', '2026-03-10', '2026-03-10');
    expect(again.status).toBe(201);
  });

  it("an admin can approve a manager's request", async () => {
    const res = await post(`/leave/${leaveIds.m1}/approve`, 'admin');
    expect(res.status).toBe(200);
    expect(res.body.leaveRequest.reviewedBy).toBe(ids.admin);
  });

  it('two reviewers racing on one request: exactly one wins', async () => {
    const responses = await Promise.all([
      post(`/leave/${leaveIds.m2}/approve`, 'admin'),
      post(`/leave/${leaveIds.m2}/reject`, 'admin'),
    ]);
    expect(responses.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(await auditCountFor(leaveIds.m2)).toBe(1);
  });
});

describe('who can see which requests', () => {
  it('GET /leave/me returns only my own, with a status filter', async () => {
    const all = await get('/leave/me', 'empA');
    expect(all.status).toBe(200);
    expect(all.body.total).toBe(2);
    expect(all.body.data.every((r: { userId: string }) => r.userId === ids.empA)).toBe(true);

    const pending = await get('/leave/me?status=pending', 'empA');
    expect(pending.body.total).toBe(1);
    expect(pending.body.data[0].id).toBe(leaveIds.a2);
  });

  it('GET /leave/me rejects a userId parameter', async () => {
    expect((await get(`/leave/me?userId=${ids.empB}`, 'empA')).status).toBe(400);
  });

  it('GET /leave/:id: owner, same-department manager and admin may read it', async () => {
    expect((await get(`/leave/${leaveIds.a1}`, 'empA')).status).toBe(200);
    expect((await get(`/leave/${leaveIds.a1}`, 'mgrEng')).status).toBe(200);
    expect((await get(`/leave/${leaveIds.a1}`, 'admin')).status).toBe(200);
  });

  it('GET /leave/:id: another employee and a manager from another department are blocked', async () => {
    expect((await get(`/leave/${leaveIds.a1}`, 'empB')).status).toBe(403);
    expect((await get(`/leave/${leaveIds.a1}`, 'mgrSales')).status).toBe(403);
  });

  it('GET /leave blocks employees', async () => {
    expect((await get('/leave', 'empA')).status).toBe(403);
  });

  it("GET /leave: a manager only sees their own department's employees", async () => {
    const res = await get('/leave', 'mgrEng');
    expect(res.status).toBe(200);
    const owners = new Set(res.body.data.map((r: { userId: string }) => r.userId));
    expect(owners.has(ids.empE)).toBe(false);
    // Managers (even in the same department) are not in a manager's list: an admin reviews those.
    expect(owners).toEqual(new Set([ids.empA, ids.empB]));

    const sales = await get('/leave', 'mgrSales');
    expect(sales.body.total).toBe(1);
    expect(sales.body.data[0].userId).toBe(ids.empE);
  });

  it('GET /leave: a manager asking for another department gets 403', async () => {
    expect((await get(`/leave?departmentId=${ids.sales}`, 'mgrEng')).status).toBe(403);
  });

  it("GET /leave: a manager filtering by another department's user gets nothing", async () => {
    const res = await get(`/leave?userId=${ids.empE}`, 'mgrEng');
    expect(res.status).toBe(200);
    expect(res.body.total).toBe(0);
  });

  it("GET /leave: an admin sees only managers' requests and can filter by status", async () => {
    const all = await get('/leave', 'admin');
    expect(all.body.total).toBe(2);
    const owners = new Set(all.body.data.map((r: { userId: string }) => r.userId));
    expect(owners).toEqual(new Set([ids.mgrEng, ids.mgrEng2]));

    // Both manager requests were decided above, so none are pending any more.
    const pending = await get('/leave?status=pending', 'admin');
    expect(pending.body.total).toBe(0);
    const approved = await get('/leave?status=approved', 'admin');
    expect(approved.body.data.some((r: { userId: string }) => r.userId === ids.mgrEng)).toBe(true);
  });

  it.each([
    ['unknown status', '?status=maybe'],
    ['userId not a uuid', '?userId=1%20OR%201=1'],
    ['limit too large', '?limit=101'],
  ])('GET /leave rejects %s with 400', async (_label, qs) => {
    expect((await get(`/leave${qs}`, 'admin')).status).toBe(400);
  });
});

describe('approved leave shows up as on_leave in attendance', () => {
  const RANGE = 'from=2026-03-09&to=2026-03-14';

  it('shows each approved leave day for the person, and nothing for pending or rejected leave', async () => {
    const res = await get(`/attendance/me?${RANGE}`, 'empA');
    expect(res.status).toBe(200);
    // a1 (10-12) is approved; a2 (13) is still pending, so it must not appear
    expect(res.body.data.map((r: { workDate: string }) => r.workDate)).toEqual([
      '2026-03-12',
      '2026-03-11',
      '2026-03-10',
    ]);
    for (const row of res.body.data) {
      expect(row).toMatchObject({
        status: 'on_leave',
        id: null,
        checkInAt: null,
        checkOutAt: null,
        userId: ids.empA,
      });
    }
    expect(res.body.total).toBe(3);
  });

  it("empB's rejected request does not show as leave", async () => {
    const res = await get(`/attendance/me?${RANGE}`, 'empB');
    expect(res.body.total).toBe(0);
  });

  it('is scoped like the rest of the attendance list', async () => {
    const eng = await get(`/attendance?${RANGE}`, 'mgrEng');
    expect(eng.body.total).toBe(3);
    const sales = await get(`/attendance?${RANGE}`, 'mgrSales');
    expect(sales.body.total).toBe(0);
    const admin = await get(`/attendance?${RANGE}`, 'admin');
    expect(admin.body.total).toBe(3);
  });

  it('a real attendance record on a leave day is shown as present, not on_leave', async () => {
    await insertAttendance({
      userId: ids.empA,
      workDate: '2026-03-11',
      checkInAt: '2026-03-11T09:00:00Z',
      checkOutAt: '2026-03-11T17:00:00Z',
      workedMinutes: 480,
    });
    const res = await get(`/attendance/me?${RANGE}`, 'empA');
    const byDate = Object.fromEntries(
      res.body.data.map((r: { workDate: string; status: string }) => [r.workDate, r.status]),
    );
    expect(byDate).toEqual({
      '2026-03-12': 'on_leave',
      '2026-03-11': 'present',
      '2026-03-10': 'on_leave',
    });
    expect(res.body.total).toBe(3);
  });

  it('check-in responses carry status "present"', async () => {
    jest.spyOn(clock, 'now').mockReturnValue(new Date('2026-03-03T09:00:00Z'));
    const res = await post('/attendance/check-in', 'empB');
    expect(res.status).toBe(201);
    expect(res.body.attendance.status).toBe('present');
  });
});