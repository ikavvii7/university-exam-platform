package main

import (
	"context"
	"crypto/rand"
	"log/slog"
	"math/big"

	"github.com/jackc/pgx/v5/pgxpool"
)

const examCodeAlphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"

func generateExamCode() string {
	b := make([]byte, 6)
	for i := range b {
		n, err := rand.Int(rand.Reader, big.NewInt(int64(len(examCodeAlphabet))))
		if err != nil {
			b[i] = examCodeAlphabet[i%len(examCodeAlphabet)]
			continue
		}
		b[i] = examCodeAlphabet[n.Int64()]
	}
	return string(b[:3]) + "-" + string(b[3:])
}

func ensureSchema(ctx context.Context, db *pgxpool.Pool) error {
	// Idempotent schema creation + additive column migrations for existing databases.
	ddl := `
		alter table exams add column if not exists code varchar(16);
		alter table exams add column if not exists description text not null default '';
		alter table exams add column if not exists status varchar(20) not null default 'PUBLISHED';
		alter table exams add column if not exists allowed_language_ids int[] not null default array[50, 54, 62, 63, 71];
		alter table exams add column if not exists shuffle_questions boolean not null default true;
		alter table exams add column if not exists shuffle_options boolean not null default true;
		alter table exams add column if not exists starts_at timestamptz;
		alter table exams add column if not exists ends_at timestamptz;
		alter table exams add column if not exists updated_at timestamptz not null default now();
		create unique index if not exists idx_exams_code_upper on exams(upper(code)) where code is not null;

		create table if not exists questions (
			id uuid primary key default gen_random_uuid(),
			exam_id uuid not null references exams(id) on delete cascade,
			order_index int not null default 0,
			type varchar(16) not null default 'CODING',
			title text not null,
			prompt text not null,
			starter_code text not null default '',
			default_language_id int not null default 71,
			sample_input text not null default '',
			sample_output text not null default '',
			points int not null default 10,
			created_at timestamptz not null default now(),
			updated_at timestamptz not null default now()
		);
		alter table questions add column if not exists type varchar(16) not null default 'CODING';
		alter table questions add column if not exists updated_at timestamptz not null default now();
		create index if not exists idx_questions_exam_order on questions(exam_id, order_index);

		create table if not exists mcq_options (
			id uuid primary key default gen_random_uuid(),
			question_id uuid not null references questions(id) on delete cascade,
			order_index int not null default 0,
			label varchar(8) not null default '',
			body text not null,
			is_correct boolean not null default false
		);
		create index if not exists idx_mcq_options_question_order on mcq_options(question_id, order_index);

		create table if not exists test_cases (
			id uuid primary key default gen_random_uuid(),
			question_id uuid not null references questions(id) on delete cascade,
			order_index int not null default 0,
			input text not null default '',
			expected_output text not null default '',
			is_hidden boolean not null default false,
			points int not null default 0
		);
		create index if not exists idx_test_cases_question_order on test_cases(question_id, order_index);

		alter table exam_sessions add column if not exists score numeric(8,2);
		alter table exam_sessions add column if not exists max_score numeric(8,2);
		alter table exam_sessions add column if not exists submitted_at timestamptz;
		alter table exam_sessions add column if not exists version int not null default 1;
		alter table exam_sessions add column if not exists session_token_hash varchar(64);
		alter table exam_sessions add column if not exists token_expires_at timestamptz;
		create index if not exists idx_exam_sessions_exam on exam_sessions(exam_id);
		create index if not exists idx_exam_sessions_exam_updated on exam_sessions(exam_id, updated_at desc, id desc);

		do $$
		begin
			if not exists (select 1 from pg_constraint where conname = 'exams_time_window_chk') then
				alter table exams add constraint exams_time_window_chk check (starts_at is null or ends_at is null or ends_at > starts_at);
			end if;
			if not exists (select 1 from pg_constraint where conname = 'exam_sessions_version_chk') then
				alter table exam_sessions add constraint exam_sessions_version_chk check (version > 0);
			end if;
		end $$;

		create table if not exists faculty_sessions (
			id uuid primary key default gen_random_uuid(),
			access_token_hash varchar(64) not null unique,
			refresh_token_hash varchar(64) not null unique,
			access_expires_at timestamptz not null,
			refresh_expires_at timestamptz not null,
			revoked_at timestamptz,
			client_ip inet,
			user_agent text not null default '',
			created_at timestamptz not null default now(),
			updated_at timestamptz not null default now()
		);
		create index if not exists idx_faculty_sessions_cleanup on faculty_sessions(revoked_at, refresh_expires_at);

		create table if not exists faculty_audit_logs (
			id bigserial primary key,
			actor varchar(64) not null,
			action varchar(64) not null,
			target_type varchar(32) not null,
			target_id varchar(64) not null default '',
			before_state jsonb,
			after_state jsonb,
			client_ip inet,
			request_id varchar(64) not null default '',
			created_at timestamptz not null default now()
		);
		create index if not exists idx_faculty_audit_target on faculty_audit_logs(target_type, target_id, created_at desc);

		create table if not exists outbox_events (
			id bigserial primary key,
			event_type varchar(64) not null,
			aggregate_id varchar(64) not null,
			payload jsonb not null,
			status varchar(20) not null default 'PENDING' check (status in ('PENDING', 'DELIVERED', 'DEAD_LETTER')),
			attempts int not null default 0 check (attempts >= 0),
			last_error text not null default '',
			next_attempt_at timestamptz not null default now(),
			processed_at timestamptz,
			created_at timestamptz not null default now()
		);
		create index if not exists idx_outbox_pending on outbox_events(status, next_attempt_at, id) where status = 'PENDING';

		create table if not exists idempotency_keys (
			key varchar(128) primary key,
			endpoint varchar(64) not null,
			status_code int not null,
			response_body jsonb not null,
			created_at timestamptz not null default now()
		);
		create index if not exists idx_idempotency_created on idempotency_keys(created_at);

		create table if not exists submission_results (
			id uuid primary key default gen_random_uuid(),
			session_id uuid not null references exam_sessions(id) on delete cascade,
			question_id uuid not null references questions(id) on delete cascade,
			language_id int,
			submitted_code text not null default '',
			selected_option_id uuid references mcq_options(id) on delete set null,
			passed_tests int not null default 0,
			total_tests int not null default 0,
			score_awarded numeric(8,2) not null default 0,
			status varchar(32) not null default 'PENDING',
			details_json jsonb not null default '[]'::jsonb,
			evaluated_at timestamptz not null default now(),
			unique(session_id, question_id)
		);
		create index if not exists idx_submission_results_session on submission_results(session_id);

		alter table ai_audit_logs add column if not exists question_id uuid references questions(id) on delete set null;
		create index if not exists idx_ai_audit_logs_session on ai_audit_logs(session_id, id);
		create index if not exists idx_ai_audit_logs_question on ai_audit_logs(question_id);
	`
	if _, err := db.Exec(ctx, ddl); err != nil {
		return err
	}

	// Backfill short human-friendly exam codes for any existing exam missing one.
	codeRows, err := db.Query(ctx, `select id from exams where code is null or btrim(code) = ''`)
	if err != nil {
		return err
	}
	var codelessIDs []string
	for codeRows.Next() {
		var id string
		if err := codeRows.Scan(&id); err != nil {
			codeRows.Close()
			return err
		}
		codelessIDs = append(codelessIDs, id)
	}
	codeRows.Close()
	for _, id := range codelessIDs {
		for attempt := 0; attempt < 10; attempt++ {
			code := generateExamCode()
			if _, uErr := db.Exec(ctx, `update exams set code = $2 where id = $1::uuid`, id, code); uErr == nil {
				slog.Info("assigned short code to exam", "exam_id", id, "code", code)
				break
			}
		}
	}

	// Backfill a public test_case from sample_input/sample_output for existing CODING questions that have no test_cases yet.
	if _, err := db.Exec(ctx, `
		insert into test_cases (question_id, order_index, input, expected_output, is_hidden, points)
		select q.id, 1, q.sample_input, q.sample_output, false, q.points
		from questions q
		where q.type = 'CODING'
		  and (q.sample_input <> '' or q.sample_output <> '')
		  and not exists (select 1 from test_cases tc where tc.question_id = q.id)
	`); err != nil {
		return err
	}

	// Seed rich sample coding + MCQ questions for any exam that currently has zero questions.
	rows, err := db.Query(ctx, `
		select e.id
		from exams e
		where not exists (select 1 from questions q where q.exam_id = e.id)
	`)
	if err != nil {
		return err
	}
	defer rows.Close()

	var emptyExamIDs []string
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			return err
		}
		emptyExamIDs = append(emptyExamIDs, id)
	}
	if err := rows.Err(); err != nil {
		return err
	}

	for _, examID := range emptyExamIDs {
		if err := seedSampleQuestions(ctx, db, examID); err != nil {
			return err
		}
		slog.Info("seeded default questions for exam", "exam_id", examID)
	}

	return nil
}

