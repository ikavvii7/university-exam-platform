# University Lab Deployment Runbook

Files included in `infra/`:
- `docker-compose.yml` — Postgres 17, Redis 7, Judge0 CE 1.13.1 (all bound to `127.0.0.1`).
- `judge0.conf` & `judge0-java-fix.sql` — cgroup v2 sandbox settings + OpenJDK 13 memory flags.
- `Caddyfile.example` / `nginx.conf.example` — Reverse proxy serving `faculty-web/dist` and `/api/` → `127.0.0.1:8080`.
- `exam-api.service.example` — Linux `systemd` service unit for `server-api`.
- `lab-provision-kiosk.ps1` — Elevated Windows script creating `Exam_Kiosk`, scoping firewall rules, and locking Task Manager/Run policies.
- `lab-rollback-kiosk.ps1` — Reverts all kiosk lockdown changes cleanly after exams.
- `load_test.py` — Zero-dependency Python concurrency benchmark (`preview -> login -> save -> code_run -> [ai_hint] -> submit`, reports p50/p95/p99/max latencies).

## 1. Exam Server Quickstart (Ubuntu 22.04/24.04)

```bash
# 1. Start DB, Redis, and Judge0
cd infra
docker compose up -d
# Apply Java memory fix once after judge0-db initializes:
docker exec -i infra-judge0-db-1 psql -U judge0 -d judge0 < judge0-java-fix.sql
docker compose up -d --scale judge0-workers=4
docker compose restart judge0-server judge0-workers

# 2. Build Go API
cd ../server-api
go build -o /usr/local/bin/exam-api ./cmd/api

# 3. Install systemd unit (after populating server-api/.env with strong secrets)
sudo cp ../infra/exam-api.service.example /etc/systemd/system/exam-api.service
sudo systemctl daemon-reload && sudo systemctl enable --now exam-api

# 4. Verify readiness
curl http://127.0.0.1:8080/health/ready
```

## 2. Build Frontends for LAN Server IP

Replace `192.168.10.5` with your Exam Server's static LAN IP (or HTTPS hostname).

```powershell
# Faculty Web Console
cd faculty-web
$env:VITE_API_BASE = "http://192.168.10.5:8080/api/v1"
npm.cmd run build
# Copy faculty-web/dist/ to /opt/university-exam-platform/faculty-web/dist/

# Student Desktop Client (also update connect-src in client-desktop/src-tauri/tauri.conf.json!)
cd ../client-desktop
$env:VITE_API_BASE = "http://192.168.10.5:8080/api/v1"
npm.cmd run tauri build
```

## 3. Provision Student Lab PCs (Run as Administrator)

```powershell
# Dry run first
.\infra\lab-provision-kiosk.ps1 -ExamServerIP "192.168.10.5" -DryRun

# Apply lockdown
.\infra\lab-provision-kiosk.ps1 -ExamServerIP "192.168.10.5" -ExamServerPort 8080
```

> **Note:** Pair the Windows Firewall rules with lab switch/VLAN ACLs allowing outbound traffic **only** to `192.168.10.5:8080` so all non-exam internet traffic is strictly blocked at the network layer.

## 4. Rollback After Exams

```powershell
.\infra\lab-rollback-kiosk.ps1
```

## 5. Post-Exam Database Backup

```bash
docker exec exam_postgres pg_dump -U exam_admin exam_platform > backup_$(date +%F_%H%M).sql
```
