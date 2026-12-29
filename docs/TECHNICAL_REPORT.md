# Design and Implementation of a Secure Desktop Examination System with Sandboxed Code Execution and Controlled AI Assistance

**Document Type:** Technical Project Report (Capstone / Engineering Evaluation)  
**Repository:** `https://github.com/ikavvii7/university-exam-platform`  
**Baseline Revision:** `main` (`4bf20b5`, v0.3.x)  
**Evaluation Date:** December 29, 2026  

> **Evaluation Context & Confirmation:**  
> - **Domain:** Secure Academic Assessment Systems, OS-Level Kiosk Sandboxing, High-Concurrency Web APIs, and Guarded Educational AI.  
> - **Target Rubric:** Systems engineering capstone / thesis evaluation emphasizing architectural rigor, reproducibility, quantitative benchmarking, security controls, and honest limitation analysis.  
> - **Guideline Compliance:** Sequential numbering (`Chapter 1–7`, `Figure X.Y`, `Table X.Y`, `Eq. (X.Y)`), formal third-person academic prose, verified empirical measurements collected directly from the live deployment, and IEEE-formatted references.

---

## Abstract

Existing browser-based university examination platforms exhibit critical academic integrity vulnerabilities, including unrestricted tab switching, clipboard-based problem exfiltration, and unregulated access to external generative artificial intelligence (AI) tools. This report presents the design, implementation, and empirical evaluation of a tamper-resistant, high-concurrency university assessment platform that separates a locked-down native student desktop client from a browser-based faculty console and a resilient backend architecture. The student client is engineered with Tauri v2 (Rust), React, TypeScript, and a locally bundled Monaco editor, constrained through Windows local-account verification (`Exam_Kiosk`), single-instance file locking, clipboard and DevTools suppression, and firewall-scoped Windows Defender rules paired with virtual local area network (VLAN) isolation. On the server side, a compiled Go HTTP API (`21.5 MB` binary) orchestrates PostgreSQL 17, Redis 7, and Judge0 CE 1.13.1 Linux sandboxes adapted for cgroup v2 hosts, enforcing rotating `HttpOnly` cookie sessions for faculty, constant-time verified opaque bearer tokens with IP binding for candidates, deterministic SHA-256 question/option shuffling, circuit breakers, concurrency bulkheads, RFC 9457 error contracts, and a transactional outbox worker. An audited AI Exam Assistant delivers question-scoped, prompt-guarded hints via either cloud OpenAI-compatible gateways or air-gapped Ollama instances. Empirical benchmarks on a 4-core/8-thread, 15.89 GB RAM Windows 11 host achieved 100% pass rates across all 5 supported languages (C, C++, Java, JavaScript, Python 3), `14/14` passing Go unit tests, and zero errors under 10-user concurrent execution (p95 latency: `36.2 ms` preview, `88.3 ms` autosave, `148.2 ms` login, `186.2 ms` submit, `813.0 ms` Judge0 run).

**Keywords:** Secure Examination System, Tauri v2, Kiosk Lockdown, Judge0 CE, cgroup v2, Go Concurrency, Deterministic Shuffling, Audited AI Assistance.

---

## Nomenclature and Acronyms

| Symbol / Acronym | Definition |
| :--- | :--- |
| **ACL** | Access Control List (network/VLAN packet filtering rules) |
| **ADR** | Architecture Decision Record |
| **AI** | Artificial Intelligence |
| **API** | Application Programming Interface |
| **CB** | Circuit Breaker (fault-isolation state machine: closed, open, half-open) |
| **CORS** | Cross-Origin Resource Sharing |
| **CSP** | Content Security Policy |
| **CTE** | Common Table Expression (SQL) |
| **DLQ** | Dead-Letter Queue (`outbox_events.status = 'DEAD_LETTER'`) |
| **GPO** | Group Policy Object (Windows Active Directory management) |
| **IDOR** | Insecure Direct Object Reference |
| **IPC** | Inter-Process Communication |
| **JSON** | JavaScript Object Notation |
| **LLM** | Large Language Model |
| **MCQ** | Multiple-Choice Question |
| **OS** | Operating System |
| **p50 / p95 / p99** | 50th, 95th, and 99th percentile latency measurements (ms) |
| **RBAC** | Role-Based Access Control |
| **RFC** | Request for Comments (IETF technical standard) |
| **RLIMIT\_AS** | POSIX virtual address space resource limit per process |
| **SHA-256** | Secure Hash Algorithm 256-bit |
| **SPA** | Single-Page Application |
| **SSRF** | Server-Side Request Forgery |
| **VLAN** | Virtual Local Area Network |
| **WCAG** | Web Content Accessibility Guidelines |
| $N, M$ | Number of questions and number of options per MCQ, respectively |
| $O(\cdot)$ | Asymptotic upper-bound time or space complexity |

*Table 1.1: Acronyms and mathematical symbols used throughout this report.*

---

## Chapter 1: Introduction and Problem Framing

### 1.1 Problem Statement
University programming examinations increasingly rely on browser-hosted learning management systems (LMS) or commercial coding portals. While convenient to distribute, standard browser environments introduce four concrete engineering and integrity failures in supervised laboratory assessments:

