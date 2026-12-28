-- University Examination Platform - Normalized PostgreSQL Schema

create table if not exists exams (
    id uuid primary key default gen_random_uuid(),
    code varchar(16) not null unique,
    title text not null,
    description text not null default '',
    is_graded boolean not null default true,
    status varchar(20) not null default 'PUBLISHED' check (status in ('DRAFT', 'PUBLISHED', 'CLOSED')),
    duration_minutes int not null default 60 check (duration_minutes > 0),
    max_ai_prompts int not null default 5 check (max_ai_prompts >= 0),
    allowed_language_ids int[] not null default array[50, 54, 62, 63, 71],
    shuffle_questions boolean not null default true,
    shuffle_options boolean not null default true,
    starts_at timestamptz,
    ends_at timestamptz,
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now(),
    constraint exams_time_window_chk check (starts_at is null or ends_at is null or ends_at > starts_at)
);

create table if not exists questions (
    id uuid primary key default gen_random_uuid(),
    exam_id uuid not null references exams(id) on delete cascade,
    order_index int not null default 0,
    type varchar(16) not null default 'CODING' check (type in ('CODING', 'MCQ')),
    title text not null,
    prompt text not null,
    starter_code text not null default '',
    default_language_id int not null default 71,
    sample_input text not null default '',
    sample_output text not null default '',
    points int not null default 10 check (points >= 0),
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now()
);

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
    points int not null default 0 check (points >= 0)
);

create index if not exists idx_test_cases_question_order on test_cases(question_id, order_index);

create table if not exists exam_sessions (
    id uuid primary key default gen_random_uuid(),
    exam_id uuid not null references exams(id) on delete cascade,
    roll_number varchar(32) not null,
    client_ip inet not null,
    windows_user varchar(64) not null,
    answers_json jsonb not null default '{}'::jsonb,
    ai_prompts_used int not null default 0 check (ai_prompts_used >= 0),
    status varchar(20) not null default 'IN_PROGRESS' check (status in ('IN_PROGRESS', 'SUBMITTED')),
    session_token_hash varchar(64),
    token_expires_at timestamptz,
    score numeric(8,2),
    max_score numeric(8,2),
    started_at timestamptz not null default now(),
    submitted_at timestamptz,
    version int not null default 1 check (version > 0),
    updated_at timestamptz not null default now(),
    unique(exam_id, roll_number)
);

create index if not exists idx_exam_sessions_exam on exam_sessions(exam_id);
create index if not exists idx_exam_sessions_exam_updated on exam_sessions(exam_id, updated_at desc, id desc);

create table if not exists submission_results (
    id uuid primary key default gen_random_uuid(),
    session_id uuid not null references exam_sessions(id) on delete cascade,
    question_id uuid not null references questions(id) on delete cascade,
    language_id int,
    submitted_code text not null default '',
    selected_option_id uuid references mcq_options(id) on delete set null,
    passed_tests int not null default 0 check (passed_tests >= 0),
    total_tests int not null default 0 check (total_tests >= 0),
    score_awarded numeric(8,2) not null default 0 check (score_awarded >= 0),
    status varchar(32) not null default 'PENDING',
    details_json jsonb not null default '[]'::jsonb,
    evaluated_at timestamptz not null default now(),
    unique(session_id, question_id)
);

create index if not exists idx_submission_results_session on submission_results(session_id);

create table if not exists ai_audit_logs (
    id bigserial primary key,
    session_id uuid not null references exam_sessions(id) on delete cascade,
    question_id uuid references questions(id) on delete set null,
    prompt text not null,
    response text not null,
    created_at timestamptz not null default now()
);

create index if not exists idx_ai_audit_logs_session on ai_audit_logs(session_id, id);
create index if not exists idx_ai_audit_logs_question on ai_audit_logs(question_id);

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

create table if not exists idempotency_keys (
    key varchar(128) primary key,
    endpoint varchar(64) not null,
    status_code int not null,
    response_body jsonb not null,
    created_at timestamptz not null default now()
);

create index if not exists idx_idempotency_created on idempotency_keys(created_at);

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
