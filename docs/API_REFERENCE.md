# API & Event Reference

> **Documentation Audience:** API consumers, frontend developers, and integration/load-test authors. All routes, headers, limits, and error codes are verified against `server-api/cmd/api/main.go`.

**Base URL:** `http://<host>:8080/api/v1`  
**Max request body:** `1 MiB` (`answers_json`: `256 KiB`, `source_code` / `stdin`: `64 KiB`, `prompt`: `4000` chars).  
**Request Correlation:** Every response returns `X-Request-ID` (echoed if caller supplies a valid <=64 char header, else generated).

---

## 1. Health & Probes (Unauthenticated)

| Method & Path | Purpose | Response |
| :--- | :--- | :--- |
| `GET /health/live` *(aliases: `/health`, `/healthz`)* | Process liveness probe | `200 {"status":"ok"}` |
| `GET /health/ready` *(alias: `/ready`)* | Checks Postgres, Redis (`ok`/`degraded`), and circuit breaker states | `200` or `503 {"status":"ready","db":"ok","redis":"ok","breakers":{"judge0":"closed","ai":"closed"}}` |

---

## 2. Student Endpoints

All post-login endpoints require `Authorization: Bearer <session_token>` matching the session bound to the caller's IP.

| Method & Path | Rate Limit (per IP) | Key Headers | Notes |
| :--- | :--- | :--- | :--- |
| `POST /api/v1/exam/preview` | `20 / min` | — | Resolves UUID or short code (`K7M-4P2` / `k7m4p2`). Does **not** start the timer. |
| `POST /api/v1/login` | `20 / min` | — | Starts/resumes session, binds IP & token hash, returns shuffled questions & `ai_history`. |
| `POST /api/v1/answers/save` | — | `Authorization`, optional `If-Match: "<version>"` | Increments `version`, returns `ETag`. Returns `412` on version mismatch. |
| `POST /api/v1/exam/submit` | — | `Authorization`, optional `Idempotency-Key` | Row-locked (`FOR UPDATE`), enqueues `exam.submitted` outbox event, auto-grades MCQs. |
| `POST /api/v1/code/run` | `30 / min` | `Authorization` | Proxies single execution to Judge0 (`enable_network: false`). Guarded by Judge0 bulkhead + CB. |
| `POST /api/v1/code/run-tests` | `30 / min` | `Authorization` | Runs candidate code against public (`is_hidden=false`) test cases only. |
| `POST /api/v1/ai/hint` | `15 / min` | `Authorization` | Atomic quota check (`ai_prompts_used < max_ai_prompts`), question-scoped history, audited. |

### Example: `POST /api/v1/exam/submit`
```json
// Request (with header: Idempotency-Key: submit-<session-id>-1735450000)
{
  "session_id": "52adde9b-7286-40fc-bd8a-20028370296f",
  "answers": {
    "<question-uuid>": { "code": "print(int(a)+int(b))", "language_id": 71 }
  }
}

// Response 200 (replay includes header X-Idempotent-Replay: true)
{
  "status": "SUBMITTED",
  "submitted_at": "2026-12-29T05:10:00Z"
}
```

---

## 3. Faculty Endpoints

Auth: `HttpOnly` cookie `uep_faculty_access` issued by `/faculty/auth/login` (auto-rotated via `/faculty/auth/refresh`), **or** `X-Faculty-Key: <FACULTY_API_KEY>` header for CLI/automation.