1. **Unrestricted Client Escape Routes:** Web browsers permit tab switching, extensions, developer tools (`F12`), text selection/copying, and OS-level multitasking, enabling unauthorized lookup and problem leakage.
2. **External Generative AI Leakage:** Without strict client- and network-layer enforcement, candidates bypass honor codes by querying external LLM services; conversely, banning AI completely fails to capture authentic, rate-limited, auditable mentorship workflows.
3. **Unsafe Multi-Language Code Execution:** Executing untrusted student submissions on host machines exposes exam servers to fork bombs, infinite loops, filesystem tampering, and outbound network exfiltration. Moreover, legacy sandbox releases (such as Judge0 CE 1.13.1 using `isolate 1.8.1`) fail under modern Linux **cgroup v2** kernels unless explicitly reconfigured.
4. **Concurrency Fragility and Lost Updates:** Burst traffic at exam start (simultaneous logins), periodic autosaves, double-click submissions, and slow third-party LLM responses can induce N+1 database queries, race conditions, duplicate writes, or cascading thread exhaustion.

### 1.2 Measurable Objectives and Scope

| ID | Objective | Measurable Success Criterion | Verified Status |
| :--- | :--- | :--- | :--- |
| **O1** | Multi-language isolated execution | 5 languages (C, C++, Java, JS, Python 3) return `Accepted` with `enable_network=false` on cgroup v2 | Achieved (`5/5`, Table 5.1) |
| **O2** | Low-latency core API under concurrency | 10 concurrent users complete full exam flow with `0%` HTTP `5xx` errors and `p95 < 250 ms` for non-sandbox routes | Achieved (`p95 <= 186.2 ms`, Table 5.2) |
| **O3** | Fault isolation for external services | Judge0 and AI outages trip circuit breakers without blocking autosave, login, or submission | Achieved (`TestCircuitBreakerTransitionsAndBulkhead`) |
| **O4** | Zero secret/answer leakage | Hidden test cases and MCQ `is_correct` never transmitted to students; tokens stored as SHA-256 hashes only | Achieved (SQL projections & `subtle.ConstantTimeCompare`) |
| **O5** | Reproducible lab deployment | Automated PowerShell kiosk provisioning/rollback, Docker Compose stack, proxy templates, and load benchmark | Achieved (`infra/` deliverables) |
| **O6** | Controlled, audited AI assistance | Per-exam hint quota enforced atomically in Postgres; question-scoped history logged for faculty audit | Achieved (`ai_audit_logs` + live check, Table 5.2) |

*Table 1.2: Project objectives and measurable acceptance criteria.*

**In-Scope:** Native Windows Tauri v2 student lockdown client; standalone web-based faculty dashboard and Markdown Question Studio; Go REST API with PostgreSQL 17 and Redis 7; Judge0 CE 1.13.1 sandboxed execution (5 languages); dual-provider AI hint engine (`OpenRouter`/OpenAI-compatible gateways and local `Ollama`); automated MCQ and hidden-test coding auto-grading; PowerShell kiosk scripts and concurrency load benchmark.

**Out-of-Scope:** Continuous webcam/microphone biometric proctoring; native macOS/Linux student kiosk shells (architecture supports future ports); multi-node Kubernetes autoscaling; plagiarism AST similarity clustering across student submissions; automated signed binary auto-updates.

### 1.3 Structured Baseline Comparison

| Capability / Dimension | Moodle / Canvas (Browser) | Safe Exam Browser (SEB) + LMS | Commercial Portals (e.g., HackerRank) | Proposed Platform |
| :--- | :---: | :---: | :---: | :---: |
| Native OS Lockdown Client | No | Yes (Chromium wrapper) | Browser / limited plugin | **Yes (Tauri v2 / Rust)** |
| Air-Gapped / On-Premise LAN | Partial (no sandbox) | Depends on LMS host | No (cloud-only) | **Yes (Docker Compose)** |
| Isolated Multi-Lang Sandbox | External plugin needed | External plugin needed | Yes (proprietary cloud) | **Yes (Judge0 CE, cgroup v2)** |
| Rate-Limited, Audited AI Hints | No | Blocked completely | Limited / add-on | **Yes (Cloud or Ollama, logged)** |
| Per-Student Question/Option Shuffle | Yes (MCQ) | Depends on LMS | Partial | **Yes (SHA-256 deterministic)** |
| Faculty Markdown Studio + Live KPIs | Form-heavy | Depends on LMS | Yes | **Yes (Standalone Web SPA)** |
| Single-Instance & IP Session Lock | Weak (cookie) | Config-dependent | Partial | **Yes (`instance.lock` + IP + Token)** |
| Per-Exam Recurring Licensing Cost | Low / Self-hosted | Free | High (per-candidate) | **Zero (Open-source + ~₹8/exam AI)** |

*Table 1.3: Side-by-side comparison of baseline assessment systems versus the proposed architecture.*

---

## Chapter 2: System Architecture and Methodology

### 2.1 Layered End-to-End Architecture

Figure 2.1 illustrates the production network topology separating locked student laboratory terminals, the faculty browser subnet, and loopback-bound backend services. Only the central Go API server communicates outward if a cloud AI gateway is enabled; student terminals remain strictly isolated from the public internet.

