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

## Stage 3: Integration with a mock HR service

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

### 3c. Docker Compose and integration tests

- `mock-hr/Dockerfile`: **multi-stage** image. The build stage compiles TypeScript; the runtime
  stage has only Node, production packages and the `.js` files, and runs as user `node`.
- `docker-compose.yml`: `docker compose up -d --build --wait` starts the mock HR container with a
  **healthcheck**; `--wait` returns only when it is healthy.
- `tests/integration/`: the real HR client against the real container over HTTP, flipping its
  drill switches through the admin API. `npm test` = unit only; `npm run test:integration`.
- CI has a second job, **Integration tests**, which starts Compose on GitHub's machine, runs the
  tests, prints container logs on failure, and always cleans up.

**Unit vs integration tests**

|              | Unit                | Integration                                            |
| ------------ | ------------------- | ------------------------------------------------------ |
| Dependencies | Faked or in-process | Real services (containers), real network               |
| Speed        | Milliseconds        | Seconds (plus image build)                             |
| Catches      | Logic bugs          | Wiring: images, config, ports, network, real protocols |
| Runs         | Anywhere, no setup  | Needs Docker and services started                      |

**Observed**

- First image build took about 80 s; rebuilds are fast because Docker caches each step
  (that's why `package.json` is copied before the code).
- Mistake in my own CI simulation: copying uncommitted changes into a clone dropped files, so the
  clone lacked the new script. Fix: commit, then clone the exact commit. Test what you ship.

**Questions to answer without notes (3c)**

1. Image vs container: what's the difference?
2. Why two stages in the Dockerfile?
3. What does `'4000:4000'` mean in `docker-compose.yml`?
4. Why does CI wait for "healthy" instead of just "started"?
5. Why reset the fault switches after every integration test?

---

## Interview notes

### Continuous integration, delivery and deployment

- **Continuous integration (CI):** everyone merges small changes into `main` often; each one
  is built and tested automatically. (Stage 2.)
- **Continuous delivery:** every change that passes the pipeline is _ready_ for production.
  **A human decides when** to deploy (one click / approval).
- **Continuous deployment:** every change that passes the pipeline **goes to production
  automatically**. No human step.
- LeaveBot uses **continuous delivery**: staging deploys automatically, production needs an
  approval (Stage 6).

**What the interviewer really wants:** what must be true before you can remove the human.

1. **Trust in automation:** good tests (unit, integration, smoke), monitoring and alerts,
   fast automatic rollback, small frequent changes.
2. **Deploy ≠ release:** feature flags let code deploy while the feature stays switched off.
3. **Safe rollouts:** blue-green (switch traffic, switch back), canary (5% first, watch
   errors), rolling (a few instances at a time).
4. **Context decides:** regulated industries and business-timed releases keep a manual gate;
   web products with strong tests and monitoring can deploy continuously.
5. **DORA metrics:** deployment frequency, lead time for changes, change failure rate,
   time to restore service. Good teams improve speed _and_ stability together.

**60-second answer:**

> Both automate the path from commit to a production-ready build. In continuous delivery,
> every green change _can_ be released, but a person approves the production deploy. In
> continuous deployment, that approval is removed. The real difference is what you need to
> remove the human: reliable automated tests, monitoring that catches problems quickly, and
> fast rollback, usually with feature flags and canary or blue-green rollouts. In my LeaveBot
> project, merges to `main` build a Docker image tagged with the commit SHA and deploy it to
> staging with smoke tests; production needs an approval and redeploys the _same_ image.
> Rollback means redeploying the previous tag.

**Likely follow-ups**

- _Delivery → deployment, what changes?_ Confidence in tests, monitoring, automatic rollback,
  feature flags.
- _Why deploy the same image instead of rebuilding?_ Production runs exactly what was tested.
- _What is a smoke test?_ A few quick checks right after a deploy (`/health`, `/ready`, one real
  request) to catch an obviously broken release.
- _How do you roll back a database change?_ Use backward-compatible migrations ("expand,
  then contract") so the previous version still works with the new schema.
