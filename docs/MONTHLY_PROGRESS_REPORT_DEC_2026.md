# Monthly Project Progress Report — December 2026

**Project Title:** Design and Implementation of a Secure Desktop Examination System with Sandboxed Code Execution and Controlled AI Assistance  
**Project Duration:** December 2026 – April 2027 *(Phase 1 Completed)*  
**Reporting Period:** December 2026  
**Repository:** https://github.com/ikavvii7/university-exam-platform (`main`, latest commit `82cb0e7`)

---

## Student & Submission Details

| Field | Details |
| :--- | :--- |
| **Student Name** | `[Enter Full Name]` |
| **Roll Number** | `[Enter Roll Number]` |
| **Programme / Department** | `[Enter Programme / Dept., e.g., B.Tech / MCA — Computer Science]` |
| **Project Guide** | `[Enter Guide Name & Designation]` |
| **Internship Period** | January 2027 – July 2027 *(planned parallel schedule in Section 5)* |
| **Submission Date** | December 29, 2026 |

---

## 1. Executive Summary

During **December 2026 (Month 1 / Phase 1)**, the core end-to-end working prototype of the Secure Desktop Examination Platform has been designed, built, hardened, benchmarked, and documented. Rather than remaining at the proposal stage, all primary subsystems are already operational and verified on a local deployment:

- A **locked-down Windows Student Desktop Client** (Tauri v2 + Rust + React/Monaco),
- A **standalone Faculty Web Console** (React/Vite dashboard, Markdown Question Studio, live monitoring, and auto-grading),
- A **production-hardened Go REST API** backed by **PostgreSQL 17** and **Redis 7**,
- **Sandboxed multi-language code execution** via **Judge0 CE 1.13.1** (5 languages verified: C, C++, Java, JavaScript, Python 3),
- A **controlled, audited AI Exam Assistant** supporting both cloud gateways (verified live with `openai/gpt-4o-mini`) and offline local `Ollama`,
- **Lab deployment scripts, load-testing tools, and complete technical documentation**.

Because the core architecture and working MVP are already completed ahead of January, the remaining January–April 2027 milestones (pilot lab testing, packaging/signing, extended analytics, and final thesis) can be executed smoothly on a structured part-time schedule alongside the January–July internship.

---

## 2. Work Completed in December 2026

| Module / Area | Key Work Delivered | Status |
| :--- | :--- | :---: |
| **Infrastructure & Sandboxing** | Containerized PostgreSQL 17, Redis 7 (authenticated), and Judge0 CE 1.13.1 in Docker Compose (all bound to `127.0.0.1`). Configured Judge0 for **cgroup v2** kernels and fixed **OpenJDK 13** heap/metaspace limits. Hardened `judge0.conf` (network, callbacks, batching, and telemetry disabled; tight CPU/wall/file limits). | **Completed** |
| **Backend API (`server-api`)** | Built modular Go (`chi` + `pgxpool` + `go-redis`) API with 11 normalized Postgres tables, `CHECK` constraints, composite indexes, batched N+1-free queries, short exam codes, scheduling windows, server-synced timers, deterministic per-student SHA-256 question/option shuffling, auto-grading (MCQ + hidden coding test cases), and cursor pagination. | **Completed** |
| **Security & Resilience** | Rotating `HttpOnly` cookie sessions for faculty; opaque SHA-256 Bearer tokens + IP/OS-account lock for students; constant-time comparisons; tiered rate limiting; strict CORS & CSP; RFC 9457 Problem Details errors; circuit breakers & concurrency bulkheads for Judge0 and AI; `SELECT ... FOR UPDATE` submit locking; `Idempotency-Key` replay; `ETag`/`If-Match` optimistic locking; immutable `faculty_audit_logs`; transactional `outbox_events` worker with DLQ; graceful shutdown. | **Completed** |
| **Student Desktop Client (`client-desktop`)** | Built Tauri v2 (Rust) + React/TypeScript app with locally bundled Monaco Editor & fonts (zero CDN needed). Implemented single-instance lock (`instance.lock`), Windows account check (`Exam_Kiosk`), pre-exam intent lobby, Coding + MCQ workspace, public test runner, offline autosave queue + local draft recovery, copy/cut/DevTools suppression outside code/inputs, login autocomplete disabled, and **System/Light/Dark theme + Accessibility Menu** (`85%–150%` scaling synced to Monaco, high contrast, relaxed spacing, reduced motion). | **Completed** |
| **Faculty Web Console (`faculty-web`)** | Built standalone web portal with **Overview Dashboard** (aggregate KPIs, search, status filters), **inline Markdown Question Studio** (live preview, formatting toolbar), per-exam allowed languages & shuffle toggles, 5-second live session/audit polling, one-click auto-grader, **Undo toast** question deletion, type-to-confirm exam deletion, `localStorage` draft recovery, URL routing with browser Back/Forward + dynamic tab titles, inline re-auth modal, and `Ctrl+K` Command Palette. | **Completed** |
| **Controlled AI Assistant** | Implemented dual-provider AI engine (`OpenRouter`/OpenAI-compatible gateway + offline `Ollama`). Hints enforce a strict non-solution Markdown mentor prompt, atomic per-exam quota, and question-scoped `ai_audit_logs`. AI question generator supports batches up to `20`, configurable test case counts (`1–10`), existing-question deduplication, and neutral solution-hiding titles/headings. Verified live via **AiCredits** (`openai/gpt-4o-mini`). | **Completed** |
| **Lab Tooling & Documentation** | Delivered Windows PowerShell kiosk provisioning & rollback scripts (`-DryRun` validated), Nginx/Caddy reverse-proxy configs, Linux `systemd` service unit, zero-dependency Python concurrency load-tester (`infra/load_test.py`), `README.md`, `CHANGELOG.md`, `docs/ARCHITECTURE.md` (Mermaid diagrams), `docs/ADRs.md`, `docs/API_REFERENCE.md`, `docs/RUNBOOKS.md`, and formal `docs/TECHNICAL_REPORT.md`. | **Completed** |