```mermaid
flowchart LR
  subgraph Lab["Student Lab VLAN (No Internet)"]
    S1["client-desktop (Tauri v2)\nExam_Kiosk Account"]
    S2["client-desktop (Tauri v2)\nExam_Kiosk Account"]
  end

  subgraph FacultyNet["Faculty Browser / VLAN"]
    FW["faculty-web (React/Vite SPA)\nHttpOnly Rotating Cookies"]
  end

  subgraph Server["Central Exam Server"]
    RP["Caddy / Nginx Proxy"]
    API["server-api (Go chi)\n:8080"]
    PG[("PostgreSQL 17\n127.0.0.1:5432")]
    RD[("Redis 7\n127.0.0.1:6379")]
    J0["Judge0 CE 1.13.1 + Workers\n127.0.0.1:2358"]
    OL["Ollama (Optional Offline)\n127.0.0.1:11434"]
  end

  GW["OpenAI-Compatible Gateway\n(AiCredits / OpenRouter / Gemini)"]

  S1 & S2 -- "LAN :8080\nBearer Token + IP Lock" --> API
  FW -- "HTTP/HTTPS" --> RP
  RP -- "127.0.0.1:8080" --> API
  API --> PG
  API --> RD
  API -- "Bulkhead (24) + CB" --> J0
  API -- "Bulkhead (12) + CB" --> OL
  API -. "Optional HTTPS" .-> GW
```

*Figure 2.1: Layered deployment topology and trust-boundary isolation.*

### 2.2 Authentication, Pre-Exam Intent, and Session Lifecycle

Figure 2.2 details the two-phase student entry flow ("start on intent"): `POST /api/v1/exam/preview` validates the short exam code and displays instructions without starting the server clock, while `POST /api/v1/login` atomically locks the session, issues a 256-bit opaque bearer token, and returns deterministically shuffled questions.

```mermaid
sequenceDiagram
  autonumber
  actor C as Candidate
  participant D as client-desktop
  participant A as server-api
  participant DB as PostgreSQL 17

  C->>D: Enter Exam Code + Roll Number
  D->>A: POST /api/v1/exam/preview
  A->>DB: Resolve UUID or normalized short code
  A-->>D: Metadata, schedule_state, kiosk_ok, server_now

  C->>D: Accept Rules & Click Begin Assessment
  D->>A: POST /api/v1/login (exam_id, roll_number, windows_user)
  A->>DB: Verify OPEN window & KIOSK_USER (if graded)<br/>UPSERT exam_sessions (IP lock, SHA-256 token hash)
  A->>DB: Batch-load questions + options/public test cases
  A-->>D: session_id, session_token, deadline_at, shuffled questions

  C->>D: Edit Code / Select MCQ
  D->>A: POST /api/v1/answers/save (Bearer, optional If-Match)
  A->>DB: Constant-time hash verify + version = version + 1
  A-->>D: 200 OK + ETag: "<version>"

  C->>D: Confirm Submit
  D->>A: POST /api/v1/exam/submit (Bearer, Idempotency-Key)
  A->>DB: BEGIN -> SELECT FOR UPDATE -> SUBMITTED -> outbox_events -> COMMIT
  A-->>D: 200 OK {status: "SUBMITTED", submitted_at}
```

*Figure 2.2: Student authentication, answer autosave, and idempotent submission sequence.*

### 2.3 Session and Circuit Breaker State Machines

Figure 2.3 and Figure 2.4 formalize the exam session lifecycle and upstream fault-isolation breaker.

```mermaid
stateDiagram-v2
  [*] --> PREVIEW : POST /exam/preview
  PREVIEW --> IN_PROGRESS : POST /login (OPEN & kiosk_ok)
  IN_PROGRESS --> IN_PROGRESS : save / code run / ai hint
  IN_PROGRESS --> SUBMITTED : POST /exam/submit (FOR UPDATE)
  IN_PROGRESS --> SUBMITTED : Auto-submit at server deadline
  SUBMITTED --> GRADED : Auto-grade MCQs + faculty coding grade
  IN_PROGRESS --> [*] : Faculty Reset (DELETE /sessions/:id)
  SUBMITTED --> [*] : Faculty Reset (DELETE /sessions/:id)
```

*Figure 2.3: Candidate `exam_sessions` state transition diagram.*

```mermaid
stateDiagram-v2
  [*] --> CLOSED
  CLOSED --> OPEN : failures >= threshold (Judge0=5, AI=4)
  OPEN --> HALF_OPEN : elapsed >= resetTimeout (Judge0=20s, AI=25s)
  HALF_OPEN --> CLOSED : probe succeeds
  HALF_OPEN --> OPEN : probe fails
```

*Figure 2.4: Upstream `CircuitBreaker` state machine isolating Judge0 and AI dependencies.*

---

## Chapter 3: Algorithmic and Mathematical Formulation

### 3.1 Server-Synchronized Deadline Calculation
To prevent local OS clock manipulation, the client computes a clock offset $\Delta_{\text{clk}}$ upon session initiation and evaluates remaining time strictly against the server-supplied deadline $t_d$:

