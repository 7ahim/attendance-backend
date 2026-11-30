import express from 'express';
import request from 'supertest';
import { createAdminWriteLimiter, createApiLimiter, createLoginLimiter } from '../src/middleware/rateLimit';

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

describe('general API limiter', () => {
  function buildApiApp(max: number) {
    const testApp = express();
    testApp.use(createApiLimiter(max));
    testApp.get('/thing', (_req, res) => {
      res.json({});
    });
    testApp.get('/health', (_req, res) => {
      res.json({ status: 'ok' });
    });
    return testApp;
  }

  it('blocks with 429 once the limit is passed, whatever the outcome', async () => {
    const testApp = buildApiApp(3);
    for (let i = 0; i < 3; i++) {
      expect((await request(testApp).get('/thing')).status).toBe(200);
    }
    const blocked = await request(testApp).get('/thing');
    expect(blocked.status).toBe(429);
    expect(blocked.body.error).toMatch(/too many requests/i);
  });

  it('never blocks /health', async () => {
    const testApp = buildApiApp(1);
    for (let i = 0; i < 5; i++) {
      expect((await request(testApp).get('/health')).status).toBe(200);
    }
  });
});

describe('admin write limiter', () => {
  it('blocks with 429 after too many account changes', async () => {
    const testApp = express();
    testApp.post('/users', createAdminWriteLimiter(2), (_req, res) => {
      res.status(201).json({});
    });
    expect((await request(testApp).post('/users')).status).toBe(201);
    expect((await request(testApp).post('/users')).status).toBe(201);
    const blocked = await request(testApp).post('/users');
    expect(blocked.status).toBe(429);
    expect(blocked.body.error).toMatch(/too many account changes/i);
  });
});