-- AI assistant: each company decides whether to use it (off by default),
-- and every question is logged for traceability.

-- The on/off switch, per company. Off by default: nothing is ever sent to an AI
-- until an admin of that company turns it on.
alter table organizations add column assistant_enabled boolean not null default false;

-- One row per question asked to the assistant, on success and on failure.
create table assistant_logs (
    id                bigint generated always as identity primary key,
    organization_id   bigint not null references organizations(id) on delete restrict,
    user_id           bigint not null references app_users(id) on delete restrict,
    question          text not null,
    prompt_sent       jsonb not null,
    tool_calls        jsonb not null default '[]'::jsonb,
    answer            text,
    model             text not null,
    prompt_tokens     integer not null default 0,
    completion_tokens integer not null default 0,
    latency_ms        integer not null default 0,
    error             text,
    created_at        timestamptz not null default now()
);

-- Fast "latest questions of this company"
create index assistant_logs_org_created_idx on assistant_logs(organization_id, created_at);

-- Same protection as every other table: no direct access from outside the backend
alter table assistant_logs enable row level security;