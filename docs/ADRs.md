# Architecture Decision Records (ADRs)

> **Documentation Audience:** Maintainers and future contributors evaluating why the system is built this way before refactoring.

## ADR-001: Separate Student Desktop Client from Faculty Web Console
- **Status:** Accepted
- **Context:** Students require OS-level lockdown (account verification, single-instance lock, copy/inspect restrictions, fullscreen/kiosk shell), while faculty need fast browser access from laptops/offices to author exams, monitor live submissions, and grade.
- **Decision:** Split into `client-desktop/` (Tauri v2 + Rust + React, student-only) and `faculty-web/` (standalone Vite React SPA).
- **Alternatives Considered:** Single Tauri app with role toggle (forces faculty to install binaries and complicates security surface); browser-only student app (vulnerable to tab switching, extensions, and screen capture).
- **Consequences:** Independent build/release cycles and smaller student attack surface. Minor type duplication (`types.ts`/`api.ts`) between frontends is accepted to avoid a monorepo build step.

## ADR-002: Go API + PostgreSQL + Redis + Self-Hosted Judge0 CE (cgroup v2)
- **Status:** Accepted
- **Context:** High-concurrency exam bursts require predictable memory, fast JSON serialization, strong ACID guarantees for submissions/quotas, and isolated multi-language code execution inside lab LANs (often air-gapped).
- **Decision:** Single Go (`chi` + `pgxpool` + `go-redis`) binary serving PostgreSQL 17, Redis 7, and Judge0 CE 1.13.1. Because modern Docker Desktop / WSL2 kernels run **cgroup v2** while Judge0 1.13.1 ships `isolate 1.8.1` (cgroup v1 only), `infra/judge0.conf` enables `ENABLE_PER_PROCESS_AND_THREAD_*_LIMIT=true`, keeps `ALLOW_ENABLE_*` blank, raises `MEMORY_LIMIT=1024000` for `RLIMIT_AS`, and applies OpenJDK 13 memory flags via `infra/judge0-java-fix.sql`.
- **Alternatives Considered:** Node/Python backend (higher memory/GIL overhead under bursts); cloud execution APIs (break air-gapped lab requirements and introduce per-submission cost).
- **Consequences:** Very low API footprint and full offline capability. Requires maintaining `judge0-java-fix.sql` when upgrading Judge0 until upgrading to a cgroup v2-native Judge0 release.

## ADR-003: Dual-Provider AI Mentor (`OpenRouter` / `Ollama`) with Question-Scoped Audit Logs
- **Status:** Accepted
- **Context:** Some labs require strict on-premise air-gapping (`Ollama`), while others lack dedicated GPUs and prefer server-proxied cloud models (`OpenRouter`). Early testing revealed cross-question context leakage when history was fetched by `session_id` alone.
- **Decision:** Support both providers behind `AI_PROVIDER` (`openrouter` default when key present, else `ollama`) with zero external SDK dependencies. Scope both server LLM history (`ai_audit_logs`) and client chat UI strictly by `(session_id, question_id)`. Authoritative question text is fetched from Postgres rather than trusting client-supplied prompts.
- **Alternatives Considered:** Direct client-to-LLM calls (exposes API keys and requires student internet access — rejected).
- **Consequences:** Students stay completely offline regardless of provider. For real graded exams with OpenRouter, operators must pin a paid model with a spend-capped key; free-tier models risk `429` throttling.

## ADR-004: Rotating `HttpOnly` Cookies (Faculty) & Opaque Bearer Tokens + IP Lock (Students)
- **Status:** Accepted
- **Context:** Storing bearer secrets in `localStorage` exposes faculty tokens to XSS; trusting `session_id` alone allows IDOR across students.
- **Decision:** Faculty authenticate with rotating `HttpOnly` + `SameSite=Lax` (and `Secure` when `COOKIE_SECURE=true`) cookies stored as SHA-256 hashes in `faculty_sessions` (`X-Faculty-Key` header remains as a CLI/test fallback). Students receive a 256-bit opaque `session_token` stored only as a SHA-256 hash in `exam_sessions` and verified via `subtle.ConstantTimeCompare` alongside `client_ip` matching.
- **Alternatives Considered:** Stateless JWTs (cannot immediately revoke on logout or reset without a denylist).
- **Consequences:** Instant server-side revocation and IDOR prevention. Mid-session cookie expiry triggers an inline re-auth modal in `faculty-web` instead of dropping unsaved work.

## ADR-005: Deterministic Per-Student Shuffling & Client-Side Draft Recovery
- **Status:** Accepted
- **Context:** Identical question/option orders invite shoulder-surfing. Simultaneously, client crashes or brief Wi-Fi drops must never wipe in-progress code or MCQ choices.
- **Decision:** Shuffle questions and MCQ options using Fisher–Yates seeded by `SHA-256(session_id + scope + entity_id)` (enabled by default via `shuffle_questions` / `shuffle_options`), re-labeling options `A–H` while preserving real database UUIDs for grading. Persist unsynced student drafts in `localStorage` per `session_id` (cleared on submit) and faculty drafts per `(exam_id, question_id)` (cleared on save).
- **Alternatives Considered:** Pure random shuffle on every load (breaks candidate orientation on reconnect); persisting shuffle order in a separate join table (unnecessary schema churn).
- **Consequences:** Zero extra DB tables, stable order across reconnects, and resilient crash recovery.
