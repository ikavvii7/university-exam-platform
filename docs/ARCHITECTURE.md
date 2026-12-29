# Architecture & System Design

> **Documentation Audience:** Systems architects, maintainers, and backend engineers evolving schemas, concurrency logic, or deployment topology.

## 1. System Topology

```mermaid
flowchart LR
  subgraph Lab["Student Lab VLAN (No Internet)"]
    S1["client-desktop (Tauri v2)\nExam_Kiosk Account"]
    S2["client-desktop (Tauri v2)\nExam_Kiosk Account"]
  end

  subgraph FacultyNet["Faculty VLAN / Browser"]
    FW["faculty-web (React/Vite SPA)\nHttpOnly Rotating Cookies"]
  end

  subgraph Server["Central Exam Server"]
    RP["Caddy / Nginx Reverse Proxy"]
    API["server-api (Go chi)\n:8080"]
    PG[("PostgreSQL 17\n127.0.0.1:5432")]
    RD[("Redis 7\n127.0.0.1:6379")]
    J0["Judge0 CE 1.13.1 + Workers\n127.0.0.1:2358 (privileged)"]
    OL["Ollama (optional air-gapped)\n127.0.0.1:11434"]
  end

  OR["OpenRouter HTTPS API\n(optional outbound only from server)"]

  S1 & S2 -- "LAN HTTP/HTTPS (:8080)\nBearer Token + IP Lock" --> API
  FW -- "HTTPS (:80/:443)" --> RP
  RP -- "127.0.0.1:8080" --> API
  API --> PG
  API --> RD
  API -- "Bulkhead + CB" --> J0
  API -- "Bulkhead + CB" --> OL
  API -. "Optional HTTPS" .-> OR
```

**Trust boundary invariant:** `postgres`, `redis`, `judge0-server`, and `ollama` bind exclusively to `127.0.0.1`. Student terminals cannot address sandboxes, databases, or external AI providers directly.

---

## 2. Authentication & Request Sequence

```mermaid
sequenceDiagram
  autonumber
  actor Student
  participant Client as client-desktop
  participant API as server-api
  participant DB as PostgreSQL

  Student->>Client: Enter Exam Code + Roll Number
  Client->>API: POST /api/v1/exam/preview
  API->>DB: Lookup exam by UUID or short code (case/hyphen-insensitive)
  API-->>Client: Metadata, schedule_state, kiosk_ok, server_now

  Note over Student,Client: Timer does NOT start until candidate clicks Begin
  Student->>Client: Accept rules & click Begin Assessment
  Client->>API: POST /api/v1/login (exam_id, roll_number, windows_user)
  API->>DB: Validate schedule + KIOSK_USER (if graded)<br/>UPSERT exam_sessions with IP lock & SHA-256 token hash
  API->>DB: Batch-load questions + deterministic Fisher-Yates shuffle
  API-->>Client: session_id, session_token (opaque), deadline_at, server_now, shuffled questions

  Client->>API: POST /api/v1/answers/save (Bearer token, optional If-Match)
  API->>DB: Constant-time hash check, IP match, version = version + 1
  API-->>Client: 200 OK + ETag: "<version>"
```

**Faculty Auth Sequence:** `POST /api/v1/faculty/auth/login` verifies `FACULTY_API_KEY` via `subtle.ConstantTimeCompare` and issues two `HttpOnly` cookies (`uep_faculty_access` scoped to `/api/v1/faculty`, 15 min TTL; `uep_faculty_refresh` scoped to `/api/v1/faculty/auth`, 24 h TTL). Both hashes are stored in `faculty_sessions`. On `401`, `faculty-web` silently rotates both tokens via `POST /api/v1/faculty/auth/refresh`; if rotation fails mid-task, `uep:auth-expired` triggers an **inline re-authentication modal** preserving unsaved edits.

---

## 3. Exam Session State Machine

```mermaid
stateDiagram-v2
  [*] --> PREVIEW : POST /exam/preview
  PREVIEW --> IN_PROGRESS : POST /login (schedule OPEN & kiosk_ok)
  IN_PROGRESS --> IN_PROGRESS : /answers/save, /code/run, /ai/hint
  IN_PROGRESS --> SUBMITTED : POST /exam/submit (SELECT FOR UPDATE + Outbox)
  IN_PROGRESS --> SUBMITTED : Auto-submit at server deadline (graded)
  SUBMITTED --> GRADED : Auto-grade MCQs + POST /faculty/sessions/:id/grade
  IN_PROGRESS --> [*] : DELETE /faculty/sessions/:id (Faculty Reset)
  SUBMITTED --> [*] : DELETE /faculty/sessions/:id (Faculty Reset)
```

