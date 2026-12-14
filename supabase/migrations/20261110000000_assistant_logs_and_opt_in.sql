-- AI assistant: each company must turn it on (off by default),
-- and every question is logged so the company can see exactly what was sent to the AI.

alter table organizations
    add column assistant_enabled boolean not null default false;

create table assistant_logs (
    id                bigint generated always as identity primary key,
    organization_id   bigint not null references organizations(id) on delete restrict,
    user_id           bigint not null references app_users(id) on delete restrict,
    question          text not null,
    prompt_sent       jsonb not null,          -- exactly what was sent to the AI
    tool_calls        jsonb not null default '[]'::jsonb,
    answer            text,                    -- null if the question failed
    model             text not null,
    prompt_tokens     integer not null default 0,
    completion_tokens integer not null default 0,
    latency_ms        integer not null default 0,
    error             text,                    -- filled only when something failed
    created_at        timestamptz not null default now()
);

create index assistant_logs_org_created_idx on assistant_logs(organization_id, created_at);

alter table assistant_logs enable row level security;