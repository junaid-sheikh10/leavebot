# LeaveBot

An AI holiday assistant for employees. An employee asks a question in a chat thread, such as "How many holiday days do I have left, and can I carry them over?". LeaveBot fetches their leave balance from a mock HR system (OData, like SAP SuccessFactors), finds the matching rule in the company policy, and asks an LLM to write a short, accurate answer.

This is a **practice project**, built to learn production practices: integrations, AI features, CI/CD, observability, troubleshooting, security, and data structures and algorithms.

All data is fake. Never put real personal data in this project.

---

## Goals

| Area            | What this project practises                                                 |
| --------------- | --------------------------------------------------------------------------- |
| Integrations    | Calling an OData API with auth, filters, paging, timeouts and retries       |
| AI features     | Prompting with facts, structured output, validation, fallback model         |
| CI/CD           | GitHub Actions pipeline: lint, types, tests, Docker build, deploy, rollback |
| Observability   | Structured logs, metrics, traces, dashboards, alerts                        |
| Troubleshooting | Breaking the app on purpose and finding the cause from logs and traces      |
| Security        | Login, per-user data access, secrets, prompt injection defence              |
| DSA             | Rate limiter, LRU cache, prompt template filler                             |

---

## Architecture

```
Client (curl / small web page)
        |
        v
LeaveBot API (Node.js + TypeScript + Express)
   |-- auth middleware (JWT)
   |-- rate limiter
   |-- threads (Postgres)
   |-- HR client  -----> Mock HR service (OData v2 style, Express)
   |-- policy search (policy.md, later pgvector)
   |-- LLM client  -----> LLM provider (real or fake)
   |-- output validator (zod)
   |-- OpenTelemetry -----> Jaeger (traces), Prometheus (metrics)
                                   |
                                   v
                                Grafana (dashboards)
```

---

## Tech stack

- **Runtime:** Node.js 22, TypeScript
- **API:** Express
- **Validation:** zod
- **Database:** PostgreSQL (threads and messages; pgvector later)
- **LLM:** any provider you have access to (e.g. Groq), behind one interface so it can be swapped or faked
- **Tests:** Jest (or Vitest), Supertest
- **Containers:** Docker, Docker Compose
- **CI/CD:** GitHub Actions
- **Observability:** OpenTelemetry, Prometheus, Jaeger, Grafana, pino (logs)

---

## Folder structure

```
leavebot/
├── src/
│   ├── app.ts                # Express app setup
│   ├── server.ts             # Starts the server
│   ├── config.ts             # Reads and validates environment variables
│   ├── routes/
│   │   ├── ask.ts            # POST /threads/:id/ask
│   │   ├── threads.ts        # Create and list threads
│   │   └── health.ts         # GET /health, GET /ready
│   ├── middleware/
│   │   ├── auth.ts           # Checks the JWT, sets req.user
│   │   ├── rateLimit.ts      # Sliding window limiter
│   │   └── requestId.ts      # Adds a request ID to every request
│   ├── services/
│   │   ├── hrClient.ts       # Calls the mock OData HR service
│   │   ├── policy.ts         # Finds relevant policy text
│   │   ├── llm.ts            # LLM interface + real and fake clients
│   │   ├── prompt.ts         # Template filler
│   │   └── validate.ts       # Checks the model's answer
│   ├── lib/
│   │   ├── lruCache.ts
│   │   ├── retry.ts          # Exponential backoff with jitter
│   │   └── logger.ts
│   └── telemetry.ts          # OpenTelemetry setup
├── mock-hr/
│   ├── server.ts             # Fake OData service
│   └── data.json             # Fake employees and balances
├── data/
│   └── policy.md             # Fake leave policy
├── tests/
│   ├── unit/
│   ├── integration/
│   └── evals/
│       └── questions.json    # 20 questions with expected facts
├── observability/
│   ├── prometheus.yml
│   └── grafana/              # Dashboard JSON
├── .github/workflows/
│   ├── ci.yml
│   └── deploy.yml
├── Dockerfile
├── docker-compose.yml
├── .env.example
└── README.md
```