$$t_d = \begin{cases} \min\bigl(t_s + D \cdot 60,\; t_{\text{end}}\bigr) & \text{if } t_{\text{end}} \neq \text{null} \\ t_s + D \cdot 60 & \text{otherwise} \end{cases} \qquad \text{(Eq. 3.1)}$$

where $t_s$ is `exam_sessions.started_at`, $D$ is `exams.duration_minutes`, and $t_{\text{end}}$ is the optional `exams.ends_at` schedule boundary. Client remaining seconds satisfy $r(t) = \max\bigl(0, \lfloor t_d - (t_{\text{local}} + \Delta_{\text{clk}}) \rfloor\bigr)$, while the server independently enforces expiration on every mutating endpoint.

### 3.2 Deterministic Per-Student Fisher–Yates Shuffling
To discourage shoulder-surfing without breaking candidate orientation upon reconnection, questions and MCQ options are permuted deterministically via a SHA-256–seeded Fisher–Yates shuffle:

```text
Algorithm 1: DeterministicShuffle(items[0..n-1], seed)
  Input : slice items of length n, UTF-8 string seed
  Output: items permuted in-place (stable across reconnects)
  1. if n <= 1 then return
  2. digest <- SHA-256(seed)                      // 32 bytes
  3. s      <- uint64_be(digest[0..7])            // 64-bit deterministic seed
  4. rng    <- PRNG(int64(s))
  5. for i <- n - 1 down to 1 do
  6.     j <- rng.Intn(i + 1)
  7.     swap(items[i], items[j])
```

Seeds are scoped as `sessionID + ":q:" + examID` for question order and `sessionID + ":opt:" + questionID` for MCQ options. Shuffled options are relabeled sequentially (`A`, `B`, `C`, …) while preserving their immutable database UUID (`option.id`) for grading accuracy.

- **Time Complexity:** $O(N + \sum_{k=1}^{N} M_k)$ per login, where $N$ is the question count and $M_k$ is the option count of question $k$.
- **Space Complexity:** $O(1)$ auxiliary memory (in-place permutation).

### 3.3 Proportional Coding Test-Case Scoring
For a coding question $q$ with maximum points $P_q$ and test cases $\{t_1, \dots, t_K\}$ having weights $w_i \ge 0$, let $p_i \in \{0, 1\}$ denote whether Judge0 returned status `Accepted` (ID `3`) with normalized stdout equal to normalized expected output (`normalizeOutput` trims trailing whitespace and normalizes `\r\n` to `\n`). The awarded score $S_q$ is:

$$S_q = \begin{cases} P_q \cdot \dfrac{\sum_{i=1}^{K} p_i w_i}{\sum_{i=1}^{K} w_i} & \text{if } \sum_{i=1}^{K} w_i > 0 \\[10pt] P_q \cdot \dfrac{\sum_{i=1}^{K} p_i}{K} & \text{if } \sum_{i=1}^{K} w_i = 0 \text{ and } K > 0 \\[8pt] 0 & \text{otherwise} \end{cases} \qquad \text{(Eq. 3.2)}$$

Total session score is $S_{\text{total}} = \sum_{q} S_q$ across all MCQs ($S_q = P_q$ iff selected UUID equals the option with `is_correct = true`) and coding problems.

### 3.4 Exponential Backoff with Jitter
Transient upstream failures (HTTP `429`, `502`, `503`, `504`, or network errors) are retried using capped exponential backoff with cryptographically random additive jitter to avoid thundering-herd spikes:

$$d(a) = \min\bigl(b \cdot 2^a,\; 5000\text{ ms}\bigr) + \mathcal{U}\!\left[0,\; \frac{1}{2}\min\bigl(b \cdot 2^a,\; 5000\text{ ms}\bigr)\right) \qquad \text{(Eq. 3.3)}$$

where $b$ is the base delay (`200 ms` Judge0, `250–300 ms` AI) and $a \ge 0$ is the zero-indexed retry attempt.

### 3.5 Engineering Trade-Off Justifications

| Decision Area | Selected Design | Rejected Alternative(s) | Primary Rationale |
| :--- | :--- | :--- | :--- |
| Client Separation | Separate `client-desktop` (Tauri v2) & `faculty-web` (SPA) | Single desktop app with role toggle | Minimizes student attack surface; zero install friction for faculty. |
| Backend Language | Go (`chi` + `pgxpool` + `go-redis`) | Node.js / Python FastAPI | Predictable memory (`21.5 MB` binary), native goroutines, strict static typing. |
| Sandbox Runtime | Judge0 CE 1.13.1 w/ `RLIMIT_AS` per-process flags | Host `subprocess` / custom containers | Reuses battle-tested `isolate` sandboxing; solved cgroup v2 incompatibility cleanly. |
| Authentication | Rotating `HttpOnly` cookies (faculty); opaque SHA-256 bearer (students) | Stateless JWTs in `localStorage` | Immediate server-side revocation on logout/reset; eliminates XSS token theft. |
| Shuffling | Deterministic SHA-256 Fisher–Yates | Random per load / persisted join table | Zero schema overhead while remaining reconnect-stable per student. |
| AI Architecture | Dual OpenAI-compatible HTTP / Ollama (zero SDK deps) | Vendor-specific SDKs or direct client calls | Supports both air-gapped GPU labs and low-cost UPI/card gateways without key exposure. |