---

## 3. Verification & Benchmark Results (December 2026)

All checks below were executed live on the development host (Windows 11 Pro, Intel Core i5-8350U 4C/8T, 15.89 GB RAM, Docker WSL2 cgroup v2):

### 3.1 Build & Automated Test Checks
- **Codebase Scale:** **~14,845 lines** of source code across Go, TypeScript/React, Rust, CSS, SQL, PowerShell, and Python (excluding `node_modules`, `dist`, and `target`).
- **Go Backend:** `go vet` passed; **`14 / 14` unit tests passing** (language filtering, output normalization, deadline enforcement, token hashing, rate limiting, security headers/CORS, RFC 9457 errors, SSRF URL validation, circuit breaker & bulkhead, jitter bounds, deterministic shuffle); compiled binary **`21.5 MB`**.
- **Rust Tauri Shell:** `cargo check` passed with zero errors.
- **Frontends:** Production builds passed cleanly (`faculty-web/dist`: **`1.64 MB`**, `client-desktop/dist`: **`15.55 MB`** including offline Monaco Editor and fonts).
- **PowerShell Scripts:** Syntax-validated (`0` parse errors) and tested with `-DryRun`.

### 3.2 Multi-Language Judge0 Sandbox Verification

| Language | Status | Output | CPU Time | Peak Memory | Wall Time |
| :--- | :---: | :---: | :---: | :---: | :---: |
| C (GCC 9.2.0) | `Accepted` | `11` | `0.004 s` | `3,184 KB` | `1,283.8 ms` |
| C++ (GCC 9.2.0) | `Accepted` | `11` | `0.006 s` | `3,204 KB` | `1,263.6 ms` |
| Java (OpenJDK 13.0.1) | `Accepted` | `11` | `0.128 s` | `35,836 KB` | `1,186.6 ms` |
| JavaScript (Node 12.14.0) | `Accepted` | `11` | `0.083 s` | `29,912 KB` | `907.7 ms` |
| Python 3 (3.8.1) | `Accepted` | `11` | `0.024 s` | `7,824 KB` | `539.6 ms` |

### 3.3 Live Concurrency & AI Hint Benchmark (`infra/load_test.py`)
10 concurrent virtual students (ramped over `3 s`, completed in `4.01 s`, **`10/10` success, `0` errors, `0` `429` responses**) + 1 live AI hint call via `openai/gpt-4o-mini` (`aicredits.in`):