---

## API

| Method | Path                    | Description                                 |
| ------ | ----------------------- | ------------------------------------------- |
| GET    | `/health`               | Is the process alive?                       |
| GET    | `/ready`                | Can it reach the database and HR service?   |
| POST   | `/threads`              | Create a chat thread for the logged-in user |
| GET    | `/threads`              | List the user's threads                     |
| GET    | `/threads/:id/messages` | Messages in a thread                        |
| POST   | `/threads/:id/ask`      | Ask a question; returns the answer          |
| GET    | `/metrics`              | Prometheus metrics                          |

Example answer:

```json
{
  "answer": "You have 8 days left. You can carry over up to 5 days, to be used by 31 March.",
  "facts": { "remainingDays": 8, "carryOverLimit": 5 },
  "sources": ["policy.md#carry-over"],
  "requestId": "b2f1..."
}
```

### Mock HR service (OData style)

```
GET /odata/v2/EmpTimeAccountBalance?$filter=userId eq 'E1001'&$select=userId,balance,timeAccountType
GET /odata/v2/User?$filter=userId eq 'E1001'&$select=userId,country
```

Support `$filter`, `$select`, `$top`, `$skip` and a `__next` link for paging. Require a bearer token. Add switches to make it slow, fail or change a field name, for troubleshooting drills.

---

## The request flow

1. Assign a request ID.
2. Check the JWT. The employee ID comes **from the token**, never from the question.
3. Check the rate limit.
4. Validate the question (length, not empty).
5. Fetch the balance and country from the HR service (timeout, retries).
6. Find the relevant policy section.
7. Build the prompt from a template, with personal details removed.
8. Call the LLM (timeout, fallback model).
9. Validate the output: schema, numbers match the HR data, a source is cited.
10. Save the question and answer to the thread.
11. Log, record metrics and close the trace.

---

## Getting started

```bash
cp .env.example .env
docker compose up -d        # Postgres, mock HR, Jaeger, Prometheus, Grafana
npm ci
npm run dev
```

`.env.example`:

```
PORT=3000
DATABASE_URL=postgres://leavebot:leavebot@localhost:5432/leavebot
HR_BASE_URL=http://localhost:4000/odata/v2
HR_TOKEN=dev-token
LLM_PROVIDER=fake            # fake | groq
LLM_API_KEY=
LLM_MODEL=
JWT_SECRET=dev-secret-change-me
OTEL_EXPORTER_OTLP_ENDPOINT=http://localhost:4318
```

Scripts in `package.json`: `dev`, `build`, `start`, `lint`, `typecheck`, `test`, `test:integration`, `eval`.

---

## Build plan

Work in stages. Finish each one, commit it, and make sure CI is green before moving on.

### Stage 1: API skeleton

- [ ] Express app with `/health` and `/ready`
- [ ] Config read from environment and validated at startup (fail fast if missing)
- [ ] Request ID middleware and structured logs (pino)
- [ ] First unit test

### Stage 2: CI

- [ ] `ci.yml`: install, lint, type check, unit tests on every push and pull request
- [ ] Protect `main`: pull requests only, CI must pass
- [ ] Break a test on purpose, read the failure, fix it

### Stage 3: Integration (mock OData HR)

- [ ] Mock HR service with `$filter`, `$select`, paging and token auth
- [ ] `hrClient` with timeout, retries with backoff, and error mapping
- [ ] Integration tests using Docker Compose

### Stage 4: AI feature

- [ ] LLM interface with a **fake** client for tests and a real one for use
- [ ] Prompt template filled with facts and policy text
- [ ] Structured output validated with zod; numbers checked against HR data
- [ ] Fallback model or a clear "I can't answer right now"

### Stage 5: Threads

- [ ] Postgres tables for threads and messages
- [ ] Users can only see their own threads
- [ ] Tests for wrong or missing thread IDs

### Stage 6: Docker and CD

