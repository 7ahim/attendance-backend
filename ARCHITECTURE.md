# Architecture

This document describes how the backend is built, who can do what, and how code gets from a developer's laptop to production.
All diagrams are [Mermaid](https://mermaid.js.org/) and render directly on GitHub.

Contents: [1. Components](#1-components) · [2. Authentication flow](#2-authentication-flow) · [3. Data model](#3-data-model) · [4. Deployment and CI/CD flow](#4-deployment-and-cicd-flow) · [5. Trust boundaries](#5-trust-boundaries)

## 1. Components

The system is two repositories. The frontend is a client-only Next.js app and holds no business rules or secrets.
This repository is the API. It is the only thing that talks to the database.

```mermaid
flowchart LR
    user(["User's browser"])
    subgraph fe["attendance-frontend (separate repo)"]
        next["Next.js app<br/>client-side only"]
    end
    subgraph be["attendance-backend (this repo)"]
        api["Express API<br/>TypeScript"]
    end
    db[("PostgreSQL")]

    user -->|"loads the pages"| next
    next -->|"REST and JSON over HTTPS<br/>httpOnly cookie"| api
    api -->|"parameterised SQL<br/>(pg driver)"| db
```

Every request to the API goes through the same chain, in this order. Anything that fails stops the request early.

```mermaid
flowchart TD
    A["Incoming request"] --> B["helmet: security headers"]
    B --> C["cors: allowed origins only"]
    C --> C2["rate limit: 600 requests per 15 minutes<br/>per IP (not /health)"]
    C2 --> D["originCheck: unknown Origin is refused<br/>on POST, PUT, PATCH, DELETE"]
    D --> E["express.json: body limit 10 kb"]
    E --> F["cookieParser"]
    F --> G["Router (auth, attendance, leave, ...)"]
    G --> H["authenticate: verify JWT,<br/>load user from the database"]
    H --> I["requireRole: is this role allowed?"]
    I --> J["Zod: validate params, query and body"]
    J --> K["Handler: ownership and department checks"]
    K --> L["Parameterised SQL"]
    L --> M["JSON response"]
    G -.->|"any error"| N["errorHandler: safe JSON,<br/>no stack trace in production"]
```

| Layer | Files | Responsibility |
|---|---|---|
| App wiring | `src/app.ts`, `src/server.ts` | `app.ts` builds the app (so tests can import it), `server.ts` listens and shuts down cleanly |
| Configuration | `src/config/` | Validates every environment variable at startup and exits if one is wrong |
| Middleware | `src/middleware/` | Authentication, role and department guards, rate limits (login, general, admin account changes), origin check, error handler |
| Routes | `src/routes/` | One file per area. Thin: validate, check permission, run a query, shape the response |
| Database | `src/db/`, `migrations/` | Connection pool, transactions, plain SQL migrations, seed script |
| Services and utils | `src/services/`, `src/utils/` | Audit logging, time zones, CSV escaping, passwords, tokens, shared validation and SQL helpers |

## 2. Authentication flow

The login token is a JWT stored in an **httpOnly cookie** set by the API, so JavaScript in the browser can never read it.
The token only contains the user's id. The role and department are read from the database on **every** request,
so deactivating a user or changing a role takes effect immediately even if their token is still valid.

```mermaid
sequenceDiagram
    autonumber
    participant B as Browser (frontend)
    participant A as API
    participant D as PostgreSQL

    B->>A: POST /auth/login with email and password
    A->>A: rate limit (failed attempts per IP) and Zod validation
    A->>D: find the user by email
    D-->>A: user row with password hash
    A->>A: bcrypt compare (a dummy hash is used for unknown emails)
    A-->>B: 200 with user data, plus Set-Cookie token (HttpOnly, SameSite, Secure in production)
    Note over B,A: The browser stores the cookie. Page scripts cannot read it.

    B->>A: GET /attendance/me (cookie is sent automatically)
    A->>A: verify JWT signature (HS256 only) and expiry
    A->>D: load the user by the id in the token
    D-->>A: role, department, is_active
    A->>A: refuse if inactive, then role and scope checks
    A->>D: select the caller's own records
    A-->>B: 200 with JSON

    B->>A: POST /auth/logout
    A-->>B: 200 and the cookie is cleared
```

| Property | How it is achieved |
|---|---|
| Generic login errors | Unknown email, wrong password and inactive account all return the same `401 Invalid email or password` |
| No timing leak | A dummy bcrypt comparison runs when the email does not exist |
| Brute-force limit | 10 failed logins per 15 minutes per IP (successful logins are not counted). A general limit of 600 requests per 15 minutes per IP covers every route except `/health` |
| CSRF defence | `SameSite` cookie, plus `originCheck`: a state-changing request whose `Origin` header is not in `CORS_ORIGIN` gets `403` |
| Token confusion | Only HS256 is accepted, so `alg: none` and similar tricks fail |
| Logout | Clears the cookie. The token itself is stateless and stays valid until it expires (default 8 hours) |

## 3. Data model

Plain SQL migrations create these tables. The database enforces the important rules itself, so a bug in the application cannot break them.

```mermaid
erDiagram
    DEPARTMENTS ||--o{ USERS : "has members"
    USERS ||--o{ ATTENDANCE : "records"
    USERS ||--o{ LEAVE_REQUESTS : "requests"
    USERS |o--o{ LEAVE_REQUESTS : "reviews"
    USERS |o--o{ AUDIT_LOG : "performs"

    DEPARTMENTS {
        uuid id PK
        text name UK "unique, case-insensitive"
        timestamptz created_at
    }
    USERS {
        uuid id PK
        text name
        text email UK "stored lowercase"
        text password_hash "bcrypt, never returned"
        text role "admin, manager or employee"
        uuid department_id FK "required unless admin"
        boolean is_active
        timestamptz created_at
    }
    ATTENDANCE {
        uuid id PK
        uuid user_id FK
        date work_date "UNIQUE with user_id"
        timestamptz check_in_at
        timestamptz check_out_at "null until checked out"
        boolean is_late
        boolean left_early
        int worked_minutes
        timestamptz created_at
    }
    LEAVE_REQUESTS {
        uuid id PK
        uuid user_id FK "the requester"
        date start_date
        date end_date "not before start_date"
        text reason
        text status "pending, approved or rejected"
        uuid reviewed_by FK "set when decided"
        timestamptz reviewed_at
        timestamptz created_at
    }
    AUDIT_LOG {
        bigint id PK
        uuid actor_id FK "kept as null if the user is removed"
        text action "for example leave.approved"
        text entity_type
        text entity_id
        jsonb details "no secrets"
        timestamptz created_at
    }
```

Rules enforced by the database (not only by the code):

- `UNIQUE (user_id, work_date)` on `attendance`: a second check-in on the same day is impossible, even with parallel requests.
- `CHECK` that the role is one of the three roles, and that managers and employees always belong to a department.
- `CHECK` that check-out is after check-in, that leave ends on or after it starts, and that a decided leave request records who decided it.
- Emails are stored lowercase and unique. Department names are unique ignoring case.
- A `schema_migrations` table (not shown) records which migration files have already run.
- Accounts are never physically deleted. "Deleting" a user sets `is_active` to false, so attendance, leave and audit history stay valid. The email of a deactivated account stays reserved.

"On leave" is **not stored**. Attendance lists build an `on_leave` row for each day of an approved leave request on which the person has no attendance record,
so attendance and leave can never contradict each other. The monthly report counts leave days with the same rule (`leaveDays`).


## 4. Deployment and CI/CD flow

`main` is protected and is the only deploy branch. Every change is made on a `feature/<name>` branch and merged through a pull request.

```mermaid
flowchart LR
    dev["Developer"] -->|"feature branch"| pr["Pull request"]
    dep["Dependabot"] -->|"weekly update PRs"| pr
    pr --> ci

    subgraph ci["CI workflow, jobs run in parallel"]
        direction TB
        j1["Lint and type-check"]
        j2["Tests and coverage<br/>(Postgres service container)"]
        j3["Gitleaks secret scan"]
        j4["npm audit"]
        j5["CodeQL"]
        j6["Docker build, smoke test<br/>and Trivy scan"]
    end

    ci -->|"all green and reviewed"| main["main (protected)"]
    main -->|"CI succeeds on main"| cd

    subgraph cd["CD workflow"]
        direction TB
        pub["publish job:<br/>build, Trivy scan, push to GHCR<br/>tags: commit SHA and latest"]
        dpl["deploy job:<br/>call the Render deploy hook<br/>with the SHA image"]
        hc["health check:<br/>GET /health with retries"]
        pub --> dpl --> hc
    end

    pub -.->|"image"| ghcr[("GitHub Container<br/>Registry")]
    dpl --> render["Render web service<br/>(runs the container)"]
    ghcr -.->|"pulled by"| render
    render --> pg[("PostgreSQL")]
```

| Stage | Trigger | Permissions and secrets |
|---|---|---|
| CI | every pull request and every push to `main` | `contents: read` only. Third-party actions pinned to full commit SHAs. No deploy secrets are available |
| CD `publish` | CI succeeded on a push to `main` of this repository | `packages: write` (only this job), uses the built-in `GITHUB_TOKEN` |
| CD `deploy` | after `publish` | `contents: read`, the secret `RENDER_DEPLOY_HOOK_URL` and the variable `API_BASE_URL` |

Runtime configuration (`DATABASE_URL`, `JWT_SECRET`, `CORS_ORIGIN`, and so on) is set as environment variables on the Render service.
It is never in the image or in the repository. Database migrations are run with `node dist/db/migrate.js`, which is included in the image.

## 5. Trust boundaries

A trust boundary is a line where data or control moves between parts of the system that trust each other differently.
Everything that crosses a boundary is checked on the receiving side.

```mermaid
flowchart LR
    subgraph internet["Untrusted: the internet"]
        browser["Browser or any HTTP client"]
    end
    subgraph feh["Frontend host"]
        fe["Next.js client<br/>holds no secrets"]
    end
    subgraph apih["API container"]
        api["Express API"]
    end
    subgraph datah["Private data zone"]
        pg[("PostgreSQL")]
    end
    subgraph gh["GitHub"]
        repo["Repository, Actions, GHCR"]
    end
    dev["Developer"]

    browser -->|"1"| fe
    browser -->|"2"| api
    api -->|"3"| pg
    dev -->|"4"| repo
    repo -->|"5"| api
```

| # | Boundary | What crosses it | Controls |
|---|---|---|---|
| 1 | Browser to frontend | Static pages and scripts | The frontend contains no secrets and no business rules. The token is an httpOnly cookie that its scripts cannot read |
| 2 | Browser to API | **All untrusted input**: bodies, query strings, params, cookies | HTTPS, CORS allowlist, general rate limit, `originCheck`, helmet headers, 10 kb body limit, login and account-change rate limits, Zod validation on every body, query and param, `authenticate`, role checks, then ownership and department checks |
| 3 | API to database | SQL and data | Parameterised queries only (values are never put into SQL text), database constraints, generic error messages, no stack traces to clients. In production the API should use the database's internal (private) URL |
| 4 | Developer to repository | Code | Protected `main`, pull requests, Gitleaks scan of the full history, CodeQL, dependency audit, Dependabot |
| 5 | Repository to running API | The container image and the deploy trigger | Image built from the tested commit, Trivy scan before push, `packages: write` only in the publish job, deploy hook stored as a GitHub secret, image deployed by commit SHA, post-deploy health check |

Where the secrets live:

| Secret | Lives in | Never in |
|---|---|---|
| `JWT_SECRET`, `DATABASE_URL` | Environment variables of the running service | The repository, the image, logs |
| `RENDER_DEPLOY_HOOK_URL` | GitHub Actions secret | The repository, workflow output |
| `GITHUB_TOKEN` | Created by GitHub for each run, short-lived | Stored anywhere |
| Demo user password | Local `.env` (`SEED_PASSWORD`), blocked in production | The repository |

For what each pipeline stage does and does not protect against, see [`SECURITY.md`](SECURITY.md). For why the system is built this way, see [`DECISIONS.md`](DECISIONS.md).
