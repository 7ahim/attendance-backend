import express from 'express';
import request from 'supertest';
import { createLoginLimiter } from '../src/middleware/rateLimit';

function buildApp(max: number, statusToReturn: number) {
  const testApp = express();
  testApp.post('/login', createLoginLimiter(max), (_req, res) => {
    res.status(statusToReturn).json({});
  });
  return testApp;
}

describe('login rate limiter', () => {
  it('blocks with 429 after too many failed attempts', async () => {
    const testApp = buildApp(3, 401);
    for (let i = 0; i < 3; i++) {
      expect((await request(testApp).post('/login')).status).toBe(401);
    }
    const blocked = await request(testApp).post('/login');
    expect(blocked.status).toBe(429);
    expect(blocked.body).toEqual({ error: 'Too many login attempts. Try again later.' });
  });

  it('does not count successful logins', async () => {
    const testApp = buildApp(3, 200);
    for (let i = 0; i < 6; i++) {
      expect((await request(testApp).post('/login')).status).toBe(200);
    }
  });
});
