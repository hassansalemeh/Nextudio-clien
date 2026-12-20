-- Site Accounts: the money of each site.
--
-- A site is run with the client's money: the client pays in, suppliers and costs are paid out of it,
-- the company takes its share, and what remains is what is left for the site.
--
--   left for a site = paid in  -  paid out  -  the company's share
--
--   paid in   : site_money_entries (client_in, from_company, other_in)
--   paid out  : payments to suppliers made from this site's money (supplier_payments.project_id)
--               + costs paid on the spot with no supplier (site_expenses without a supplier)
--               + site_money_entries (other_out)
--   share     : site_money_entries (to_company)

-- 1. Which site's money a payment to a supplier came out of (empty: not from a site's money)
alter table supplier_payments add column project_id bigint;
alter table supplier_payments add constraint supplier_payments_project_fk
  foreign key (organization_id, project_id) references projects(organization_id, id) on delete restrict;
create index supplier_payments_project_idx on supplier_payments(organization_id, project_id) where project_id is not null;

-- a payment made together with its receipt ("Paid now") came out of that receipt's site
update supplier_payments sp
set project_id = e.project_id
from site_expenses e
where sp.site_expense_id = e.id;

-- 2. Money moving in and out of a site that is neither a receipt nor a payment to a supplier
create table site_money_entries (
    id                 bigint generated always as identity primary key,
    organization_id    bigint not null references organizations(id) on delete restrict,
    project_id         bigint not null,
    -- client_in:    the client paid money in for the site
    -- to_company:   the company's own share, taken out of the site's money
    -- from_company: the company put money back into the site
    -- other_in / other_out: anything else (only loaded history uses these)
    kind               text not null check (kind in ('client_in', 'to_company', 'from_company', 'other_in', 'other_out')),
    amount             numeric(14,2) not null check (amount > 0),
    entry_date         date not null,
    note               text,
    import_batch       text,
    created_by_user_id bigint references app_users(id) on delete set null,
    created_at         timestamptz not null default now(),
    -- never hard-deleted: a wrong entry is cancelled with who/why/when and stops counting
    cancelled_at       timestamptz,
    cancelled_by       bigint references app_users(id) on delete set null,
    cancel_reason      text,
    constraint site_money_entries_project_fk foreign key (organization_id, project_id) references projects(organization_id, id) on delete restrict,
    constraint site_money_entries_cancel_fields_together check (
      (cancelled_at is null and cancelled_by is null and cancel_reason is null) or
      (cancelled_at is not null and cancelled_by is not null and cancel_reason is not null)
    )
);
create index site_money_entries_project_idx on site_money_entries(organization_id, project_id, entry_date);
create index site_money_entries_import_batch_idx on site_money_entries(import_batch) where import_batch is not null;
alter table site_money_entries enable row level security;
