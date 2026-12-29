# University Assessment Platform

A tamper-resistant, high-concurrency university examination platform combining a **Tauri v2 (Rust) + React/Monaco** student desktop client, a standalone **React/Vite** faculty web console, a **Go** backend backed by **PostgreSQL** and **Redis**, sandboxed **Judge0 CE** code execution, and a rate-limited, audited **AI Exam Assistant** (`OpenRouter` or local `Ollama`).

> **Documentation Audience:** New contributors and developers setting up or extending the platform.
> - Formal Technical Project Report → [docs/TECHNICAL_REPORT.md](docs/TECHNICAL_REPORT.md)
> - Architecture & Diagrams → [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)
> - Architecture Decision Records → [docs/ADRs.md](docs/ADRs.md)
> - REST API, Error Codes & Outbox Events → [docs/API_REFERENCE.md](docs/API_REFERENCE.md)
> - Operations, Runbooks & Threat Model → [docs/RUNBOOKS.md](docs/RUNBOOKS.md)
> - Lab Deployment Guide → [infra/LAB_DEPLOYMENT.md](infra/LAB_DEPLOYMENT.md)
> - Release Notes → [CHANGELOG.md](CHANGELOG.md)

---

## Project Map & Architectural Boundaries

```text
university-exam-platform/
├── client-desktop/          # Student-only Tauri v2 desktop app (locks OS account, blocks copy/inspect)
│   ├── src/                 # React UI, Monaco Editor, offline draft queue, A11yMenu
│   └── src-tauri/           # Rust shell: OS username lookup, single-instance lock, window state, CSP
├── faculty-web/             # Standalone Faculty Web Console (no desktop install required)
│   └── src/                 # Dashboard, Markdown Question Studio, live polling, Undo toasts, Ctrl+K palette
├── server-api/              # Go HTTP API (business logic, auth, sandboxing proxy, AI mentor, grading)
│   ├── cmd/api/
│   │   ├── main.go          # Bootstrapping, env loader, bounded pools, router, graceful shutdown
│   │   ├── db.go            # Idempotent additive schema migrations & sample seeding
│   │   ├── security.go      # Cookie helpers, opaque tokens, request IDs, rate limiters, security headers
│   │   ├── resilience.go    # RFC 9457 Problem Details, URL allowlist, circuit breaker, bulkhead, jitter
│   │   ├── audit_outbox.go  # Immutable faculty audit log writer + transactional outbox/cleanup worker
│   │   ├── ai.go            # OpenRouter/Ollama hint mentor + duplicate-aware AI question generator
│   │   ├── handlers_student.go  # Preview, login, deterministic shuffle, save, submit, Judge0, AI hints
│   │   ├── handlers_faculty.go  # Rotating cookie auth, exam/question CRUD, live lists, grading, audit
│   │   └── main_test.go     # Unit tests (14 tests)
│   └── .env.production.example  # Production configuration template (never commit .env)
├── infra/                   # Docker Compose, Judge0 config, lab kiosk scripts, proxy configs, load test
│   ├── docker-compose.yml   # Postgres 17, Redis 7, Judge0 CE 1.13.1 (all bound to 127.0.0.1)
│   ├── init.sql             # Normalized schema with constraints and indexes
│   ├── judge0.conf          # cgroup v2 sandbox settings + tightened lab resource limits
│   ├── judge0-java-fix.sql  # OpenJDK 13 memory flags required under RLIMIT_AS
│   ├── lab-provision-kiosk.ps1 / lab-rollback-kiosk.ps1
│   ├── Caddyfile.example / nginx.conf.example / exam-api.service.example
│   └── load_test.py         # Zero-dependency concurrency benchmark
└── docs/                    # Live architecture, ADRs, API contracts, and operational runbooks
```

---

## Zero-to-Running Quickstart (< 5 minutes)

**Prerequisites:** Docker Desktop (or Linux Docker Engine), Go `1.23+`, Node.js `20+`, Rust + Tauri prerequisites (only needed for `client-desktop`).

### 1. Start Database, Redis, and Judge0 Sandbox
```bash
cd infra
docker compose up -d
# Wait ~15s on first boot, then apply OpenJDK 13 memory flags once:
docker exec -i infra-judge0-db-1 psql -U judge0 -d judge0 < judge0-java-fix.sql
docker compose restart judge0-server judge0-workers
```

Verify Judge0:
```bash
curl -s -X POST "http://127.0.0.1:2358/submissions?base64_encoded=false&wait=true" \
  -H "Content-Type: application/json" \
  -d '{"source_code":"print(\"hello\")","language_id":71}'
```

### 2. Configure & Run `server-api`
```bash
cp server-api/.env.production.example server-api/.env
# Edit server-api/.env (for local dev, use local postgres/redis passwords and your OpenRouter key or AI_PROVIDER=ollama)
cd server-api
go run ./cmd/api
```
Schema migrations run automatically on startup. Check readiness:
```bash
curl http://127.0.0.1:8080/health/ready
# {"breakers":{"ai":"closed","judge0":"closed"},"db":"ok","redis":"ok","status":"ready"}
```

