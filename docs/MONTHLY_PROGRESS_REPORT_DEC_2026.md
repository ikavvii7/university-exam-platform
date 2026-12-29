# Monthly Project Progress Report — December 2026 (Week-wise)

**Project Title:** Design and Implementation of a Secure Desktop Examination System with Sandboxed Code Execution and Controlled AI Assistance  
**Project Duration:** December 2026 – April 2027 *(Phase 1 Completed)*  
**Reporting Period:** December 2026 (Weeks 1–4)  
**Repository:** https://github.com/ikavvii7/university-exam-platform (`main`)

---

## Student & Submission Details

| Field | Details |
| :--- | :--- |
| **Student Name** | `[Enter Full Name]` |
| **Roll Number** | `[Enter Roll Number]` |
| **Programme / Department** | `[Enter Programme / Dept., e.g., B.Tech / MCA — Computer Science]` |
| **Project Guide** | `[Enter Guide Name & Designation]` |
| **Internship Period** | January 2027 – July 2027 *(parallel completion plan in Section 5)* |
| **Submission Date** | December 29, 2026 |

---

## 1. Executive Summary

During **December 2026 (Weeks 1–4)**, Phase 1 of the Secure Desktop Examination Platform progressed from architecture design to a **working, benchmarked, and documented prototype**:

- **Student Desktop Client (`client-desktop`):** Tauri v2 (Rust) + React/TypeScript + offline Monaco Editor with OS account check (`Exam_Kiosk`), single-instance lock, copy/DevTools suppression, offline draft recovery, and accessibility controls.
- **Faculty Web Console (`faculty-web`):** Browser-based Overview Dashboard, inline Markdown Question Studio with live preview, live 5s polling, auto-grading, Undo recovery, and `Ctrl+K` Command Palette.
- **Backend & Sandbox (`server-api` + `infra`):** Hardened Go REST API, PostgreSQL 17, Redis 7, Judge0 CE 1.13.1 (5 languages verified on cgroup v2), controlled AI hints (verified live with `openai/gpt-4o-mini` via AiCredits + offline Ollama option), lab kiosk PowerShell scripts, and full documentation.

---

## 2. Week-by-Week Progress Log (December 2026)

### Week 1 (Dec 1 – Dec 7, 2026): Problem Framing, Requirements & System Design
- **Focus:** Literature/baseline review, scope definition, and architecture planning.
- **Tasks Completed:**
  - Defined academic integrity vulnerabilities in browser-based exams (tab switching, clipboard leaks, unrestricted AI usage, unsafe code execution) and finalized the project abstract.
  - Compared existing baselines (LMS browser quizzes, Safe Exam Browser, commercial coding portals) to establish measurable project objectives.
  - Designed the split architecture separating the **Student Desktop Client** (locked down via Tauri v2) from the **Faculty Web Console** (browser SPA) to minimize client attack surface and faculty install friction.
  - Designed the normalized relational PostgreSQL schema (`exams`, `questions`, `mcq_options`, `test_cases`, `exam_sessions`, `submission_results`, `ai_audit_logs`, plus auth/audit/outbox tables).
- **Deliverable:** Approved architecture blueprint, tech stack selection (Tauri v2, React/TS, Go, PostgreSQL 17, Redis 7, Judge0 CE), and database design.
- **Status:** **Completed**

### Week 2 (Dec 8 – Dec 14, 2026): Infrastructure, Sandbox Setup & Backend Core
- **Focus:** Containerized local environment, multi-language sandbox troubleshooting, and core Go API.
- **Tasks Completed:**
  - Configured `infra/docker-compose.yml` for PostgreSQL 17, password-protected Redis 7, and Judge0 CE 1.13.1 + workers with all internal ports bound strictly to `127.0.0.1`.
  - Diagnosed and resolved **Judge0 CE cgroup v2 incompatibility** (`rb_sysopen - /box/script.py`) under WSL2 by configuring per-process `RLIMIT_AS` limits in `infra/judge0.conf`.
  - Diagnosed and resolved **OpenJDK 13 memory initialization failure** inside Judge0 by raising memory limits and creating `infra/judge0-java-fix.sql`.
  - Built core Go API (`chi` + `pgxpool` + `go-redis`) implementing exam preview/login, IP/OS-account locking, short exam codes, scheduling windows, server-synced timers, autosave, submission, and Judge0 execution proxy across 5 languages (C, C++, Java, JavaScript, Python 3).
