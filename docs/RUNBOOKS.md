# Operations Runbooks & Threat Model

> **Documentation Audience:** On-call engineers, lab proctors, and college IT administrators.

---

## 1. Failure Runbooks

### Runbook A: `/health/ready` reports `judge0: "open"` or `502 judge0_unavailable`
- **Symptoms:** Students get `"Execution engine temporarily unavailable"` or `"Judge0 execution engine unavailable"`.
- **Diagnose:**
  ```bash
  docker ps --filter name=judge0
  docker logs --tail 80 judge0_server
  docker logs --tail 80 infra-judge0-workers-1
  curl -s -X POST "http://127.0.0.1:2358/submissions?base64_encoded=false&wait=true" \
    -H "Content-Type: application/json" -d '{"source_code":"print(1)","language_id":71}'
  ```
- **Common Causes & Fixes:**
  - `No such file or directory @ rb_sysopen - /box/script.py`: Host uses **cgroup v2**. Confirm `ENABLE_PER_PROCESS_AND_THREAD_TIME_LIMIT=true` and `ENABLE_PER_PROCESS_AND_THREAD_MEMORY_LIMIT=true` in `infra/judge0.conf`, leave `ALLOW_ENABLE_*` blank, then `docker compose restart judge0-server judge0-workers`.
  - Java `Could not reserve enough space for ... object heap`: Apply `docker exec -i infra-judge0-db-1 psql -U judge0 -d judge0 < infra/judge0-java-fix.sql` and confirm `MEMORY_LIMIT=1024000` in `infra/judge0.conf`.
  - Slow queue during burst: Scale workers (`docker compose up -d --scale judge0-workers=6`). Circuit breaker closes automatically 20 s after a successful probe.

### Runbook B: AI Hint Outage / `ai: "open"` / Slow Queue
- **Symptoms:** Students see `"AI assistant temporarily unavailable"` or timeouts (code editing, Judge0, autosave, and submit continue normally!).
- **Diagnose:**
  - OpenRouter: Check API server JSON logs (`journalctl -u exam-api -n 100 | grep openrouter`) for `401`/`402` (out of credit)/`429` (rate limited).
  - Ollama: `curl http://127.0.0.1:11434/api/tags` and `nvidia-smi` (verify VRAM isn't full and `OLLAMA_KEEP_ALIVE=-1` is active).
- **Mitigate:**
  - OpenRouter: Top up credit / switch `OPENROUTER_MODEL` to a faster paid model and `sudo systemctl restart exam-api`.
  - Ollama: Switch to `qwen2.5-coder:3b` or lower `max_ai_prompts` in Faculty **Settings**.

### Runbook C: Student PC Crashes Mid-Exam / Stuck on Old Terminal
- **Symptoms:** Candidate sees `"This roll number has an active session locked to another terminal."`
- **Mitigate:** Move the candidate to a spare PC → in **Faculty Console → Submissions**, locate their roll number and click **Reset** (calls `DELETE /api/v1/sessions/{id}` and logs `session.unlock` in `faculty_audit_logs`). Note: if the old PC is still reachable, inspect their latest autosaved code via **View** first!

### Runbook D: Inspecting `DEAD_LETTER` Outbox Events & Audit Trail
```sql
-- Check dead-lettered events
SELECT id, event_type, aggregate_id, attempts, last_error, created_at
FROM outbox_events
WHERE status = 'DEAD_LETTER'
ORDER BY id DESC LIMIT 50;

-- Check recent faculty mutations
SELECT id, actor, action, target_type, target_id, client_ip, created_at
FROM faculty_audit_logs
ORDER BY id DESC LIMIT 50;
```

### Runbook E: Backup & Restore PostgreSQL
```bash
# Backup (run right after every exam)
docker exec exam_postgres pg_dump -U exam_admin exam_platform > backup_$(date +%F_%H%M).sql

# Restore into a fresh DB
docker exec -i exam_postgres psql -U exam_admin -d exam_platform < backup_YYYY-MM-DD_HHMM.sql
```

### Runbook F: High Latency / DB Pool Exhaustion
- **Diagnose:**
  ```sql
  SELECT state, count(*) FROM pg_stat_activity WHERE datname = 'exam_platform' GROUP BY state;
  ```
- **Mitigate:** `server-api` caps `pgxpool` at `25` connections (`MinConns=2`, idle timeout `5m`). Check for long-running queries in `pg_stat_activity` (`now() - query_start > interval '5 seconds'`). Never point external BI/reporting queries at the live exam DB during an exam window.

---

## 2. Security & Threat Model

| Asset / Data | Classification | Storage & Transit Protection |
| :--- | :--- | :--- |
| `FACULTY_API_KEY`, `OPENROUTER_API_KEY`, DB/Redis passwords | Secret | Env files only (`chmod 600`), never logged, never committed; `FACULTY_API_KEY` compared via `subtle.ConstantTimeCompare`. |
| Faculty access/refresh tokens | Secret | `HttpOnly`, `SameSite=Lax` (`Secure` behind TLS); stored only as SHA-256 hashes in `faculty_sessions`. |
| Student `session_token` | Secret | Returned once on login, kept in React memory only (never `localStorage`); stored as SHA-256 hash in `exam_sessions`. |
| Student code, MCQ answers, AI prompts | Exam PII / Integrity | Stored in Postgres; AI prompts send **no roll number or name** to external AI providers. |
| Hidden test cases & MCQ `is_correct` | Integrity-critical | Filtered out server-side before returning student payloads; never sent to `client-desktop`. |

**Primary Controls Enforced:**
1. **Desktop lockdown:** `Exam_Kiosk` OS account check for graded exams, single-instance lock (`instance.lock`), copy/cut disabled outside Monaco/`input`/`textarea`, `F12`/`Ctrl+Shift+I`/`Ctrl+P`/`Ctrl+U` blocked, login autocomplete disabled, strict Tauri CSP (`connect-src` allowlist).
2. **Network isolation:** Postgres, Redis, Judge0, and Ollama bound to `127.0.0.1`; student PCs restricted to Exam Server IP:port via Windows Firewall (`lab-provision-kiosk.ps1`) + lab VLAN ACLs.
3. **Sandbox hardening:** Judge0 runs with `ENABLE_NETWORK=false`, `ALLOW_ENABLE_NETWORK=false`, `ENABLE_COMPILER_OPTIONS=false`, `ENABLE_COMMAND_LINE_ARGUMENTS=false`, `ENABLE_CALLBACKS=false`, `ENABLE_BATCHED_SUBMISSIONS=false`, `ENABLE_ADDITIONAL_FILES=false`, tight CPU/wall/file/process limits.
4. **API hardening:** Tiered per-IP rate limiting, strict JSON/code/stdin payload caps, `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`, `Content-Security-Policy: default-src 'none'`, credentialed CORS allowlist, immutable `faculty_audit_logs`.
