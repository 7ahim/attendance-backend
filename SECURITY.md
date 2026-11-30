# Security

This document explains how the project is protected, what each stage of the pipeline is there to catch. 


## 1. What is being protected

| Asset | Why it matters |
|---|---|
| Employee data (names, emails, working hours, leave reasons) | Personal data. Seeing it, or changing it, without permission is a privacy and trust problem |
| Login credentials and the login cookie | Whoever holds a valid cookie acts as that user |
| `JWT_SECRET`, `DATABASE_URL`, the Render deploy hook | Whoever holds these controls logins, data or deployments |
| The build and deploy pipeline | Whoever controls it controls what runs in production |

Who the controls are designed against:

- an anonymous person on the internet, guessing passwords or sending malformed input
- a logged-in employee or manager trying to reach data they should not see (the most common serious web flaw)
- a website that tricks a logged-in user's browser into sending a request (CSRF)
- a vulnerable or malicious dependency, base image or GitHub Action
- a secret committed to the repository by mistake

## 2. What each pipeline stage protects against

All CI jobs run on every pull request and on every push to `main`. They only protect the project if the checks are marked **required** in the branch protection settings for `main`.

| Stage | Protects against | How it is configured | What it does **not** catch |
|---|---|---|---|
| Protected `main` and pull requests | Unchecked or broken code reaching production, rewriting history | Pull request required, status checks required, force-push blocked (repository settings, set up by hand) | Nothing enforces review on a one-person repository. The status checks are the real gate |
| Lint and type-check | Type errors, unused code and some bug classes before they run | ESLint, `tsc --noEmit` in strict mode | Logic errors, wrong permission rules |
| Tests with coverage | Regressions in security behaviour: role checks, department scoping, generic login errors, rate limit, origin check, CSV escaping, duplicate check-ins | Jest and Supertest against a real PostgreSQL service container | Cases nobody thought of. Coverage is reported but **no minimum is enforced**, and high coverage does not prove correctness |
| Gitleaks | Secrets (API keys, tokens, private keys) committed to the repository, including in older commits | Scans the full git history (`fetch-depth: 0`) | Secrets that do not match a known pattern, or that were pasted somewhere else (issues, chat). A secret that already leaked still has to be rotated: deleting the commit is not enough |
| `npm audit` (high and above) | Dependencies with a known serious vulnerability | Reads `package-lock.json`. Does not run `npm ci`, so no package code is executed | Moderate and low advisories, brand-new vulnerabilities not yet published, malicious packages that have no advisory |
| CodeQL | Code-level flaws in our TypeScript, such as injection and unsafe data handling | `javascript-typescript`, default query set | Wrong business rules (for example a permission check that is simply too generous), configuration mistakes, anything outside the JavaScript code |
| Docker build, non-root check and smoke test | An image that does not build, runs as root, or does not start and answer `/health` | The job runs `id -u` in the image and fails if it is `0`, then starts the container with only environment variables and polls `/health` | Runtime hardening that is set by the host (read-only file system, dropped capabilities) |
| Trivy image scan | Known **fixable** HIGH or CRITICAL vulnerabilities in the operating-system packages and libraries inside the final image | Severity HIGH and CRITICAL, `ignore-unfixed: true`, `os` and `library` | Vulnerabilities with no fix yet, misconfiguration, and zero-day issues. It caught a real finding: a package bundled with npm in the base image, which is why npm is removed from the runtime image |
| Dependabot | Dependencies, the base image, the Compose image and Action pins falling behind | Weekly pull requests for npm, Docker, Docker Compose and GitHub Actions | Updates still need a person to review and merge them, and there is a delay between an advisory and an update |
| Pinned actions and minimal permissions | A moved tag or compromised action running new code, and a job having more access than it needs | Full commit SHAs, `contents: read` by default, wider only per job, `persist-credentials: false` | A malicious commit that was pinned on purpose, and a compromised GitHub account |
| CD workflow | Deploying code that did not pass CI, a rebuilt image that is vulnerable, a deploy with too many rights | Starts only after CI succeeds on a push to `main` of this repository. The image is scanned before it is pushed. `packages: write` exists only in the `publish` job. The deploy uses the commit SHA tag. A health check runs after deploy | An automatic rollback, image signing, build provenance (see section 4) |