func seedSampleQuestions(ctx context.Context, db *pgxpool.Pool, examID string) error {
	var q1ID, q2ID, q3ID, q4ID string
	err := db.QueryRow(ctx, `
		insert into questions (exam_id, order_index, type, title, prompt, starter_code, default_language_id, sample_input, sample_output, points)
		values ($1::uuid, 1, 'CODING', 'Sum of Two Integers',
		        'Read two space-separated integers from standard input and print their sum on a single line.' || E'\n\nConstraints:\n-10^9 <= a, b <= 10^9',
		        '# Read two integers from stdin and print their sum' || E'\n', 71, '4 7', '11', 10)
		returning id
	`, examID).Scan(&q1ID)
	if err != nil {
		return err
	}
	_, err = db.Exec(ctx, `
		insert into test_cases (question_id, order_index, input, expected_output, is_hidden, points) values
		($1::uuid, 1, '4 7', '11', false, 3),
		($1::uuid, 2, '-10 25', '15', true, 3),
		($1::uuid, 3, '1000000000 1000000000', '2000000000', true, 4)
	`, q1ID)
	if err != nil {
		return err
	}

	err = db.QueryRow(ctx, `
		insert into questions (exam_id, order_index, type, title, prompt, starter_code, default_language_id, sample_input, sample_output, points)
		values ($1::uuid, 2, 'CODING', 'Palindrome Check',
		        'Given a single line string s, print YES if s is a palindrome (ignoring case and spaces), otherwise print NO.',
		        '# Read a string s and print YES or NO' || E'\n', 71, 'Race car', 'YES', 15)
		returning id
	`, examID).Scan(&q2ID)
	if err != nil {
		return err
	}
	_, err = db.Exec(ctx, `
		insert into test_cases (question_id, order_index, input, expected_output, is_hidden, points) values
		($1::uuid, 1, 'Race car', 'YES', false, 5),
		($1::uuid, 2, 'hello world', 'NO', true, 5),
		($1::uuid, 3, 'A man a plan a canal Panama', 'YES', true, 5)
	`, q2ID)
	if err != nil {
		return err
	}

	err = db.QueryRow(ctx, `
		insert into questions (exam_id, order_index, type, title, prompt, starter_code, default_language_id, sample_input, sample_output, points)
		values ($1::uuid, 3, 'CODING', 'Find Second Largest',
		        'The first line contains an integer n (2 <= n <= 10^5). The second line contains n space-separated integers.' || E'\n\nPrint the second largest distinct integer. If all numbers are identical, print NONE.',
		        '# Read n and the integers, then print the second largest distinct value' || E'\n', 71, E'5\n10 4 20 20 8', '10', 25)
		returning id
	`, examID).Scan(&q3ID)
	if err != nil {
		return err
	}
	_, err = db.Exec(ctx, `
		insert into test_cases (question_id, order_index, input, expected_output, is_hidden, points) values
		($1::uuid, 1, E'5\n10 4 20 20 8', '10', false, 8),
		($1::uuid, 2, E'3\n7 7 7', 'NONE', true, 8),
		($1::uuid, 3, E'4\n-5 -2 -10 -1', '-2', true, 9)
	`, q3ID)
	if err != nil {
		return err
	}

	err = db.QueryRow(ctx, `
		insert into questions (exam_id, order_index, type, title, prompt, starter_code, default_language_id, sample_input, sample_output, points)
		values ($1::uuid, 4, 'MCQ', 'Binary Search Time Complexity',
		        'What is the worst-case time complexity of binary search on a sorted array of n elements?',
		        '', 71, '', '', 5)
		returning id
	`, examID).Scan(&q4ID)
	if err != nil {
		return err
	}
	_, err = db.Exec(ctx, `
		insert into mcq_options (question_id, order_index, label, body, is_correct) values
		($1::uuid, 1, 'A', 'O(1)', false),
		($1::uuid, 2, 'B', 'O(log n)', true),
		($1::uuid, 3, 'C', 'O(n)', false),
		($1::uuid, 4, 'D', 'O(n log n)', false)
	`, q4ID)
	return err
}