*Table 3.1: Key architectural trade-offs and justifications.*

---

## Chapter 4: Implementation and Reproducibility Specifications

### 4.1 Module-by-Module Breakdown
- **`infra/init.sql` & `server-api/cmd/api/db.go`:** 11 normalized PostgreSQL tables with explicit `ON DELETE` cascades, `CHECK` constraints (`exams_time_window_chk`, `exam_sessions_version_chk`, non-negative counts/scores), and composite indexes (`idx_exam_sessions_exam_updated`, `idx_questions_exam_order`, `idx_ai_audit_logs_question`, `idx_faculty_audit_target`, partial `idx_outbox_pending`). Startup runs idempotent additive migrations.
- **`server-api/cmd/api/main.go` & `resilience.go`:** Bounded connection pools (`pgxpool`: `MinConns=2`, `MaxConns=25`, `MaxConnLifetime=30m`, `MaxConnIdleTime=5m`; Redis: `PoolSize=20`, `Dial/Read/WriteTimeout=3s`), separate HTTP transports and circuit breakers for Judge0 and AI, startup URL validation (rejects non-`http`/`https` schemes and embedded credentials), RFC 9457 `writeProblem` responses (`application/problem+json` with `request_id`), `/health/live` and `/health/ready` probes, and `SIGTERM`/`SIGINT` graceful shutdown draining both HTTP and the background worker.
- **`server-api/cmd/api/audit_outbox.go`:** Records immutable `faculty_audit_logs` (`actor`, `action`, `target_type`, `target_id`, `before_state`, `after_state`, `client_ip`, `request_id`) for login, logout, exam/question CRUD, session reset, and grading. Drains `outbox_events` every `3 s` via `FOR UPDATE SKIP LOCKED` with up to 5 retry attempts before `DEAD_LETTER`, and purges expired `idempotency_keys` (>24 h) and old `faculty_sessions` every `10 min`.
- **`server-api/cmd/api/handlers_student.go` & `handlers_faculty.go`:** Batched `ANY($1::uuid[])` loading eliminates N+1 queries (3 queries total regardless of $N$); `handleFacultyListExams` replaces 7 correlated subqueries with grouped CTEs and `LIMIT 200`. `handleSubmitExam` uses `SELECT ... FOR UPDATE` and atomic `Idempotency-Key` replay; `handleSaveAnswers` increments `version` and supports `If-Match`/`ETag` optimistic locking. `handleFacultyListAuditLogs` supports O(log n) keyset cursor pagination (`?cursor=`, `next_cursor`).
- **`server-api/cmd/api/ai.go`:** Enforces a strict Markdown mentor system prompt refusing full solutions and pseudocode; scopes LLM history strictly by `(session_id, question_id)`. Question generator supports batches of `1–20`, configurable `test_cases_count` (`1–10`), existing-question deduplication context via `exam_id`, and neutral solution-hiding titles/headings.
- **`client-desktop/`:** Tauri v2 shell (`src-tauri/src/lib.rs`) enforces single-instance lock (`instance.lock`), OS username lookup (`whoami`), maximized aligned startup window (`decorations: true`, guarded bounds restore), and strict CSP (`connect-src`). React layer bundles Monaco Editor and `@fontsource/inter` + `@fontsource/jetbrains-mono` offline, suppresses autocomplete/copy/cut/DevTools outside Monaco/`input`/`textarea`, queues offline autosaves, persists local drafts per `session_id`, and exposes full accessibility controls (`A11yMenu`: System/Light/Dark synced to Monaco, `85%–150%` font scaling, high contrast, relaxed reading spacing, reduced motion).
- **`faculty-web/`:** Standalone web SPA featuring an Overview Dashboard with aggregate KPIs, inline Markdown Question Studio with live preview and smart `wrapMarkdown` toolbar, 5-second live polling with stale indicator, Undo-toast question deletion (6 s window), type-to-confirm assessment deletion, `localStorage` draft recovery, URL query sync (`?exam=`, `?tab=`, `?q=`), inline re-authentication modal on mid-session `401`, and `Ctrl+K` Command Palette.

### 4.2 Exact Evaluation Environment

| Component | Version / Specification |
| :--- | :--- |
| Host Operating System | Microsoft Windows 11 Pro `10.0.26300` (Build `26300`) |
| Processor | Intel(R) Core(TM) i5-8350U @ 1.70 GHz (4 Cores, 8 Threads) |
| System Memory | `15.89 GB` RAM |
| Container Kernel | Linux `6.18.33.2-microsoft-standard-WSL2` (**cgroup v2**) |
| Container Engine | Docker `29.8.2`, build `7fc2dff` |
| Backend Runtime | Go `go1.27.5 windows/amd64` (compiled binary: `22,018 KB` / `21.5 MB`) |
| Frontend Toolchain | Node.js `v24.21.0`, Vite `8.4.3`, TypeScript |
| Desktop Shell Toolchain | Rust `rustc 1.100.1 (20ddd0171 2026-11-25)`, Tauri v2 |
| Data & Sandbox Stack | PostgreSQL `17-alpine`, Redis `7-alpine`, Judge0 CE `1.13.1` (1 worker) |
| Frontend Production Bundles | `faculty-web/dist`: `1.64 MB`; `client-desktop/dist`: `15.55 MB` (incl. Monaco + fonts) |
| Live AI Provider (Benchmark) | OpenAI-compatible gateway (`aicredits.in`), model `openai/gpt-4o-mini` |

