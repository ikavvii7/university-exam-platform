#!/usr/bin/env python3
"""
Zero-dependency concurrency load-test benchmark for University Assessment Platform.

Simulates N concurrent candidates running through:
  preview -> login -> save answers -> Judge0 code run -> (optional AI hint) -> submit

Note on per-IP rate limiting:
  server-api enforces per-IP fixed-window limits (20/min auth, 30/min code, 15/min AI).
  When running all virtual students from a single host, pass --ramp-seconds to stagger
  requests across a realistic exam start, or expect HTTP 429 responses when testing
  deliberately above the single-IP threshold.

Example:
  python infra/load_test.py --base-url http://127.0.0.1:8080 --exam-code WR8-5C7 --users 10 --ramp-seconds 30
  python infra/load_test.py --base-url http://192.168.10.5:8080 --exam-code DEMO --users 25 --with-ai
"""
import argparse
import concurrent.futures
import json
import math
import statistics
import sys
import threading
import time
import urllib.error
import urllib.request
from collections import Counter, defaultdict

_lock = threading.Lock()
_latencies = defaultdict(list)
_statuses = defaultdict(Counter)
_errors = defaultdict(list)


def percentile(values, p):
    if not values:
        return 0.0
    s = sorted(values)
    k = (len(s) - 1) * (p / 100.0)
    f = math.floor(k)
    c = math.ceil(k)
    if f == c:
        return s[int(k)]
    return s[f] + (s[c] - s[f]) * (k - f)


def record(op, elapsed_ms, status, err=None):
    with _lock:
        _latencies[op].append(elapsed_ms)
        _statuses[op][status] += 1
        if err and len(_errors[op]) < 5:
            _errors[op].append(err)


def post_json(url, payload, token=None, extra_headers=None, timeout=60):
    data = json.dumps(payload).encode("utf-8")
    headers = {"Content-Type": "application/json"}
    if token:
        headers["Authorization"] = f"Bearer {token}"
    if extra_headers:
        headers.update(extra_headers)
    req = urllib.request.Request(url, data=data, headers=headers, method="POST")
    t0 = time.perf_counter()
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            body = resp.read().decode("utf-8", errors="replace")
            elapsed_ms = (time.perf_counter() - t0) * 1000.0
            return resp.status, body, elapsed_ms, None
    except urllib.error.HTTPError as e:
        body = e.read().decode("utf-8", errors="replace")
        elapsed_ms = (time.perf_counter() - t0) * 1000.0
        return e.code, body, elapsed_ms, body[:160]
    except Exception as e:
        elapsed_ms = (time.perf_counter() - t0) * 1000.0
        return 0, "", elapsed_ms, str(e)[:160]


def simulate_student(idx, args, run_tag):
    if args.ramp_seconds > 0 and args.users > 1:
        delay = (idx / max(args.users - 1, 1)) * args.ramp_seconds
        time.sleep(delay)

    api = args.base_url.rstrip("/") + "/api/v1"
    roll = f"LOAD-{run_tag}-{idx:03d}"

    # 1. Pre-exam preview
    code, _, ms, err = post_json(
        f"{api}/exam/preview",
        {"exam_id": args.exam_code, "roll_number": roll, "windows_user": args.windows_user},
        timeout=15,
    )
    record("preview", ms, code, err if code != 200 else None)
    if code != 200:
        return False

    # 2. Login / start session
    code, body, ms, err = post_json(
        f"{api}/login",
        {"exam_id": args.exam_code, "roll_number": roll, "windows_user": args.windows_user},
        timeout=20,
    )
    record("login", ms, code, err if code != 200 else None)
    if code != 200:
        return False

    login_data = json.loads(body)
    session_id = login_data["session_id"]
    token = login_data.get("session_token", "")
    questions = login_data.get("questions") or []
    first_qid = questions[0]["id"] if questions else ""
    sample_code = 'print("ok")\n'

    # 3. Autosave answers
    answers = {first_qid: {"code": sample_code, "language_id": args.language_id}} if first_qid else {}
    code, _, ms, err = post_json(
        f"{api}/answers/save",
        {"session_id": session_id, "answers": answers},
        token=token,
        timeout=15,
    )
    record("save", ms, code, err if code != 200 else None)

    # 4. Judge0 sandbox run
    if not args.skip_code:
        code, _, ms, err = post_json(
            f"{api}/code/run",
            {
                "session_id": session_id,
                "source_code": sample_code,
                "language_id": args.language_id,
                "stdin": "",
            },
            token=token,
            timeout=45,
        )
        record("code_run", ms, code, err if code != 200 else None)

    # 5. Optional AI hint (Ollama / OpenRouter)
    if args.with_ai:
        code, _, ms, err = post_json(
            f"{api}/ai/hint",
            {
                "session_id": session_id,
                "question_id": first_qid,
                "prompt": "Give one brief hint on how to read standard input.",
                "code": sample_code,
            },
            token=token,
            timeout=60,
        )
        record("ai_hint", ms, code, err if code != 200 else None)

    # 6. Submit exam (idempotent)
    if not args.no_submit:
        idem_key = f"load-{run_tag}-{idx:03d}"
        code, _, ms, err = post_json(
            f"{api}/exam/submit",
            {"session_id": session_id, "answers": answers},
            token=token,
            extra_headers={"Idempotency-Key": idem_key},
            timeout=20,
        )
        record("submit", ms, code, err if code != 200 else None)

    return True


