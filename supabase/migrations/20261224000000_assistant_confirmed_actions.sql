-- AI assistant: a write the AI proposed (update_project_status, create_site_visit) only ever happens
-- after the admin clicks Confirm; this is the record of that confirmation, for the same traceability
-- assistant_logs gives every question. args is exactly what the admin confirmed; result is what the
-- underlying project/site-visit service returned once it actually ran.

create table assistant_confirmed_actions (
    id               bigint generated always as identity primary key,
    organization_id  bigint not null references organizations(id) on delete restrict,
    user_id          bigint not null references app_users(id) on delete restrict,
    action           text not null check (action in ('update_project_status', 'create_site_visit')),
    args             jsonb not null,
    result           jsonb,
    error            text,   -- filled only when the confirmed write itself failed
    created_at       timestamptz not null default now()
);

create index assistant_confirmed_actions_org_created_idx on assistant_confirmed_actions(organization_id, created_at);

alter table assistant_confirmed_actions enable row level security;