- **Deliverable:** Running containerized backend stack with all 5 Judge0 languages returning `Accepted`.
- **Status:** **Completed**

### Week 3 (Dec 15 – Dec 21, 2026): Student Client, Faculty Console & Controlled AI Engine
- **Focus:** End-to-end UI workflows, offline asset bundling, and prompt-guarded AI mentorship.
- **Tasks Completed:**
  - Built `client-desktop` (Tauri v2 + React/TS) with locally bundled Monaco Editor and offline fonts (`Inter`, `JetBrains Mono`) eliminating external CDN dependencies.
  - Implemented the pre-exam intent lobby ("start on intent"), flexible split panes, Coding + MCQ workspace, public test-case runner, and offline autosave queue.
  - Built standalone `faculty-web` console featuring an inline Markdown Question Studio with live preview, formatting toolbar, per-exam allowed language controls, live session monitoring, and MCQ + hidden-test auto-grading.
  - Implemented the dual-provider AI engine (`OpenRouter`/OpenAI-compatible gateways + local `Ollama`) with a strict non-solution Markdown hint prompt, atomic per-exam quota, question-scoped `ai_audit_logs` (fixing cross-question context leakage), and AI question generation.
- **Deliverable:** Complete working end-to-end prototype *(consolidated into initial repository commit `79db749` on Dec 24, 2026)*.
- **Status:** **Completed**

### Week 4 (Dec 22 – Dec 29, 2026): Security Hardening, UX Polish, Lab Scripts, Benchmarking & Documentation
- **Focus:** Production hardening, testing, deployment readiness, and formal reporting.
- **Tasks Completed:**
  - **Security & Resilience (`6fbcb76`):** Added faculty rotating `HttpOnly` cookie sessions, student opaque SHA-256 Bearer tokens (`subtle.ConstantTimeCompare`), tiered rate limiting, strict CORS/CSP, RFC 9457 Problem Details errors, circuit breakers & bulkheads for Judge0/AI, `SELECT ... FOR UPDATE` submit locking, `Idempotency-Key` replay, `ETag`/`If-Match` optimistic locking, batched N+1-free queries, immutable `faculty_audit_logs`, transactional `outbox_events` worker with DLQ, Rust single-instance lock, skeletons, Undo toasts, and `Ctrl+K` Command Palette.
  - **Dashboard, Shuffling, Accessibility & Lab Tooling (`063ef82`):** Added Faculty Overview Dashboard, System/Light/Dark theme + `A11yMenu` (`85%–150%` text scaling synced to Monaco, high contrast, reduced motion), deterministic SHA-256 Fisher–Yates question/option shuffling, AI generator upgrade (up to `20` Qs, test-case count, deduplication context, neutral titles), Tauri window alignment fix, modal focus-trap fix, PowerShell kiosk provisioning/rollback scripts (`-DryRun` validated), Nginx/Caddy/`systemd` templates, and `infra/load_test.py`.
  - **Hardening & Live Docs (`4bf20b5`, `fdf7abc`, `82cb0e7`):** Disabled login autocomplete/suggestions and exam content copy/cut/DevTools outside code/inputs; tightened `infra/judge0.conf`; fixed Faculty URL routing with browser Back/Forward history and tab titles; verified live AI hints via **AiCredits** (`openai/gpt-4o-mini`); authored `README.md`, `CHANGELOG.md`, `docs/ARCHITECTURE.md`, `docs/ADRs.md`, `docs/API_REFERENCE.md`, `docs/RUNBOOKS.md`, and formal `docs/TECHNICAL_REPORT.md`.
- **Deliverable:** Production-hardened, benchmarked, documented repository on GitHub (`~14,845` source LOC, `14/14` Go unit tests passing).
- **Status:** **Completed**

---

## 3. Summary of Verified Results (December 2026)

