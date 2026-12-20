-- AI assistant: proactive alerts. A scheduled detector (like the reminders module) finds overdue
-- invoices, projects past their end date, projects with no hours logged in 30 days, and Site Accounts
-- expenses missing a receipt, and records one row here per finding. Dismissing an alert never deletes
-- it (for the admin's own history); the partial unique index below is what stops the same finding from
-- being recorded twice while it is still open - once it is dismissed, a fresh occurrence of the same
-- condition (the invoice becomes overdue again after being paid down and reopened, say) is free to
-- create a new alert.

-- Projects had no target completion date at all before this; added only so the alert detector below has
-- something to compare against. Nothing yet sets it - a later change to the Projects feature itself
-- would need to expose it on the project form for this rule to ever actually fire.
alter table projects
    add column end_date date;

create table assistant_alerts (
    id           bigint generated always as identity primary key,
    organization_id bigint not null references organizations(id) on delete restrict,
    kind         text not null check (kind in (
        'invoice_overdue',
        'project_past_end_date',
        'project_no_recent_hours',
        'site_expense_missing_receipt'
    )),
    priority     text not null check (priority in ('low', 'medium', 'high')),
    title        text not null,
    -- what the alert is about, so the admin page can link straight to it
    record_type  text not null,
    record_id    bigint not null,
    record_path  text not null,
    created_at   timestamptz not null default now(),
    dismissed_at timestamptz
);

-- At most one OPEN alert per organization+kind+record - the detector's own de-duplication guarantee.
create unique index assistant_alerts_open_unique_idx
    on assistant_alerts(organization_id, kind, record_type, record_id)
    where dismissed_at is null;

create index assistant_alerts_org_open_idx on assistant_alerts(organization_id, dismissed_at, created_at);

alter table assistant_alerts enable row level security;
