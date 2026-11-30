# Architecture Decision Records

Each record explains one decision: what the situation was (**Context**), what was chosen (**Decision**),
what else was considered (**Alternatives**) and what follows from the choice, good and bad (**Consequences**).
All decisions are **Accepted**. If one changes later, add a new record instead of rewriting the old one.

| # | Decision |
|---|---|
| [ADR-001](#adr-001-office-attendance-instead-of-student-attendance) | Office attendance instead of student attendance |
| [ADR-002](#adr-002-postgresql-with-plain-sql-instead-of-a-nosql-database-or-an-orm) | PostgreSQL with plain SQL, not NoSQL or an ORM |
| [ADR-003](#adr-003-two-separate-repositories) | Two separate repositories |
| [ADR-004](#adr-004-nextjs-used-as-a-client-only-frontend) | Next.js used as a client-only frontend |
| [ADR-005](#adr-005-a-unique-constraint-prevents-duplicate-check-ins) | A unique constraint prevents duplicate check-ins |
| [ADR-006](#adr-006-department-scoping-is-enforced-on-the-server) | Department scoping is enforced on the server |
| [ADR-007](#adr-007-gitleaks-codeql-npm-audit-and-trivy-as-security-gates) | Gitleaks, CodeQL, npm audit and Trivy as security gates |
| [ADR-008](#adr-008-ghcr-and-render-for-delivery) | GHCR and Render for delivery |
| [ADR-009](#adr-009-a-lightweight-feature-branch-and-pull-request-workflow) | A lightweight feature-branch and pull request workflow |
| [ADR-010](#adr-010-leave-is-approved-by-one-level-up) | Leave is approved by one level up (additional record) |

---

## ADR-001: Office attendance instead of student attendance

<!-- Replace the reasons below with your own if they differ. You must be able to defend this in the review. -->

**Context.** The project needs a realistic domain with several roles, data that must be restricted by role, and rules that depend on time.
Two natural options were an office attendance system and a student attendance system.

**Decision.** Build an office attendance system with the roles admin, manager and employee.

**Alternatives.**
- *Student attendance* (teacher, student, class). It has the same shape, but its rules are per lesson period rather than per shift, and it stores personal data about children, which raises the privacy stakes for a demo project.

**Consequences.**
- Shift times, grace periods, late and early-leave detection, leave approval and monthly hours reports all map directly onto the features that exercise access control, auditing and reporting.
- The data is still personal (names, emails, working hours), so privacy and least-privilege access matter and are designed in.
- A student version would need different rules (periods instead of one daily check-in) but could reuse the same architecture.

## ADR-002: PostgreSQL with plain SQL instead of a NoSQL database or an ORM

**Context.** The data is relational and has strict integrity rules: one check-in per person per day, every record belongs to a user, leave has a fixed set of statuses.
Reports group data by month and department.

**Decision.** Use PostgreSQL through the `pg` driver, with hand-written, parameterised SQL and plain `.sql` migration files applied by a small runner. No ORM.

**Alternatives.**
- *MongoDB or another document store.* Flexible, but uniqueness across several fields, joins and multi-step changes (decision plus audit entry) are more work and easier to get wrong.
- *SQLite.* Very simple, but not a good fit for a hosted container that may run more than one instance.
- *An ORM (Prisma, TypeORM).* Less SQL to write, but it adds a layer, generated code and its own concepts that all have to be understood and explained.

**Consequences.**
- Rules live in the database (`UNIQUE`, `CHECK`, foreign keys), so they hold even if application code has a bug.
- SQL is visible and explainable line by line. The cost is that every query must be parameterised by hand and every row mapped to JSON by hand.
- Migrations only go forward. A mistake is fixed with a new numbered file, and an applied migration is never edited or deleted.
- CI and local tests need a real PostgreSQL (a service container in CI).
- The pool returns `DATE` columns as plain strings, so a date can never shift by a day because of the server's time zone.


## ADR-003: Two separate repositories

**Context.** The backend and the frontend are deployed and changed at different times, and the assignment is about a delivery pipeline.

**Decision.** `attendance-backend` (this repository) and `attendance-frontend` are separate repositories. They share nothing but the REST API.

**Alternatives.**
- *One monorepo.* Easy to change both sides at once and share types, but one pipeline then has to serve two different build and deploy processes.
- *A full-stack Next.js app.* One deployable, but the business rules and secrets would sit next to the user interface.

**Consequences.**
- Each repository has its own focused pipeline, dependencies and deploy.
- The API is the contract. A change to it must stay compatible with the deployed frontend.
- The two sides are on different origins, so the backend needs an explicit CORS allowlist, an origin check for state-changing requests, and `SameSite=None` cookies in production.
- Types are not shared, so request and response shapes are documented instead.

## ADR-004: Next.js used as a client-only frontend

<!-- The frontend repository is built after this one. This record is the rule it must follow. -->

**Context.** Next.js is the specified frontend framework. It can also run server code (route handlers, server actions, server components), which would create a second place where business rules, cookies and secrets live.

**Decision.** Use Next.js only for the user interface that runs in the browser. No Next.js API routes, no server actions and no server-side secrets. Every call goes straight to the backend REST API with `credentials: 'include'`. The browser learns who is logged in from `GET /auth/me`. 
It provides file-base system routing which allows us to save time in configuring the routes.

**Alternatives.**
- *A plain React single-page app.* Equally valid for this scope. Next.js was kept because it is the specified framework.

**Consequences.**
- There is exactly one place that decides who may do what: this API.
- The frontend holds no secrets, so it can be hosted as static files.
- There is no server-side rendering, which does not matter for a logged-in internal tool. Pages show a loading state while `/auth/me` answers.


## ADR-005: A unique constraint prevents duplicate check-ins

**Context.** A person can double-click, a request can be retried, or two requests can arrive at the same moment. A "look first, then insert" check has a gap between the look and the insert.

**Decision.** `UNIQUE (user_id, work_date)` on the `attendance` table. Check-in uses `INSERT ... ON CONFLICT DO NOTHING` and answers `409 Conflict` when no row was inserted. The date is the calendar date in the office time zone (`OFFICE_TIMEZONE`), calculated on the server.

**Alternatives.**
- *Check in the application, then insert.* Two parallel requests can both pass the check.
- *Row locking inside a transaction.* Works, but is heavier and harder to explain.
- *Disable the button in the frontend.* Helps users but is not a safeguard.

**Consequences.**
- The rule cannot be bypassed by a bug or a parallel request. A test fires five check-ins at once and exactly one succeeds.
- There is one record per person per day, so there is no lunch-break "out and in again". This is a deliberate simplification.
- A forgotten check-out leaves an open record. It counts as a day present but adds no hours.
- The time zone setting matters: a wrong `OFFICE_TIMEZONE` puts check-ins on the wrong day.

## ADR-006: Department scoping is enforced on the server

**Context.** A manager may only see and manage their own department. Broken access control, such as reading another person's data by changing an id, is the most common serious web application flaw. Hiding data in the user interface protects nothing.

**Decision.** Every endpoint authenticates, checks the role, and then limits the data to what that user may see. The limit comes from the logged-in user's database record, never from client input. The rules live in a few small functions in `src/middleware/rbac.ts` (`requireRole`, `canAccessDepartment`, `canAccessUser`, `canReviewLeave`). List queries for managers always include their department in the `WHERE` clause. Asking for another department returns `403`. Filtering a list by a user from another department returns an empty list, and reports return `403`.

**Alternatives.**
- *Scoping only in the frontend.* Not a security control.
- *PostgreSQL row-level security.* Very strong, but it needs per-request database settings and is harder to test and explain.
- *Scoping inside a query layer or ORM.* Centralised, but it needs the abstraction that ADR-002 avoided.

**Consequences.**
- The rules are small, readable and unit-tested, and each protected endpoint has tests for the blocked cases (employee, and manager from another department).
- The weakness is that every new endpoint must remember to apply them. Review and tests are what protect against a forgotten check. Row-level security would be a sensible extra layer later.
- Blocked requests get `403`, which tells the caller that something exists. Resource ids are random UUIDs, so this was accepted for clearer behaviour.

## ADR-007: Gitleaks, CodeQL, npm audit and Trivy as security gates

**Context.** Different problems hide in different places: leaked secrets in git history, flaws in our own code, known-vulnerable dependencies, and vulnerable packages inside the container image. No single tool covers all four.

**Decision.** Run all four on every pull request and push to `main`:
- **Gitleaks** scans the full git history for committed secrets.
- **CodeQL** analyses our TypeScript for code-level vulnerabilities.
- **`npm audit --audit-level=high`** checks the lockfile against known advisories (it does not run `npm ci`, so nothing from npm is executed).
- **Trivy** scans the final Docker image for operating-system and library vulnerabilities and fails on fixable HIGH or CRITICAL findings.

**Alternatives.**
- *Snyk or SonarCloud.* Powerful, but they need external accounts and tokens, and free tiers are limited.
- *Semgrep.* A good alternative to CodeQL. CodeQL is built into GitHub and needs no extra account.
- *TruffleHog* (secrets) or *Grype and Docker Scout* (images). Comparable to the chosen tools.

**Consequences.**
- All four are free and run inside GitHub, with no extra accounts.
- They have limits (see `docs/SECURITY.md`): `ignore-unfixed` hides vulnerabilities that have no fix yet, secret scanning is pattern-based, and CodeQL cannot find wrong business rules.
- They protect only if a failing check actually blocks the merge, so required status checks must be switched on for `main`.
- Trivy has already proved useful: it found a vulnerable package that ships inside the base image's bundled npm. The fix was to remove npm from the runtime image.
- `gitleaks-action` may need a licence if the repository moves into a GitHub organisation. Check its terms then.


## ADR-008: GHCR and Render for delivery

**Context.** The image needs a registry and a host that are simple, cheap and standard.

**Decision.** The CD workflow pushes the image to **GitHub Container Registry**, tagged with the commit SHA and `latest`, using the built-in `GITHUB_TOKEN`. **Render** runs it as a web service from an existing image. The `deploy` job calls Render's deploy hook with the SHA-tagged image and then checks `/health` with retries.

**Alternatives.**
- *Docker Hub.* Needs a separate account and long-lived credentials, and applies pull limits.
- *Letting Render build from Git.* Simpler, but the image that runs would not be the one that was scanned and tagged by the pipeline.
- *AWS (ECR with ECS), Fly.io or Railway.* All workable, with more setup or different cost.

**Consequences.**
- There is no long-lived registry password: the token is created per run and expires.
- Every deploy points at an immutable commit tag, so what runs in production can be traced to a commit.
- The deploy hook URL is a secret. If it leaks, regenerate it in Render.
- The package must be public, or Render needs a read-only credential for it.
- Render's free tier has limits: web services sleep when idle, and the free PostgreSQL database is deleted after 30 days.
- There is no automatic rollback. Redeploying an earlier SHA tag is manual.
- The image is built again in CD, so it is scanned again before it is pushed.

## ADR-009: A lightweight feature-branch and pull request workflow

**Context.** A small team (here, one person) needs a review gate and a safe deploy branch without heavy process.

**Decision.** `main` is protected and is the only deploy branch. All work happens on short-lived `feature/<name>` branches and reaches `main` through a pull request that must pass CI. Commits follow Conventional Commits. The only direct commit to `main` was the initial `.gitignore`.

**Alternatives.**
- *Committing straight to `main`.* Fastest, but nothing checks a change before it is live.
- *GitFlow (develop, release and hotfix branches).* Too much ceremony for a project this size.

**Consequences.**
- Every change passes the full pipeline before it can reach production.
- Conventional Commits give a readable history and make a changelog possible later.
- Branch protection is a repository setting that must be turned on manually. Without it the workflow is only a convention.
- On a one-person repository nobody else can approve a pull request, so the required approval count may be 0. The required status checks are what enforce the gate.

## ADR-010: Leave is approved by one level up

**Context.** Every leave request needs a clear reviewer. If anyone could approve anyone, people could approve their own requests or each other's, and an admin could override a manager without that manager knowing.

**Decision.** An employee's leave is decided by the manager of their department. A manager's leave is decided by an admin. Nobody decides their own request, and admins do not request leave at all. The lists are filtered the same way (a manager sees their department's employees' requests, an admin sees managers' requests), so each reviewer only sees what they can act on. The rule is one function, `canReviewLeave` in `src/middleware/rbac.ts`.

**Alternatives.**
- *Admins approve everything.* Simple, but it bypasses the department manager and gives one role too much routine power.
- *Managers approve anyone in their department, including other managers.* Peers could approve each other.
- *A separate HR role.* Cleaner in a real company, but it is a fourth role that the brief does not ask for.

**Consequences.**
- Every request has exactly one kind of reviewer, which is easy to explain and to test.
- An admin cannot decide an employee's request. If a department had no active manager, its requests would be stuck, which is why a department's last manager cannot be deleted (ADR-014).
- Reading is wider than deciding: `GET /leave/:id` still lets an admin read any request, and a manager read any request in their department.


## Smaller decisions

| Choice | Reason |
|---|---|
| bcrypt with cost 12 | Slow enough to make guessing expensive, fast enough for login |
| Passwords for admin-created accounts: 8 to 72 characters | A minimum length stops trivial passwords, and bcrypt ignores everything past 72 bytes |
| General rate limit of 600 requests per 15 minutes per IP, `/health` exempt | Stops floods and scripted abuse without getting in the way of normal use. Kept in memory, so it is per instance |
| Account creation and deletion limited to 60 per 15 minutes | Account changes are the most sensitive admin action |
| 10 kb JSON body limit | Nothing in this API needs larger bodies, and it limits abuse |
| Zod `.strict()` on bodies and queries | Unknown fields are rejected, so a client cannot sneak in `role` or `userId` |
| Generic login error and a dummy password check | Does not reveal which emails exist, by message or by timing |
| Login rate limit counts failures only | Slows guessing without locking out people who log in correctly |
| Audit entry saved in the same transaction as the change | The change and its record succeed or fail together |
| `"on_leave"` is derived, not stored | Attendance and leave can never disagree |
| CSV cells starting with `=`, `+`, `-` or `@` are prefixed with an apostrophe | Stops spreadsheet formula injection in exported reports |
| Migrations are never edited after they run | Environments that already applied them would otherwise drift apart |