| Category | Metric / Verification | Result |
| :--- | :--- | :--- |
| **Codebase Scale** | Source lines (Go, TS/TSX, Rust, CSS, SQL, PS1, Python) | **~14,845 lines** |
| **Automated Tests** | `go test -v ./...` (security, CB, bulkhead, shuffle, RFC 9457) | **`14 / 14 PASS`** |
| **Production Builds** | Go binary / `faculty-web/dist` / `client-desktop/dist` / `cargo check` | `21.5 MB` / `1.64 MB` / `15.55 MB` / `0` errors |
| **Multi-Language Sandbox** | C (`50`), C++ (`54`), Java (`62`), JS (`63`), Python 3 (`71`) | **`5 / 5 Accepted`** (`0.004–0.128 s` CPU) |
| **10-User Load Test** | `preview` / `login` / `save` / `code_run` / `submit` (completed `4.01 s`) | **`10/10 OK`, `0` errors** (`p95`: `36.2` / `148.2` / `88.3` / `813.0` / `186.2 ms`) |
| **Live AI Hint Check** | `POST /api/v1/ai/hint` (`openai/gpt-4o-mini` via AiCredits) | **`1/1 HTTP 200 OK`** (`5,444.9 ms` end-to-end) |
| **Kiosk Scripts** | `lab-provision-kiosk.ps1` & `lab-rollback-kiosk.ps1` | `0` parse errors, `-DryRun` passed |

---

## 4. Remaining Weekly Plan (January – April 2027, Alongside Internship)

| Period | Planned Focus | Expected Deliverable |
| :--- | :--- | :--- |
| **Jan 2027 (Weeks 5–8)** | Ubuntu exam server staging, VLAN/firewall setup with college IT, signed/packaged Windows `.msi` installer | Pilot server & 1 locked lab PC ready |
| **Feb 2027 (Weeks 9–12)** | 20–60 volunteer mock exam, Judge0 worker tuning, multi-host load benchmarks, Redis rate limiter (if multi-node) | Campus-scale benchmark report |
| **Mar 2027 (Weeks 13–16)** | Admin UI for `faculty_audit_logs` & `DEAD_LETTER` outbox, CSV/PDF grade export, basic code similarity analysis | Extended analytics & audit console |
| **Apr 2027 (Weeks 17–20)** | Final acceptance testing, faculty feedback fixes, final thesis report, demo video, slides & viva preparation | Final Major Project submission |

---

## 5. Git Commit Evidence Log (December 2026)

> *Note:* Weeks 1–3 design, sandbox bring-up, and MVP implementation were consolidated into the initial Git push (`79db749`); Week 4 hardening, dashboard, docs, and fixes are tracked individually below.

| Date | Commit | Summary |
| :--- | :---: | :--- |
| 2026-12-24 | `79db749` | Initial commit: Tauri client, faculty web, Go API, Judge0 infra |
| 2026-12-24 | `6fbcb76` | Security, backend resilience, UI/UX states, and recovery flows |
| 2026-12-28 | `063ef82` | Theme/a11y controls, dashboard, shuffling, lab scripts, load test |
| 2026-12-29 | `4bf20b5` | Login/copy hardening, Judge0 tuning, and live documentation suite |
| 2026-12-29 | `fdf7abc` | Formal technical project report with live benchmarks |
| 2026-12-29 | `82cb0e7` | Faculty portal URL routing, browser Back/Forward history, and tab titles |

---

## 6. Guide / HOD Review & Sign-Off

**Progress Rating (tick one):** ☐ Satisfactory & Approved &nbsp;&nbsp; ☐ Approved with Minor Suggestions &nbsp;&nbsp; ☐ Needs Revision

**Remarks / Comments:**

___________________________________________________________________________

___________________________________________________________________________

| **Student Signature** | **Project Guide Signature** | **Head of Department (HOD)** |
| :--- | :--- | :--- |
| <br><br>______________________ | <br><br>______________________ | <br><br>______________________ |
| Date: ____ / ____ / 2026 | Date: ____ / ____ / 2026 | Date: ____ / ____ / 2026 |
