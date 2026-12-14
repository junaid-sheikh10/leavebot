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