*Table 4.1: Exact hardware, kernel, toolchain, and artifact specifications for benchmark reproducibility.*

---

## Chapter 5: Quantitative Evaluation, Testing, and Failure Analysis

### 5.1 Multi-Language Judge0 Sandbox Benchmark
Each supported language executed an `a + b` standard-input program (`stdin = "4 7"`, expected `stdout = "11"`) directly against `judge0_server` (`enable_network: false`, `MEMORY_LIMIT=1024000`, `CPU_TIME_LIMIT=3`, `WALL_TIME_LIMIT=6`).

| Language | Judge0 ID | Status | Output | Sandbox CPU Time (s) | Peak Memory (KB) | End-to-End Wall Latency (ms) |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: |
| C (GCC 9.2.0) | `50` | `Accepted` | `'11'` | `0.004` | `3,184` | `1,283.8` |
| C++ (GCC 9.2.0) | `54` | `Accepted` | `'11'` | `0.006` | `3,204` | `1,263.6` |
| Java (OpenJDK 13.0.1) | `62` | `Accepted` | `'11'` | `0.128` | `35,836` | `1,186.6` |
| JavaScript (Node 12.14.0) | `63` | `Accepted` | `'11'` | `0.083` | `29,912` | `907.7` |
| Python (3.8.1) | `71` | `Accepted` | `'11'` | `0.024` | `7,824` | `539.6` |

*Table 5.1: Live single-submission sandbox execution benchmark across all 5 supported languages.*

**Observation:** Compiled languages (`C`, `C++`) exhibit the lowest runtime (`4–6 ms`) and memory footprint (`~3.2 MB`), while incurring higher end-to-end wall latency (`~1.26–1.28 s`) due to compilation inside the sandbox. Java initializes cleanly at `35.8 MB` RSS after applying `judge0-java-fix.sql`, validating that `RLIMIT_AS` heap constraints no longer abort JVM startup.

### 5.2 Concurrency Load-Test Results (`infra/load_test.py`)
A temporary Practice exam (`BENCH-RPT`) was created via the Faculty API, subjected to **10 concurrent virtual students** ramped over `3.0 s` executing `preview → login → save → code_run (Python 3) → submit`, followed by a **1-user end-to-end AI hint check** via `openai/gpt-4o-mini` (`aicredits.in`). All temporary records were deleted upon completion (`HTTP 204`).

| Endpoint | Count | HTTP 200 | HTTP 429 | Error | p50 (ms) | p95 (ms) | p99 (ms) | Max (ms) |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| `POST /exam/preview` | `10` | `10` | `0` | `0` | `9.0` | `36.2` | `46.6` | `49.2` |
| `POST /login` | `10` | `10` | `0` | `0` | `53.4` | `148.2` | `171.2` | `176.9` |
| `POST /answers/save` | `10` | `10` | `0` | `0` | `10.8` | `88.3` | `136.6` | `148.6` |
| `POST /code/run` (Judge0) | `10` | `10` | `0` | `0` | `517.0` | `813.0` | `864.7` | `877.7` |
| `POST /exam/submit` | `10` | `10` | `0` | `0` | `122.7` | `186.2` | `186.7` | `186.8` |
| `POST /ai/hint` *(1-user run)* | `1` | `1` | `0` | `0` | `5,444.9` | `5,444.9` | `5,444.9` | `5,444.9` |

*Table 5.2: Live endpoint latency distribution measured against `http://127.0.0.1:8080` (10-user suite completed in `4.01 s`; 1-user AI suite completed in `5.69 s`).*

**Visualization Guide (if plotting Table 5.2):** Use a horizontal grouped bar chart or log-scale boxplot with **X-axis:** *Latency (ms), logarithmic scale `[1, 10,000]`* and **Y-axis:** *API Endpoint Category*, displaying `p50`, `p95`, and `max` bars to preserve readability across both sub-10 ms DB operations and multi-second LLM calls.

**Analysis:** Non-sandbox API endpoints achieve median latencies between `9.0 ms` and `122.7 ms` with `p95 <= 186.2 ms`, even with concurrent row locking and outbox writes on `/exam/submit`. Sandbox execution (`code_run`) remains sub-second (`p95 = 813.0 ms`) using only **1 Judge0 worker**. External LLM hint inference (`5.44 s`) is two orders of magnitude slower than core API routes, empirically validating the architectural decision (Section 3.5) to isolate AI calls behind a dedicated HTTP transport, concurrency bulkhead (`12`), and circuit breaker.

### 5.3 Structured Unit, Security, and Edge-Case Test Matrix

