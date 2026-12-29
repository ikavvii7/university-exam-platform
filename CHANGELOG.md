# Changelog

All notable changes to this project are documented in this file using [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) conventions.

## [Unreleased]

### Added
- Live documentation suite: `README.md`, `docs/ARCHITECTURE.md` (with Mermaid diagrams), `docs/ADRs.md`, `docs/API_REFERENCE.md`, `docs/RUNBOOKS.md`, and `CHANGELOG.md`.
- Production environment template `server-api/.env.production.example`.

### Security & Changed
- Disabled browser/WebView2 autocomplete, autocorrect, and spellcheck on all student and faculty sign-in / re-auth inputs; cleared `sessionStorage` exam code and roll number on exam exit.
- Disabled text selection, `copy`, and `cut` globally in `client-desktop` except inside `.monaco-editor`, `input`, and `textarea`; blocked `F12`, `Ctrl+Shift+I/J/C`, `Ctrl+P`, and `Ctrl+U` during exams.
- Hardened `infra/judge0.conf`: disabled telemetry, submission deletion, batched submissions, callbacks (SSRF), and additional files; tightened `CPU_TIME_LIMIT=3`, `WALL_TIME_LIMIT=6`, `MAX_QUEUE_SIZE=120`, `MAX_PROCESSES_AND_OR_THREADS=60`, `MAX_FILE_SIZE=1024`, and `RAILS_ENV=production`.

## [0.3.0] — 2026-12-28 (`063ef82`)

### Added
- **Faculty Overview Dashboard** as default landing view with aggregate KPIs, search, status filters, and quick actions (`Open`, `Results`, `Audit`).
- **System / Light / Dark Theme** and **Accessibility Menu (`A11yMenu`)** in both apps (text size `85%–150%` synced to Monaco Editor, High Contrast, Comfortable Reading Spacing, Reduce Motion).
- **Per-student deterministic shuffling** (`shuffle_questions`, `shuffle_options`, default `true`) via SHA-256–seeded Fisher–Yates.
- **Lab deployment suite** in `infra/`: `lab-provision-kiosk.ps1`, `lab-rollback-kiosk.ps1`, `Caddyfile.example`, `nginx.conf.example`, `exam-api.service.example`, `LAB_DEPLOYMENT.md`, and `load_test.py`.

### Changed
- AI Question Generator raised max batch size from `5` to `20`, added `test_cases_count` (`1–10`), added existing-question awareness via `exam_id`, hid language/test-case fields when `type === "MCQ"`, and enforced neutral problem titles/headings.
- `client-desktop/src/api.ts` now reads `VITE_API_BASE` for non-localhost deployments.

### Fixed
- **Tauri window alignment bug:** Switched `tauri.conf.json` to `maximized: true, fullscreen: false, resizable: true` and guarded `lib.rs` size/position restoration when fullscreen/maximized.
- **Modal focus-stealing bug:** Stored `onClose` in a ref inside `Modal.tsx` and ran focus trap strictly on mount/unmount, prioritizing the first form input inside `.modal-body`.

## [0.2.0] — 2026-12-24 (`6fbcb76`)

### Added
- Backend resilience primitives: RFC 9457 Problem Details (`application/problem+json`), circuit breakers & bulkheads for Judge0 and AI, exponential backoff with jitter, startup upstream URL validation, bounded Postgres/Redis pools, `/health/live` & `/health/ready` probes, immutable `faculty_audit_logs`, and transactional `outbox_events` background worker with `DEAD_LETTER` state.
- Optimistic locking (`exam_sessions.version` + `ETag`/`If-Match`), pessimistic `SELECT ... FOR UPDATE` on submit, and `Idempotency-Key` support on `POST /faculty/exams`.
- Frontend UX recovery: `CommandPalette` (`Ctrl+K`/`⌘K`), Undo toast for question deletion, type-to-confirm modal for exam deletion, URL query sync, `localStorage` draft persistence, inline re-auth modal on `401`, skeletons, `ErrorBoundary`, and ARIA/keyboard navigation.
- Rust single-instance lock (`instance.lock`) and window state persistence.

### Changed
- Eliminated N+1 queries in `loadQuestionsForStudent` / `loadQuestionsForFaculty` via batched `ANY($1::uuid[])` queries; replaced correlated subqueries in `handleFacultyListExams` with grouped CTEs + `LIMIT 200`.

### Security
- Faculty rotating `HttpOnly` cookie sessions (`faculty_sessions`); student opaque Bearer tokens (`session_token_hash`) compared with `subtle.ConstantTimeCompare`.
- Tiered per-IP rate limiting, strict security headers, and credentialed CORS allowlist.

## [0.1.0] — Initial Platform (`79db749`)

### Added
- Separated `client-desktop` (Tauri v2 + Monaco) and `faculty-web` (Vite React SPA).
- Short human-friendly exam codes (`exams.code`), scheduling windows, server-synced timers, pre-exam intent lobby, Coding + MCQ authoring with inline Markdown Studio + live preview, per-exam `allowed_language_ids`, question-scoped AI hints (OpenRouter / Ollama), Judge0 cgroup v2 & OpenJDK 13 fixes, and auto-grading.
