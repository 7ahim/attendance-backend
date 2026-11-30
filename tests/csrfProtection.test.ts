import jwt from 'jsonwebtoken';
import request from 'supertest';
import { app } from '../src/app';
import { env } from '../src/config/env';
import { closePool, createDepartment, createUser, pool, resetDb } from './helpers/db';

const PASSWORD = 'Str0ng-test-password';
const ALLOWED_ORIGIN = 'http://localhost:3001';

let employeeId: string;

function login(email: string, password: string = PASSWORD) {
  return request(app).post('/auth/login').send({ email, password });
}

// Turns a Set-Cookie response header into a Cookie request header.
function cookieFrom(res: request.Response): string {
  const raw = ([] as string[]).concat(res.headers['set-cookie'] ?? []);
  return raw.map((cookie) => cookie.split(';')[0]).join('; ');
}

beforeAll(async () => {
  await resetDb();
  const departmentId = await createDepartment('Engineering');
  employeeId = await createUser({
    email: 'emp@example.com',
    password: PASSWORD,
    role: 'employee',
    departmentId,
  });
  await createUser({ email: 'admin@example.com', password: PASSWORD, role: 'admin' });
  await createUser({
    email: 'inactive@example.com',
    password: PASSWORD,
    role: 'employee',
    departmentId,
    isActive: false,
  });
});

afterAll(closePool);

describe('POST /auth/login', () => {
  it('logs in, sets an httpOnly cookie and never returns the token or hash in the body', async () => {
    const res = await login('emp@example.com');
    expect(res.status).toBe(200);
    expect(res.body.user).toMatchObject({ email: 'emp@example.com', role: 'employee' });
    expect(JSON.stringify(res.body)).not.toMatch(/token|password|hash/i);

    const cookies = ([] as string[]).concat(res.headers['set-cookie'] ?? []);
    expect(cookies).toHaveLength(1);
    expect(cookies[0]).toMatch(/^token=/);
    expect(cookies[0]).toMatch(/HttpOnly/i);
    expect(cookies[0]).toMatch(/SameSite=Lax/i);
  });

  it('treats the email case-insensitively', async () => {
    const res = await login('EMP@Example.com');
    expect(res.status).toBe(200);
  });

  it('gives the same generic error for wrong password and unknown email', async () => {
    const wrongPassword = await login('emp@example.com', 'wrong-password-123');
    const unknownEmail = await login('nobody@example.com');
    expect(wrongPassword.status).toBe(401);
    expect(unknownEmail.status).toBe(401);
    expect(wrongPassword.body).toEqual({ error: 'Invalid email or password' });
    expect(unknownEmail.body).toEqual(wrongPassword.body);
  });

  it('rejects inactive users with the same generic error', async () => {
    const res = await login('inactive@example.com');
    expect(res.status).toBe(401);
    expect(res.body).toEqual({ error: 'Invalid email or password' });
  });

  it('validates the body with Zod', async () => {
    const res = await request(app).post('/auth/login').send({ email: 'emp@example.com' });
    expect(res.status).toBe(400);
    expect(res.body.error).toBe('Validation failed');
  });
});

describe('GET /auth/me', () => {
  it('returns 401 without a cookie', async () => {
    const res = await request(app).get('/auth/me');
    expect(res.status).toBe(401);
  });

  it('returns the current user with a valid cookie', async () => {
    const cookie = cookieFrom(await login('admin@example.com'));
    const res = await request(app).get('/auth/me').set('Cookie', cookie);
    expect(res.status).toBe(200);
    expect(res.body.user).toMatchObject({ email: 'admin@example.com', role: 'admin' });
    expect(res.headers['cache-control']).toBe('no-store');
  });

  const badTokens: Array<[string, () => string]> = [
    ['garbage', () => 'not-a-jwt'],
    ['signed with another secret', () => jwt.sign({}, 'x'.repeat(40), { subject: employeeId })],
    [
      'expired',
      () =>
        jwt.sign({ exp: Math.floor(Date.now() / 1000) - 10 }, env.JWT_SECRET, {
          subject: employeeId,
        }),
    ],
    ['alg none', () => jwt.sign({ sub: employeeId }, '', { algorithm: 'none' })],
    ['subject is not a uuid', () => jwt.sign({}, env.JWT_SECRET, { subject: 'abc' })],
  ];

  it.each(badTokens)('rejects a token that is %s', async (_name, makeToken) => {
    const res = await request(app).get('/auth/me').set('Cookie', `token=${makeToken()}`);
    expect(res.status).toBe(401);
  });

  it('rejects a still-valid token after the user is deactivated', async () => {
    await createUser({ email: 'temp@example.com', password: PASSWORD, role: 'admin' });
    const cookie = cookieFrom(await login('temp@example.com'));
    expect((await request(app).get('/auth/me').set('Cookie', cookie)).status).toBe(200);

    await pool.query('UPDATE users SET is_active = false WHERE email = $1', ['temp@example.com']);
    expect((await request(app).get('/auth/me').set('Cookie', cookie)).status).toBe(401);
  });
});

describe('POST /auth/logout', () => {
  it('clears the cookie', async () => {
    const res = await request(app).post('/auth/logout');
    expect(res.status).toBe(200);
    const cookies = ([] as string[]).concat(res.headers['set-cookie'] ?? []);
    expect(cookies[0]).toMatch(/^token=;/);
    expect(cookies[0]).toMatch(/Expires=Thu, 01 Jan 1970/i);
  });
});

describe('origin check (CSRF defence)', () => {
  it('blocks state-changing requests from an unknown origin', async () => {
    const res = await request(app)
      .post('/auth/login')
      .set('Origin', 'http://evil.example')
      .send({ email: 'emp@example.com', password: PASSWORD });
    expect(res.status).toBe(403);
    expect(res.body).toEqual({ error: 'Origin not allowed' });
  });

  it('blocks a browser request from the configured frontend that lacks the CSRF header', async () => {
    const res = await request(app)
      .post('/auth/login')
      .set('Origin', ALLOWED_ORIGIN)
      .send({ email: 'emp@example.com', password: PASSWORD });
    expect(res.status).toBe(403);
    expect(res.body).toEqual({ error: 'Missing CSRF header' });
  });

  it('allows state-changing requests from the configured frontend with the CSRF header', async () => {
    const res = await request(app)
      .post('/auth/login')
      .set('Origin', ALLOWED_ORIGIN)
      .set('X-Requested-With', 'XMLHttpRequest')
      .send({ email: 'emp@example.com', password: PASSWORD });
    expect(res.status).toBe(200);
  });
});