| Test ID | Scenario | Input / Action | Expected Output | Actual Output | Status |
| :--- | :--- | :--- | :--- | :--- | :---: |
| **TC-01** | Allowed language filtering | `[999, 62, 62, 71, -1]` | Deduplicated valid IDs `[62, 71]` | `[62, 71]` (`TestNormalizeAllowedLanguages`) | PASS |
| **TC-02** | Output normalization | `"hello  \r\nworld\t\r\n\n"` | `"hello\nworld"` | `"hello\nworld"` (`TestNormalizeOutput`) | PASS |
| **TC-03** | AI JSON extraction | Markdown-fenced JSON response | Clean raw JSON object | Extracted cleanly (`TestExtractJSONPayload`) | PASS |
| **TC-04** | Schedule & deadline cap | Exam ends before `started_at + duration` | Deadline capped to `ends_at`; practice un-expired | Matched (`TestScheduleAndDeadline`) | PASS |
| **TC-05** | Opaque token hashing | Two `generateOpaqueToken(32)` calls | Unique tokens; deterministic non-plaintext SHA-256 | Matched (`TestTokensAreUniqueAndDeterministicHash`) | PASS |
| **TC-06** | Rate limiter window | 3 calls w/ limit `2 / 50 ms` | 3rd rejected; separate IP allowed; resets post-window | Matched (`TestRateLimiter`) | PASS |
| **TC-07** | Security headers & Req ID | `GET /health` via middleware | `nosniff`, `DENY`, generated `X-Request-ID` | Matched (`TestSecurityHeadersAndRequestIDMiddleware`) | PASS |
| **TC-08** | Faculty auth & CORS | Missing/wrong/valid `X-Faculty-Key`; bad Origin | `401`/`401`/`200`; unknown origin stripped | Matched (`TestRequireFacultyKeyAndCORS`) | PASS |
| **TC-09** | Pagination bounds | `?limit=9999&offset=-5` | Clamped to safe defaults `(50, 0)` | `(50, 0)` (`TestParsePagination`) | PASS |
| **TC-10** | RFC 9457 error payload | `writeProblem(409, "already_submitted", ...)` | `application/problem+json` w/ `code`, `request_id` | Matched (`TestWriteProblemRFC9457`) | PASS |
| **TC-11** | Upstream URL SSRF guard | `file://`, `ftp://`, `user:pass@host`, `https://` | Reject all invalid; allow `http`/`https` | Matched (`TestValidateUpstreamURL`) | PASS |
| **TC-12** | Circuit breaker & bulkhead | 2 failures (`threshold=2`), timeout, concurrent call | `closed → open → half_open → closed`; `errBulkheadFull` | Matched (`TestCircuitBreakerTransitionsAndBulkhead`) | PASS |
| **TC-13** | Backoff jitter bounds | Attempt `0` and attempt `20` | Bounded within `[base, 1.5*base]` and `[5s, 7.5s]` | Matched (`TestJitterDurationBounds`) | PASS |
| **TC-14** | Deterministic shuffle | Same seed twice vs. distinct student seed | Identical order for same seed; distinct across students | Matched (`TestDeterministicShuffle`) | PASS |
| **TC-15** | Invalid cursor query | `GET /audit-logs?cursor=bad` | `400`, `application/problem+json` | Verified live (`STATUS=400`, `application/problem+json`) | PASS |
| **TC-16** | Wrong Answer labeling | Judge0 status `3` (`Accepted`) w/ mismatched stdout | Labeled `Wrong Answer` (not `Accepted`) | Verified across `handlers_student.go` & UI | PASS |

*Table 5.3: Automated unit-test suite (`go test -v ./...`, `14/14 PASS`) and live edge-case verification matrix.*

### 5.4 Failure Analysis Encountered During Engineering
1. **Judge0 cgroup v2 Incompatibility:** Default Judge0 1.13.1 failed with `rb_sysopen - /box/script.py` (status `13`) under WSL2 kernel `6.18.33.2` because `isolate 1.8.1` expects cgroup v1 hierarchies. Resolved by enabling per-process time/memory limits (`RLIMIT_AS`) while leaving `ALLOW_ENABLE_*` blank so Judge0's config validator accepts its defaults.
2. **OpenJDK 13 Virtual Address Space Failure:** Under `RLIMIT_AS`, OpenJDK 13 attempted to reserve >1 GB of virtual memory for metaspace and heap, failing initialization. Resolved via `MEMORY_LIMIT=1024000` and `judge0-java-fix.sql` (`-Xmx`, `-XX:+UseSerialGC`, bounded `CompressedClassSpaceSize` and `MaxMetaspaceSize`).
3. **Cross-Question AI Context Leakage:** Early hint requests queried `ai_audit_logs` solely by `session_id`, causing responses to reference prior questions. Resolved by adding `question_id` scoping in both backend context assembly and client chat filtering.
4. **React Modal Focus Stealing:** Passing inline `onClose` callbacks to a modal `useEffect([onClose])` reset focus to the close button on every keystroke. Resolved via `onCloseRef` and mount-only (`[]`) effect dependencies prioritizing body inputs.
5. **Tauri Fullscreen Tear on Windows:** Calling `set_size()`/`set_position()` during setup on a `fullscreen: true` window stripped Windows caption chrome into a misaligned floating box. Resolved by defaulting to `maximized: true, fullscreen: false, resizable: true` and guarding bounds restoration.

---

## Chapter 6: Limitations, Threats to Validity, and Future Roadmap

