// Runs before every test file. Fake, test-only values; ??= keeps real env vars if already set.
// Tests use their OWN database (attendance_test) so they never wipe your dev data.
process.env.NODE_ENV ??= 'test';
process.env.DATABASE_URL ??= 'postgres://attendance:attendance@localhost:5432/attendance_test';
process.env.JWT_SECRET ??= 'test-only-jwt-secret-0123456789abcdef';
process.env.CORS_ORIGIN ??= 'http://localhost:3001';