| Method & Path | Rate Limit / Notes |
| :--- | :--- |
| `POST /api/v1/faculty/auth/login` | `20 / min`. Body: `{"access_key":"..."}`. Sets `HttpOnly` access (15m) & refresh (24h) cookies. |
| `POST /api/v1/faculty/auth/refresh` | Rotates access & refresh token hashes atomically. |
| `POST /api/v1/faculty/auth/logout` | Revokes tokens in `faculty_sessions` and clears cookies. |
| `GET /api/v1/faculty/auth/check` | Returns `200 {"authorized":true}` if authenticated. |
| `GET /api/v1/faculty/exams` | Grouped CTE aggregates, hard `LIMIT 200`. |
| `POST /api/v1/faculty/exams` | Optional `Idempotency-Key`. Defaults `shuffle_questions`/`shuffle_options` to `true`. |
| `PUT /api/v1/faculty/exams/{examID}` | Updates metadata, schedule, allowed languages, shuffle flags. Audited (`exam.update`). |
| `DELETE /api/v1/faculty/exams/{examID}` | Cascades questions, sessions, results, and audit logs. Audited (`exam.delete`). |
| `GET /api/v1/faculty/exams/{examID}/questions` | Batched query (3 queries total). Includes `is_correct` & hidden test cases. |
| `POST /api/v1/faculty/exams/{examID}/questions` | Atomic tx creating question + options/test cases. Audited. |
| `PUT /api/v1/questions/{questionID}` | Atomic tx updating question + replacing child rows. Audited. |
| `DELETE /api/v1/questions/{questionID}` | Deletes question. Audited (`question.delete`). |
| `POST /api/v1/faculty/ai/generate-questions` | Body: `{exam_id?, topic, type, difficulty, count (1..20), test_cases_count (1..10), default_language_id}`. Aware of up to 50 existing questions in `exam_id`. Enforces neutral titles/headings. |
| `GET /api/v1/faculty/exams/{examID}/sessions` | `?limit=50&offset=0` (max `limit=200`). Returns `{items, total, limit, offset}`. |
| `DELETE /api/v1/sessions/{sessionID}` | Resets/unlocks a candidate session so they can move to a spare PC. Audited. |
| `POST /api/v1/sessions/{sessionID}/grade` | Evaluates MCQs + all coding test cases, commits results/score/audit/outbox atomically. |
| `GET /api/v1/faculty/exams/{examID}/audit-logs` | Supports `?q=`, `?limit=&offset=`, and keyset cursor `?cursor=<id>` returning `next_cursor`. |

---

## 4. RFC 9457 Error Contract & Catalog

Hardened handlers return `Content-Type: application/problem+json` (some legacy validation paths still return plain-text HTTP errors; frontend `parseError` handles both):

```json
{
  "type": "about:blank",
  "title": "Conflict",
  "status": 409,
  "detail": "This assessment has already been submitted",
  "code": "already_submitted",
  "request_id": "a1b2c3d4e5f60718"
}
```

| HTTP | `code` | Retryable | Resolution |
| :--- | :--- | :--- | :--- |
| `400` | `invalid_cursor`, `invalid_if_match`, `invalid_idempotency_key`, `missing_topic`, `invalid_body` | No | Fix request parameter/header format. |
| `401` | *(auth middleware)* | Only after refresh | Re-login or refresh faculty cookie / supply valid student Bearer token. |
| `403` | *(schedule / kiosk / expired)* | No | Confirm exam is `PUBLISHED`/`OPEN`, deadline not passed, and `windows_user == KIOSK_USER` for graded exams. |
| `409` | `already_submitted`, `exam_create_conflict`, `exam_update_conflict` | No | Session already locked or exam `code` already exists. |
| `412` | `version_conflict` | Reload first | Re-fetch latest `version` before retrying `If-Match` save. |
| `429` | `rate_limit_exceeded`, `judge0_busy` | Yes (after `Retry-After`) | Back off; rate limit returns `Retry-After: 60`. |
| `502` | `judge0_unavailable`, `ai_generation_failed` | Yes (backoff) | Check Judge0/AI provider health and logs using `request_id`. |
| `503` | `judge0_circuit_open` | Yes (after 20–25s) | Upstream breaker tripped; inspect `/health/ready` and upstream service. |

---

## 5. Transactional Outbox Events (`outbox_events`)

Events are written inside the same database transaction as the state change (at-least-once delivery semantics, ordered per `id`, retried with exponential backoff up to 5 attempts before moving to `DEAD_LETTER`).

| `event_type` | `aggregate_id` | Payload |
| :--- | :--- | :--- |
| `exam.submitted` | `session_id` | `{"session_id":"...","exam_id":"...","submitted_at":"..."}` |
| `session.graded` | `session_id` | `{"session_id":"...","exam_id":"...","score":42.5,"max_score":50}` |