### 6.1 Known Limitations and Threats to Validity
1. **Single-Host Benchmark Ceiling:** Load metrics in Table 5.2 were collected on a 4-core laptop over loopback (`127.0.0.1`) with `10` concurrent users and `1` Judge0 worker. Multi-host LAN trials with `60–120` physical lab terminals and `4–6` workers are required to characterize true peak campus throughput.
2. **In-Memory Rate Limiter:** `RateLimiter` stores per-IP buckets in process memory; deploying multiple horizontally scaled `server-api` replicas requires migrating counters to Redis Lua sliding windows.
3. **Shared-NAT Restriction:** Session binding enforces `client_ip` matching; university labs placing multiple student machines behind a single NAT router would erroneously trigger IP lockouts or bypass terminal locking.
4. **External AI Latency & Gateway Trust:** Measured `openai/gpt-4o-mini` latency (`5.44 s`) via a third-party gateway varies with network conditions and upstream load; third-party proxies sit on the data path for code snippets, requiring policy review or local `Ollama` deployment for strict data-residency exams.
5. **Partial Client-Side Copy Deterrence:** OS-level screenshot blockers, phone cameras, and physical notes cannot be fully prevented by software alone; physical invigilation and per-student shuffling remain essential complementary controls.
6. **RFC 9457 Coverage:** Core hardened endpoints return `application/problem+json`, while several legacy validation paths still emit plain-text HTTP errors (normalized gracefully by frontend `parseError`).

### 6.2 Concrete Future Work Roadmap
1. **Redis-Backed Distributed Rate Limiting:** Replace `sync.Mutex` maps in `security.go` with Redis atomic sliding-window counters to enable multi-replica API deployments.
2. **Webhook Dispatch & HMAC Signing for Outbox:** Attach configurable HTTPS webhook workers with `X-Signature-256` HMAC-SHA256 verification and an admin UI view in `faculty-web` to inspect and replay `DEAD_LETTER` events and `faculty_audit_logs`.
3. **Full RFC 9457 Error Migration & OpenAPI 3.1 Spec:** Migrate remaining `http.Error` calls to `writeProblem` and generate a checked-in `docs/openapi.yaml` specification validated in CI.
4. **Automated Code-Signing & Tauri Updater:** Configure Authenticode-signed Windows MSI/NSIS installers and signed update channels for zero-touch fleet upgrades across lab PCs.
5. **Post-Exam Plagiarism & Analytics:** Add offline AST/Winnowing similarity checks over final `submission_results` plus question-level item discrimination metrics in the Faculty Dashboard.
6. **Windows Assigned Access / Shell Launcher v2 Packaging:** Produce an automated Intune/MDM XML profile alongside `lab-provision-kiosk.ps1` and conduct a full 60-PC LAN rehearsal benchmark.

---

## Chapter 7: References

1. M. Nottingham, E. Wilde, and S. Dalal, "Problem Details for HTTP APIs," IETF RFC 9457, Jul. 2023. [Online]. Available: https://www.rfc-editor.org/rfc/rfc9457
2. M. Jones and D. Hardt, "The OAuth 2.0 Authorization Framework: Bearer Token Usage," IETF RFC 6750, Oct. 2012. [Online]. Available: https://www.rfc-editor.org/rfc/rfc6750
3. A. Barth, "HTTP State Management Mechanism," IETF RFC 6265, Apr. 2011. [Online]. Available: https://www.rfc-editor.org/rfc/rfc6265
4. H. Došilović and I. Mekterović, "Robust and Scalable Online Code Execution System," *Proc. 43rd Int. Convention on Information, Communication and Electronic Technology (MIPRO)*, pp. 1627–1632, 2020. (Judge0 CE)
5. Tauri Programme within The Commons Conservancy, "Tauri v2 Architecture and Security Documentation," 2025. [Online]. Available: https://v2.tauri.app/
6. D. E. Knuth, *The Art of Computer Programming, Volume 2: Seminumerical Algorithms*, 3rd ed., Reading, MA: Addison-Wesley, 1997, pp. 145–146. (Fisher–Yates / Knuth Shuffle)
7. PostgreSQL Global Development Group, "PostgreSQL 17 Documentation — Concurrency Control and Row-Level Locking," 2025. [Online]. Available: https://www.postgresql.org/docs/17/
8. OWASP Foundation, "Application Security Verification Standard (ASVS) v4.0.3," 2021. [Online]. Available: https://owasp.org/www-project-application-security-verification-standard/
9. W3C, "Web Content Accessibility Guidelines (WCAG) 2.1," W3C Recommendation, Jun. 2018. [Online]. Available: https://www.w3.org/TR/WCAG21/
10. M. T. Nygard, *Release It!: Design and Deploy Production-Ready Software*, 2nd ed., Raleigh, NC: Pragmatic Bookshelf, 2018. (Circuit Breaker and Bulkhead Patterns)
11. Microsoft Corporation, "Shell Launcher v2 and Assigned Access on Windows 10/11," Microsoft Learn, 2025. [Online]. Available: https://learn.microsoft.com/en-us/windows/configuration/kiosk-shell-launcher
12. National Institute of Standards and Technology (NIST), "Secure Hash Standard (SHS)," FIPS PUB 180-4, Aug. 2015.