## 3. Controls inside the application

| Threat | Control | Where |
|---|---|---|
| Reading or changing someone else's data (broken access control) | Authenticate, then check the role, then limit data to the caller's own record or department. Scope comes from the database, never from client input | `src/middleware/auth.ts`, `src/middleware/rbac.ts`, every route file |
| SQL injection | Parameterised queries only. Filters are built with numbered placeholders, and values are never written into the SQL text | `src/utils/sqlFilter.ts`, all routes |
| Bad or hostile input | Zod validation on every body, query and parameter, with unknown fields rejected. Dates must be real dates, ids must be UUIDs, page size is capped, bodies are limited to 10 kb | `src/utils/validation.ts`, route files, `src/app.ts` |
| Guessing passwords | bcrypt (cost 12), failed-login rate limit (10 per 15 minutes per IP), password length capped at 72 characters (admin-created accounts need at least 8) | `src/utils/password.ts`, `src/middleware/rateLimit.ts` |
| Finding out which emails exist | The same `401` message for unknown email, wrong password and inactive account, plus a dummy password comparison so the timing matches | `src/routes/auth.routes.ts`, `src/utils/password.ts` |
| Stolen or forged tokens | httpOnly cookie, HS256 only (blocks `alg: none`), expiry, secret of at least 32 characters, and the user is reloaded from the database on every request | `src/utils/token.ts`, `src/config/cookie.ts` |
| Cross-site request forgery | `SameSite` cookie plus a refusal of state-changing requests whose `Origin` is not on the allowlist | `src/middleware/originCheck.ts` |
| Floods and scripted abuse | A general limit of 600 requests per 15 minutes per IP for everything except `/health`, and a tighter 60 per 15 minutes for creating and deleting accounts. Over the limit gives `429` | `src/middleware/rateLimit.ts`, `src/app.ts`, `src/routes/user.routes.ts` |
| Misuse of account management | Admin-only. Rate limited and audited. The password hash is never returned. An admin cannot delete themselves, a department's last manager cannot be deleted, and "deleting" only deactivates (history is kept, access ends on the next request) | `src/routes/user.routes.ts` |
| Cross-origin access | CORS allowlist from `CORS_ORIGIN`. A wildcard is not accepted, and each entry must be a bare origin | `src/config/env.ts`, `src/app.ts` |
| Browser-side attacks and information leaks | helmet security headers, `X-Powered-By` removed, `Cache-Control: no-store` on login responses | `src/app.ts`, `src/routes/auth.routes.ts` |
| Leaking internals | Unknown errors return a generic `500`. Stack traces are never sent and are not logged in production | `src/middleware/errorHandler.ts` |
| Secrets in code or logs | Secrets come only from environment variables, and `.env` is ignored by git. Configuration is validated at startup (it fails fast and prints names, never values). No code logs request bodies, passwords or tokens | `src/config/env.ts`, `.gitignore` |
| Spreadsheet formula injection in exports | CSV cells starting with `=`, `+`, `-`, `@`, tab or carriage return are prefixed with an apostrophe | `src/utils/csv.ts` |
| Untraceable changes | Leave decisions, department changes and account creation and deletion are written to the audit log in the same transaction as the change | `src/services/audit.ts` |
| Duplicate or inconsistent data | Database constraints: unique check-in per day, role and status checks, date order, required reviewer | `migrations/` |
| Running as root in the container | Multi-stage build, production dependencies only, `USER node`, no npm in the final image | `Dockerfile` |


## 4. If a secret leaks

| Secret | What to do |
|---|---|
| `JWT_SECRET` | Generate a new one (`openssl rand -hex 32`) and update it on Render. Every existing login stops working, which is the intended effect |
| `DATABASE_URL` or the database password | Rotate the database password in Render and update the variable |
| Render deploy hook | Use "Regenerate Hook" in Render and update the `RENDER_DEPLOY_HOOK_URL` secret in GitHub |
| Any other token or key in git history | Revoke it at the provider first. Rewriting git history does not make a leaked secret safe |

## 5. Reporting a vulnerability

Please do not open a public issue for a security problem. Contact the maintainer directly: `fahimabdulfattah@gmail.com`