# Attendance Backend

REST API for an **Office Attendance Management System**: employees check in and out, managers see and
approve things for their own department, and admins see everything. It is the backend half of a
two-repository project. The frontend (Next.js) talks to this API only over REST.

**Stack:** Node.js 22, Express, TypeScript, PostgreSQL, Zod, helmet, express-rate-limit, bcrypt, JWT in an httpOnly cookie, Jest + Supertest, ESLint, Docker, GitHub Actions.

## Features

- Login, logout and "who am I" with role-based access control (`admin`, `manager`, `employee`)
- Check-in and check-out with working hours, plus late and early-leave detection against configurable shift times
- Duplicate check-ins are impossible: the database has `UNIQUE (user_id, work_date)`
- Departments: a manager only sees and manages their own department's people, records and leave requests (enforced on the server)
- Leave requests (apply, approve, reject). Managers decide their department's employees, admins decide managers. Approved leave days show as `on_leave` in attendance
- Monthly report per person (days present, late and early-leave counts, leave days, total hours) with a CSV export that escapes formula injection
- Admin account management: create accounts, list them and deactivate them (history is kept)
- Audit log of who approved or changed what, plus a seed script with demo users

## Documentation

| File | What it covers |
|---|---|
| [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) | Diagrams, auth flow, ER diagram, permission matrix, CI/CD flow, trust boundaries |
| [`docs/DECISIONS.md`](docs/DECISIONS.md) | Why each technical choice was made, as short decision records |
| [`docs/SECURITY.md`](docs/SECURITY.md) | What each pipeline stage protects against, and what it does **not** cover |
| `docs/AI_USAGE.md` | How AI tools were used and checked (added in Docs part 3) |

Frontend repository: `https://github.com/7ahim/attendance-frontend`

## Run locally with Docker

You need Docker with Compose. This starts PostgreSQL, runs the migrations, then starts the API.

```bash
cp .env.example .env            # PowerShell: Copy-Item .env.example .env
```

Open `.env` and set two values:

- `JWT_SECRET`: generate one with `openssl rand -hex 32` (or `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`)
- `POSTGRES_PASSWORD`: any password. You use it again in the seed command below

Also set `SEED_PASSWORD` (at least 12 characters). It becomes the password of every demo user.

```bash
docker compose up --build
curl http://localhost:3000/health        # {"status":"ok"}
```

Compose runs the API in development mode so cookies work over plain `http://localhost`.
The database is published on **your computer only** at `127.0.0.1:5433` (not 5432, so it does not clash with a Postgres you may have installed).

Create the demo users from your computer, pointing the seed script at that port:

```bash
npm install
# bash
DATABASE_URL=postgres://attendance:<POSTGRES_PASSWORD>@localhost:5433/attendance npm run db:seed
# PowerShell
$env:DATABASE_URL="postgres://attendance:<POSTGRES_PASSWORD>@localhost:5433/attendance"; npm run db:seed
```

Stop everything with `docker compose down` (add `-v` to also delete the database volume).

## Run locally without Docker

You need Node.js 20 or newer and PostgreSQL 13 or newer.

```bash
createdb attendance                       # or: psql -c "CREATE DATABASE attendance;"
cp .env.example .env                      # PowerShell: Copy-Item .env.example .env
```

In `.env` set `DATABASE_URL` for your local database (for example `postgres://user:password@localhost:5432/attendance`),
a real `JWT_SECRET`, and a `SEED_PASSWORD` of at least 12 characters. Then:

```bash
npm install
npm run db:migrate        # creates the tables (safe to run again)
npm run db:seed           # creates the demo users (safe to run again, refuses to run in production)
npm run dev               # API on http://localhost:3000, restarts on file changes
```

### Demo users

The seed script creates one admin, two managers and five employees across two departments.
Every one of them has the password you set in `SEED_PASSWORD`.

| Email | Role | Department |
|---|---|---|
| `admin@predigle.com` | admin | none |
| `manager.eng@predigle.com` | manager | Engineering |
| `manager.sales@predigle.com` | manager | Sales |
| `evan@predigle.com`, `emma@predigle.com`, `eli@predigle.com` | employee | Engineering |
| `ella@predigle.com`, `ethan@predigle.com` | employee | Sales |

These are demo accounts for local use only. Never seed a shared or production database with them.

## Environment variables

The app checks every variable at startup and **exits with a clear message if one is missing or invalid**.
Only `.env.example` is committed. Never commit `.env`.

| Variable | Required | Default | Description |
|---|---|---|---|
| `NODE_ENV` | no | `development` | `development`, `test` or `production`. The Docker image sets `production` |
| `PORT` | no | `3000` | Port the API listens on |
| `DATABASE_URL` | **yes** | none | PostgreSQL connection string (`postgres://user:password@host:port/db`) |
| `JWT_SECRET` | **yes** | none | At least 32 characters. The `change-me...` placeholder is rejected in production |
| `JWT_EXPIRES_IN_HOURS` | no | `8` | Login lifetime, 1 to 24 |
| `CORS_ORIGIN` | **yes** | none | Allowed frontend origins, comma-separated, no trailing slash, no wildcard |
| `COOKIE_SAMESITE` | no | `lax` | `lax`, `strict` or `none`. `none` is only accepted in production and is needed when the frontend and API are on different domains |
| `OFFICE_TIMEZONE` | no | `UTC` | IANA name, for example `Asia/Kolkata`. Decides which calendar day a check-in belongs to |
| `SHIFT_START` | no | `09:00` | Shift start (24h `HH:MM`) |
| `SHIFT_END` | no | `17:00` | Shift end. Must be later than `SHIFT_START` |
| `GRACE_MINUTES` | no | `10` | Minutes of grace for late arrival and early leave, 0 to 120 |
| `SEED_PASSWORD` | seed only | none | Shared password of the demo users, at least 12 characters |
| `POSTGRES_USER`, `POSTGRES_PASSWORD`, `POSTGRES_DB`, `DB_HOST_PORT` | Docker Compose only | `attendance`, none, `attendance`, `5433` | Settings of the local database container |

