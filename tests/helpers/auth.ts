import request from 'supertest';
import { app } from '../../src/app';

export const TEST_PASSWORD = 'Str0ng-test-password';

// Logs in and returns the value to send back in a "Cookie" request header.
export async function loginCookie(email: string, password: string = TEST_PASSWORD): Promise<string> {
  const res = await request(app).post('/auth/login').send({ email, password });
  const raw = ([] as string[]).concat(res.headers['set-cookie'] ?? []);
  return raw.map((cookie) => cookie.split(';')[0]).join('; ');
}