### 3. Run Faculty Web Console (`http://localhost:5173`)
```bash
cd faculty-web
npm install
npm run dev
```
*(Windows PowerShell: use `npm.cmd` if script execution policy blocks `npm.ps1`.)*

### 4. Run Student Desktop Client (`http://localhost:1420` + native window)
```bash
cd client-desktop
npm install
npm run tauri dev
```

### 5. Run Verification Suites
```bash
# Backend
cd server-api && go vet ./... && go test -v ./...

# Rust shell
cd client-desktop/src-tauri && cargo check --quiet

# Frontend production builds
cd faculty-web && npm run build
cd client-desktop && npm run build

# Concurrency benchmark (against a Practice exam)
python3 infra/load_test.py --base-url http://127.0.0.1:8080 --exam-code DEMO --users 10 --ramp-seconds 30
```

---

## Environment & Configuration Matrix

### `server-api/.env` (auto-loaded from `.env` or `server-api/.env` without overwriting real env vars)

| Name | Required | Default | Example | Impact |
| :--- | :--- | :--- | :--- | :--- |
| `PORT` | Optional | `8080` | `8080` | TCP port the Go API listens on. |
| `DATABASE_URL` | Required (prod) | `postgres://exam_admin:exam_admin@localhost:5432/exam_platform` | `postgres://exam_admin:pw@127.0.0.1:5432/exam_platform` | PostgreSQL DSN (bounded pool: 2–25 conns). |
| `REDIS_ADDR` | Optional | `localhost:6379` | `127.0.0.1:6379` | Redis address for AI counter mirroring; API degrades to Postgres if unreachable. |
| `REDIS_PASSWORD` | Required (prod) | `StrongRedisPass2026` (if unset) | `<random-secret>` | Must match `EXAM_REDIS_PASSWORD` in `infra/docker-compose.yml`. |
| `JUDGE0_URL` | Required (prod) | `http://localhost:2358` | `http://127.0.0.1:2358` | Upstream sandbox URL; validated (`http`/`https`, no embedded creds). |
| `AI_PROVIDER` | Optional | `openrouter` if key set, else `ollama` | `ollama` | Selects hint/question-gen backend (`openrouter` or `ollama`). |
| `OPENROUTER_URL` | Optional | `https://openrouter.ai/api/v1/chat/completions` | `https://openrouter.ai/api/v1/chat/completions` | OpenRouter chat completions endpoint. |
| `OPENROUTER_API_KEY` | Conditional | `""` | `sk-or-v1-...` | Required when `AI_PROVIDER=openrouter`. Use a spend-capped key in production. |
| `OPENROUTER_MODEL` | Optional | `openrouter/auto` | `openai/gpt-4o-mini` | Pin a fast paid model for graded exams to avoid latency/quota spikes. |
| `OLLAMA_URL` | Optional | `http://localhost:11434/api/chat` | `http://127.0.0.1:11434/api/chat` | Local Ollama chat endpoint (for air-gapped labs). |
| `OLLAMA_MODEL` | Optional | `qwen2.5-coder:7b` | `qwen2.5-coder:7b` | Model name pulled into Ollama. |
| `KIOSK_USER` | Optional | `Exam_Kiosk` | `Exam_Kiosk` | Required Windows OS username for `is_graded=true` assessments. |
| `FACULTY_API_KEY` | Required (prod) | `faculty-dev-key` (warns!) | `<64-hex-random>` | Master instructor login secret compared in constant time. |
| `CORS_ALLOWED_ORIGINS` | Required (prod) | localhost + Tauri origins | `https://exams.lab.local,http://tauri.localhost` | Comma-separated exact origin allowlist for credentialed CORS. |
| `COOKIE_SECURE` | Optional | `false` | `true` | Marks faculty `HttpOnly` auth cookies `Secure`. Set `true` behind HTTPS. |
| `TRUST_PROXY_HEADERS` | Optional | `false` | `true` | Enables `X-Real-IP`/`X-Forwarded-For` parsing ONLY behind a trusted reverse proxy. |

### Frontends (`faculty-web` & `client-desktop`)

| Name | Required | Default | Example | Impact |
| :--- | :--- | :--- | :--- | :--- |
| `VITE_API_BASE` | Optional | `http://localhost:8080/api/v1` | `https://exams.lab.local/api/v1` | Build-time API base URL embedded by Vite. Also update `connect-src` in `client-desktop/src-tauri/tauri.conf.json`. |

### `infra/.env` (used by `infra/docker-compose.yml`)

| Name | Default | Impact |
| :--- | :--- | :--- |
| `POSTGRES_USER` / `POSTGRES_PASSWORD` / `POSTGRES_DB` | `exam_admin` / `exam_admin` / `exam_platform` | Main application database credentials. |
| `EXAM_REDIS_PASSWORD` | `StrongRedisPass2026` | Password passed to `exam_redis --requirepass`. |
| `JUDGE0_DB_USER` / `JUDGE0_DB_PASSWORD` / `JUDGE0_DB_NAME` | `judge0` / `judge0_password` / `judge0` | Judge0 internal Postgres credentials (must match `infra/judge0.conf`). |
| `JUDGE0_REDIS_PASSWORD` | `StrongRedisPass2026` | Judge0 internal Redis password (must match `infra/judge0.conf`). |
