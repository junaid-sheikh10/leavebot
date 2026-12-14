# Learning log

One entry per stage: what the aim was, what I built, what broke, what I learned.
For troubleshooting drills use: symptom / where I looked / cause / fix / prevention.

---

## Stage 1: API skeleton

**Aim:** a small service that starts safely, tells you whether it is healthy, and writes logs you can search.

**Built**

- `src/config.ts`: env vars validated with zod; the app exits at startup if one is wrong.
- `src/middleware/requestId.ts`: every request gets an ID, sent back in `x-request-id`.
- `src/lib/logger.ts` + pino-http: one JSON log line per request, with redaction.
- `src/routes/health.ts`: `/health` (liveness) and `/ready` (readiness, with pluggable checks).
- `src/app.ts` vs `src/server.ts`: building the app is separate from listening on a port, so tests need no port.
- Graceful shutdown on SIGTERM.
- 11 unit tests (Vitest + Supertest).

**What broke**

- TypeScript 6 rejected `moduleResolution: node10` as deprecated. Switched to `nodenext`.
- **Bug found by accident:** started a second server on port 3000 while `npm run dev` was
  already using it.
  - Symptom: it logged "server started", then exited silently. Requests were still answered,
    by the _other_ server.
  - Where I looked: the log had no request lines; `ss -ltnp | grep 3000` showed the dev server
    owned the port.
  - Cause: in Express 5, `app.listen`'s callback also runs on failure, with the error, and the
    code ignored it.
  - Fix: check `err` in the callback, log `fatal`, exit 1.
  - Prevention: never log success without checking for an error. A response proves only that
    _something_ answered, not that it was your process.

**Questions to answer without notes**

1. Why does `/health` not check the database, but `/ready` does?
2. What happens if `PORT=abc`, and why is that better than crashing later?
3. How would you find every log line for one failing request?
4. Why does `createApp` take the logger as a parameter?
5. What does a container host send before it kills the process, and what do we do with it?

**Changes to the README plan** (agreed before starting)

- Basic JWT auth moves before threads; Stage 8 hardens it.
- Rate limiter, LRU cache and template filler are built when first needed; Stage 10 becomes Big O notes.
- `/ready` gains a check per dependency as it arrives.
- Basic metrics early; traces and Grafana in Stage 7.
- Repo is public, so branch protection is free.

---

## Stage 2: CI

**Aim:** every change is checked by a fresh machine, and nothing reaches `main` without a pull
request and a green check.

**Built**

- `.github/workflows/ci.yml`: on every PR and every push to `main`, run `npm ci`, formatting,
  lint, type check, unit tests and build on a new Ubuntu machine.
- Branch protection on `main`: PR required, the "Lint, types, tests, build" check must pass,
  no bypass, even for admins.
- SSH key for pushing to GitHub (private key stays on the laptop, public key on GitHub).

**Drill: a deliberate bug in a PR**

- Symptom: the PR check went red; the Merge button was blocked.
- Where I looked: the PR's check → Details → the failed "Unit tests" step.
- Cause: `health.test.ts` expected `status: "ok"` but received `"healthy"`. The test file is
  where it failed, but the bug was in `src/routes/health.ts` (`healthRouter`).
- Fix: changed it back, ran `npm test` locally, committed, pushed; the check went green; merged.
- Prevention: run `npm test` before pushing; CI plus branch protection catches what I miss.

**Questions to answer without notes**

1. Why does CI use `npm ci` and not `npm install`?
2. Why can a test pass on my laptop but fail in CI?
3. What exactly stops me from pushing straight to `main`?
4. The failing test was in `tests/`, but the bug was in `src/`. How do you get from one to the other?
5. What is the difference between the SSH private key and public key, and which one is on GitHub?

---

## Stage 3: Integration with a mock HR service (in progress)

**Aim:** call another system safely. Other systems are slow, down, paginated, or change their
data without telling you. The client must survive all of that and fail clearly when it can't.

### 3a. Mock HR service (`mock-hr/`)

- OData v2 style: `$filter`, `$select`, `$top`, `$skip`, server paging with `__next`.
- Bearer token required (a static API key, identifying the _app_, not a person).
- Drill switches at runtime: `delayMs`, `failRate`, `renameBalanceTo`, `pageSize`.

### 3b. HR client (`src/services/hrClient.ts`, `src/lib/retry.ts`)

- **Timeout** per attempt (`HR_TIMEOUT_MS`), so a slow HR can't hang a request forever.
- **Retries with exponential backoff and jitter** (`HR_RETRIES`), only for errors that might
  go away: timeouts, connection failures, 5xx, 429. Never for a wrong token or a bad request.
- **One error class per kind of failure:** unavailable, auth, not found, bad request, contract.
- **Contract check with zod:** a renamed field fails loudly, naming the field, instead of
  silently producing an empty answer.
- **Paging:** follows `__next` until the end, with a page limit, and never to another server
  (it would receive our token).
- **OData injection:** user values are quoted with `''` escaping.
- **Request ID** sent to HR, so both services' logs share one ID.
- `/ready` now has an `hr` check (one quick call, no retries).

**Observed during testing**

- With HR delayed 3 s and a 2 s timeout, the call failed after **6.3 s**, not 2 s:
  3 attempts × 2 s + backoff. Worst-case time = (retries + 1) × timeout + waits.
  Retrying a _slow_ service can make things worse. To revisit in Stage 4: an overall deadline.
- `getLeaveFacts` makes 2 calls in parallel, so with HR failing there were 4 retry log lines
  (2 per call), not 2.
- Mistake in my own test: stopping `npx tsx ...` left its child `node` process running, so the
  "stopped" HR kept answering. Check the port (`ss -ltnp | grep 4100`), not your assumptions.

**Questions to answer without notes**

1. Why retry a 503 but not a 401?
2. What is jitter for? What happens without it when HR comes back after an outage?
3. HR renames `balance`. What does the user see, and what do the logs say?
4. Why must the client refuse a `__next` link to another server?
5. With `HR_TIMEOUT_MS=2000` and `HR_RETRIES=2`, what is the longest a user can wait?