def main():
    parser = argparse.ArgumentParser(description="Benchmark University Assessment Platform concurrency.")
    parser.add_argument("--base-url", default="http://127.0.0.1:8080", help="API base URL (without /api/v1)")
    parser.add_argument("--exam-code", required=True, help="Short exam code (use a PRACTICE exam for testing)")
    parser.add_argument("--windows-user", default="Exam_Kiosk", help="Windows account reported by client")
    parser.add_argument("--users", type=int, default=10, help="Number of concurrent virtual students")
    parser.add_argument("--ramp-seconds", type=float, default=0.0, help="Stagger window across all users (seconds)")
    parser.add_argument("--language-id", type=int, default=71, help="Judge0 language ID (default 71 = Python 3)")
    parser.add_argument("--skip-code", action="store_true", help="Skip Judge0 code execution step")
    parser.add_argument("--with-ai", action="store_true", help="Include an AI hint request per user")
    parser.add_argument("--no-submit", action="store_true", help="Leave sessions IN_PROGRESS instead of submitting")
    parser.add_argument("--json-out", default="", help="Optional path to write raw benchmark summary JSON")
    args = parser.parse_args()

    run_tag = time.strftime("%H%M%S")
    print(f"Starting load test: {args.users} users | exam={args.exam_code} | target={args.base_url} | ramp={args.ramp_seconds}s | with_ai={args.with_ai}")
    t_start = time.perf_counter()

    ok_students = 0
    with concurrent.futures.ThreadPoolExecutor(max_workers=max(1, args.users)) as pool:
        futs = [pool.submit(simulate_student, i, args, run_tag) for i in range(args.users)]
        for f in concurrent.futures.as_completed(futs):
            if f.result():
                ok_students += 1

    total_s = time.perf_counter() - t_start
    print(f"\nCompleted in {total_s:.2f}s — {ok_students}/{args.users} students reached post-login flow.\n")

    header = f"{'Endpoint':<12} {'Count':>6} {'OK':>5} {'429':>5} {'Err':>5} {'p50 ms':>9} {'p95 ms':>9} {'p99 ms':>9} {'max ms':>9}"
    print(header)
    print("-" * len(header))

    summary = {"target": args.base_url, "exam_code": args.exam_code, "users": args.users, "duration_s": round(total_s, 3), "endpoints": {}}
    any_server_err = False
    for op in ("preview", "login", "save", "code_run", "ai_hint", "submit"):
        vals = _latencies.get(op)
        if not vals:
            continue
        cnt = _statuses[op]
        ok = cnt.get(200, 0)
        rl = cnt.get(429, 0)
        err_cnt = len(vals) - ok - rl
        if any(code >= 500 or code == 0 for code in cnt):
            any_server_err = True
        p50 = percentile(vals, 50)
        p95 = percentile(vals, 95)
        p99 = percentile(vals, 99)
        mx = max(vals)
        avg = statistics.mean(vals)
        print(f"{op:<12} {len(vals):>6} {ok:>5} {rl:>5} {err_cnt:>5} {p50:>9.1f} {p95:>9.1f} {p99:>9.1f} {mx:>9.1f}")
        summary["endpoints"][op] = {
            "count": len(vals),
            "statuses": dict(cnt),
            "avg_ms": round(avg, 2),
            "p50_ms": round(p50, 2),
            "p95_ms": round(p95, 2),
            "p99_ms": round(p99, 2),
            "max_ms": round(mx, 2),
        }
        if _errors[op]:
            print(f"  sample error: {_errors[op][0]}")

    if args.json_out:
        with open(args.json_out, "w", encoding="utf-8") as fh:
            json.dump(summary, fh, indent=2)
        print(f"\nSaved JSON summary to {args.json_out}")

    print("\nCleanup tip: delete LOAD-" + run_tag + "-* test sessions from Faculty Console or Postgres after benchmarking.")
    sys.exit(1 if any_server_err else 0)


if __name__ == "__main__":
    main()