| Endpoint | Requests | OK | Errors | p50 (ms) | p95 (ms) | Max (ms) |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: |
| `POST /exam/preview` | 10 | 10 | 0 | `9.0` | `36.2` | `49.2` |
| `POST /login` | 10 | 10 | 0 | `53.4` | `148.2` | `176.9` |
| `POST /answers/save` | 10 | 10 | 0 | `10.8` | `88.3` | `148.6` |
| `POST /code/run` (Judge0) | 10 | 10 | 0 | `517.0` | `813.0` | `877.7` |
| `POST /exam/submit` | 10 | 10 | 0 | `122.7` | `186.2` | `186.8` |
| `POST /ai/hint` (`gpt-4o-mini`) | 1 | 1 | 0 | `5,444.9` | `5,444.9` | `5,444.9` |

---

## 4. Key Technical Challenges Solved in December

1. **Judge0 Sandbox Failure on cgroup v2:** Fixed `rb_sysopen - /box/script.py` errors by switching `isolate` to per-process `RLIMIT_AS` time/memory limits compatible with modern Linux kernels.
2. **Java Virtual Memory Crash:** Resolved OpenJDK 13 heap/metaspace initialization failures inside the sandbox by tuning `MEMORY_LIMIT` and JVM flags (`infra/judge0-java-fix.sql`).
3. **AI Cross-Question Context Leakage:** Prevented prior problem hints from leaking into new questions by scoping conversation history strictly by `(session_id, question_id)`.
4. **Desktop Window Alignment & Modal Focus Bugs:** Resolved Tauri fullscreen tearing on Windows and React focus stealing inside form modals so typing and display work smoothly across monitor sizes.
5. **Wrong Answer Badge Bug & Faculty URL Routing:** Fixed stdout-mismatch test badges showing `Accepted`, and added full `pushState`/`popstate` browser history synchronization for Dashboard, exams, tabs, and filters.

---

## 5. Remaining Project Plan (January – April 2027, Alongside Internship)

Because Phase 1 (core platform & working MVP) is finished in December, the remaining tasks are focused on deployment, scale testing, polish, and final reporting:

| Month | Planned Milestones | Expected Outcome |
| :--- | :--- | :--- |
| **January 2027** | Set up central Ubuntu lab server / staging VM; coordinate VLAN/firewall rules & `Exam_Kiosk` test PC with college IT; package signed/production `.msi` installer. | Staging server & pilot PC ready. |
| **February 2027** | Conduct pilot mock exam with 20–60 volunteers using `infra/load_test.py` and real lab machines; tune Judge0 worker count & Redis-backed distributed rate limiting (if multi-replica). | Multi-host concurrency benchmark data. |
| **March 2027** | Add optional webhook HMAC dispatch & admin UI for `faculty_audit_logs` / `DEAD_LETTER` outbox; add post-exam export (CSV/PDF grades) and basic similarity/plagiarism report. | Production-ready analytics & audit UI. |
| **April 2027** | Run full final acceptance test; incorporate faculty feedback; finalize capstone thesis/report, presentation deck, demo video, and viva defense. | Final project submission complete. |

---

## 6. Evidence: December 2026 Git Commit Log

| Date | Commit | Summary |
| :--- | :---: | :--- |
| 2026-12-24 | `79db749` | Initial platform: Tauri client, faculty web, Go API, Judge0 infra |
| 2026-12-24 | `6fbcb76` | Security, backend resilience, UI/UX states, and recovery flows |
| 2026-12-28 | `063ef82` | Theme/accessibility controls, dashboard, shuffling, lab scripts, load test |
| 2026-12-29 | `4bf20b5` | Login/copy hardening, Judge0 tuning, and live documentation suite |
| 2026-12-29 | `fdf7abc` | Formal technical project report with live benchmark evaluation |
| 2026-12-29 | `82cb0e7` | Faculty portal URL routing, browser Back/Forward history, and tab titles |

---

## 7. Guide / HOD Review & Sign-Off

**Progress Rating (tick one):** ☐ Satisfactory & Approved &nbsp;&nbsp; ☐ Approved with Minor Suggestions &nbsp;&nbsp; ☐ Needs Revision

**Remarks / Comments:**

___________________________________________________________________________

___________________________________________________________________________

| **Student Signature** | **Project Guide Signature** | **Head of Department (HOD)** |
| :--- | :--- | :--- |
| <br><br>______________________ | <br><br>______________________ | <br><br>______________________ |
| Date: ____ / ____ / 2026 | Date: ____ / ____ / 2026 | Date: ____ / ____ / 2026 |