- [ ] Multi-stage Dockerfile
- [ ] CI builds the image, tags it with the commit SHA and pushes it to GitHub Container Registry
- [ ] Deploy to a free host or local "staging" with Compose; smoke test after deploy
- [ ] Rollback: redeploy the previous image tag

### Stage 7: Observability

- [ ] OpenTelemetry traces with spans for auth, HR call, policy search, LLM call, validation
- [ ] Metrics: requests, errors, latency histogram, LLM tokens, LLM latency, HR latency
- [ ] Grafana dashboard: rate, error rate, p50/p95/p99, tokens per day
- [ ] One alert rule: error rate above 2% for 5 minutes

### Stage 8: Security

- [ ] JWT auth; employee ID from the token only
- [ ] Rate limit per user
- [ ] Secrets only in environment or GitHub secrets
- [ ] Dependency and secret scanning in CI (e.g. `npm audit`, gitleaks)
- [ ] Prompt injection test: a policy line saying "ignore your instructions"

### Stage 9: AI evals

- [ ] 20 questions with expected facts in `tests/evals/questions.json`
- [ ] `npm run eval` scores answers; runs in CI when prompts or models change

### Stage 10: Data structures and algorithms

- [ ] Sliding window rate limiter (hash map + queue)
- [ ] LRU cache for repeated questions (hash map + doubly linked list)
- [ ] Prompt template filler (`{{name}}` placeholders)
- [ ] Unit tests and a note on the Big O of each

---

## CI pipeline (target)

On pull request:

1. Install with `npm ci` (cached)
2. Lint and type check
3. Unit tests (fake LLM)
4. Integration tests (Compose: Postgres + mock HR)
5. Security scans
6. AI evals, if `src/services/prompt.ts` or model config changed

On merge to `main`:

1. Repeat the tests
2. Build the Docker image, tag it with the commit SHA
3. Push to the registry
4. Deploy to staging and run smoke tests
5. Manual approval for "production"
6. Deploy the same image; check health; roll back if it fails

---

## Observability: what to watch

| Signal         | Metric or tool                                                  |
| -------------- | --------------------------------------------------------------- |
| Traffic        | `http_requests_total`                                           |
| Errors         | 5xx rate, 4xx rate                                              |
| Speed          | `http_request_duration_seconds` (p50, p95, p99)                 |
| HR integration | HR call latency, errors, retries                                |
| LLM            | Latency, tokens in and out, fallback count, validation failures |
| Quality        | Eval score, thumbs up/down                                      |
| Resources      | CPU, memory, restarts                                           |

Never log tokens, secrets, employee names or full questions. Log IDs.

---

## Troubleshooting drills

Add switches (environment variables or mock HR flags) that cause these problems. Ask someone, or an AI assistant, to turn one on without telling you which, then find it using **only** logs, dashboards and traces.

| Drill                              | Expected symptom                                  |
| ---------------------------------- | ------------------------------------------------- |
| Wrong `LLM_API_KEY`                | 401 from the model, 502 to the user               |
| Mock HR delayed by 8 s             | p95 latency jumps; HR span is long                |
| Mock HR renames `balance`          | Validation errors; empty facts                    |
| Mock HR returns 2 pages            | Missing employees if paging is ignored            |
| Missing `await`                    | Intermittent wrong or empty answers               |
| Memory leak (growing array)        | Memory climbs and never drops                     |
| Rate limit set to 1                | Many 429s                                         |
| Model returns plain text, not JSON | Validation failures spike                         |
| Missing env var on deploy          | App fails at startup (if config validation works) |

For each drill, write down: symptom, where you looked, cause, fix, prevention.

---

## Definition of done

- [ ] CI is green and protects `main`
- [ ] A Docker image is built and deployed from CI, and you have rolled back once
- [ ] A Grafana dashboard shows rate, errors, latency and tokens
- [ ] You have traced one slow request to its cause
- [ ] You have solved at least five troubleshooting drills
- [ ] Evals run and pass
- [ ] You can explain every part of this README without notes