---

## 4. Data Schema & Constraints (`infra/init.sql`)

| Table | Key Constraints & Indexes | Purpose |
| :--- | :--- | :--- |
| `exams` | `code UNIQUE` (plus upper partial index), `duration_minutes > 0`, `max_ai_prompts >= 0`, `CHECK (ends_at > starts_at)`, `shuffle_questions` & `shuffle_options` default `true` | Assessment definitions, windows, allowed Judge0 language IDs. |
| `questions` | `FK exam_id ON DELETE CASCADE`, `type IN ('CODING','MCQ')`, `points >= 0`, `idx_questions_exam_order` | Coding & MCQ problem statements (Markdown). |
| `mcq_options` | `FK question_id ON DELETE CASCADE`, `idx_mcq_options_question_order` | Choices; `is_correct` is **never** returned to student endpoints. |
| `test_cases` | `FK question_id ON DELETE CASCADE`, `points >= 0`, `idx_test_cases_question_order` | Public (`is_hidden=false`) and hidden grading test cases. |
| `exam_sessions` | `UNIQUE(exam_id, roll_number)`, `status IN ('IN_PROGRESS','SUBMITTED')`, `ai_prompts_used >= 0`, `version > 0`, `idx_exam_sessions_exam_updated` | Candidate session, IP lock, SHA-256 token hash, optimistic lock version. |
| `submission_results` | `UNIQUE(session_id, question_id)`, non-negative `CHECK` on counts & score | Per-question grading outcomes and detailed test case JSON. |
| `ai_audit_logs` | `FK session_id ON DELETE CASCADE`, `FK question_id ON DELETE SET NULL`, `idx_ai_audit_logs_session`, `idx_ai_audit_logs_question` | Question-scoped student AI conversation history & faculty audit trail. |
| `faculty_sessions` | Unique SHA-256 access/refresh token hashes, `idx_faculty_sessions_cleanup` | Rotating faculty cookie sessions. |
| `idempotency_keys` | `PK key`, `idx_idempotency_created` | Scoped replay cache (`exam_submit`, `faculty_create_exam`), purged > 24 h. |
| `faculty_audit_logs` | `idx_faculty_audit_target` | Immutable record of actor, action, target, before/after JSON, IP, `request_id`. |
| `outbox_events` | `status IN ('PENDING','DELIVERED','DEAD_LETTER')`, partial `idx_outbox_pending` | Transactional outbox drained every 3 s (`FOR UPDATE SKIP LOCKED`). |

---

## 5. Concurrency, Consistency & Failure Modes

- **N+1 elimination:** `loadQuestionsForStudent` and `loadQuestionsForFaculty` batch-fetch `mcq_options` and `test_cases` via `WHERE question_id = ANY($1::uuid[])` (3 queries total regardless of question count). `handleFacultyListExams` uses grouped CTEs with a hard `LIMIT 200`.
- **Race prevention:** `handleSubmitExam` acquires a pessimistic row lock (`SELECT ... FOR UPDATE`) before transitioning `IN_PROGRESS → SUBMITTED` and writing the `exam.submitted` outbox event atomically. `handleSaveAnswers` increments `version` and honors optional `If-Match` (`412 Precondition Failed`).
- **Quota atomicity:** `handleAIHint` executes a conditional SQL `UPDATE ... WHERE s.ai_prompts_used < e.max_ai_prompts RETURNING` before calling the LLM, with best-effort rollback if the upstream AI call fails.
- **Fault isolation:** `Judge0` (`maxConcurrent=24`, threshold `5`, reset `20s`, timeout `35s`) and `AI` (`maxConcurrent=12`, threshold `4`, reset `25s`, timeout `50s`) run on separate HTTP transports, bulkheads, and circuit breakers.
- **Known limitations:**
  1. `RateLimiter` is **in-memory** per `server-api` process (sufficient for single-node lab servers; move to Redis sliding windows before running multiple API replicas).
  2. Candidate session locking relies on `client_ip`; labs **must not** place multiple student PCs behind shared NAT.
  3. Supported coding languages are explicitly allowlisted to **5** (`50` C, `54` C++, `62` Java, `63` JS, `71` Python 3); adding more requires updating `allowedLanguageIDs` (`main.go`), `LANGUAGES` (both frontends), and testing under `RLIMIT_AS`.
  4. `server-api`'s outbox worker currently logs `outbox_event_dispatched` as its built-in sink; attach external webhook dispatch with HMAC signing in `audit_outbox.go` when integrating with an external LMS.