## Tests

Tests run against a **real PostgreSQL database** and use a separate database called `attendance_test`, so they never touch your dev data.
They refuse to run if the database name does not contain `test`, because they wipe their tables.

```bash
npm run lint
npm run typecheck
npm test                  # all tests
npm run test:coverage     # with a coverage report in coverage/
```

Create the test database once:

```bash
# local Postgres
createdb attendance_test
# or the Compose database
docker compose exec db psql -U attendance -d attendance -c "CREATE DATABASE attendance_test;"
```

By default the tests connect to `postgres://attendance:attendance@localhost:5432/attendance_test`.
To use another server, set `DATABASE_URL` in your shell (a value in `.env` is not used by the tests). For the Compose database:

```bash
# bash
DATABASE_URL=postgres://attendance:<POSTGRES_PASSWORD>@localhost:5433/attendance_test npm test
# PowerShell
$env:DATABASE_URL="postgres://attendance:<POSTGRES_PASSWORD>@localhost:5433/attendance_test"; npm test
```

The migrations are applied to the test database automatically before the tests start.

## API overview

All endpoints except `/health` and the two login endpoints need a logged-in user.
The full role-by-role table is in [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md#4-role-and-permission-matrix).

| Area | Endpoints |
|---|---|
| Health | `GET /health` |
| Auth | `POST /auth/login`, `POST /auth/logout`, `GET /auth/me` |
| Attendance | `POST /attendance/check-in`, `POST /attendance/check-out`, `GET /attendance/me`, `GET /attendance` |
| Departments | `GET /departments`, `POST /departments`, `PATCH /departments/:id`, `GET /departments/:id/users` |
| Leave | `POST /leave`, `GET /leave/me`, `GET /leave`, `GET /leave/:id`, `POST /leave/:id/approve`, `POST /leave/:id/reject` |
| Reports | `GET /reports/monthly?month=YYYY-MM`, `GET /reports/monthly/export?month=YYYY-MM` (CSV) |
| Users | `GET /users`, `POST /users`, `DELETE /users/:id` (admin only) |
| Audit | `GET /audit-log` (admin only) |

Errors are JSON: `{ "error": "message" }`, and validation errors add `"details"`. Lists are paged with `page` and `limit`.

Rate limits apply per IP and return `429`: 600 requests per 15 minutes in general (`/health` is exempt), 10 failed logins per 15 minutes, and 60 account changes per 15 minutes.

**Production note:** a fresh production database has no users. The seed script refuses to run in production, and `POST /users` needs a logged-in admin, so the first admin has to be created some other way. See `docs/SECURITY.md`.

## CI/CD pipeline

`main` is protected and is the only deploy branch. All work happens on `feature/<name>` branches and reaches `main` through a pull request.
Commits follow [Conventional Commits](https://www.conventionalcommits.org/).

**CI** (`.github/workflows/ci.yml`) runs on every pull request and on every push to `main`. Its permissions are read-only, and every third-party action is pinned to a full commit SHA.

| Job | What it does |
|---|---|
| Lint and type-check | ESLint and `tsc --noEmit` |
| Tests with coverage | Jest and Supertest against a PostgreSQL service container |
| Secret scan | Gitleaks over the full git history |
| Dependency audit | `npm audit --audit-level=high` |
| CodeQL | Static analysis of the TypeScript code |
| Docker build and Trivy scan | Builds the image, checks it runs as non-root, starts it and calls `/health`, then fails on any fixable HIGH or CRITICAL vulnerability |

**CD** (`.github/workflows/cd.yml`) runs only after CI succeeds on `main`. The `publish` job (the only one with `packages: write`) builds the image,
scans it again and pushes it to GitHub Container Registry tagged with the commit SHA and `latest`. The `deploy` job calls a Render deploy hook for that exact SHA
and then checks `/health` with retries. It needs the secret `RENDER_DEPLOY_HOOK_URL` and the variable `API_BASE_URL`.

**Dependabot** (`.github/dependabot.yml`) opens weekly update pull requests for npm, Docker, Docker Compose and GitHub Actions.

## Project structure

```
migrations/          Plain SQL files, applied in order by the migration runner
src/
  app.ts             Builds the Express app (used by tests)
  server.ts          Starts listening and handles shutdown
  config/            Environment validation, cookie and shift settings
  db/                Connection pool, migration runner, transactions, seed script
  middleware/        authenticate, role and department guards, rate limits, origin check, error handler
  routes/            One file per area: auth, attendance, departments, leave, reports, users, audit
  services/          Audit logging
  utils/             Small helpers: validation, time zones, CSV, passwords, tokens
tests/               Jest + Supertest tests and helpers
.github/             CI, CD and Dependabot configuration
Dockerfile           Multi-stage build, non-root user, health check
docker-compose.yml   Local API + PostgreSQL
```
