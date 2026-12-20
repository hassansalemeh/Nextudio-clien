-- Site Accounts: the separate full-screen space where each construction site shows its divisions
-- (Concrete Works, Steel Supply, Tiling Works...) and what was spent on each, fed by receipts that are
-- photographed or uploaded.
--
-- It is OFF for every company by default. Turn it on for one company with:
--   update organizations set site_accounts_enabled = true where name = '<company name>';

alter table organizations add column site_accounts_enabled boolean not null default false;

-- A project only appears in Site Accounts once it is marked as a construction site (design-only
-- projects stay out). Marking and unmarking is done from the Site Accounts page itself.
alter table projects add column is_construction_site boolean not null default false;


-- ---------------------------------------------------------------------
-- Divisions: one list per company, used by all of its sites
-- ---------------------------------------------------------------------
create table site_divisions (
    id              bigint generated always as identity primary key,
    organization_id bigint not null references organizations(id) on delete restrict,
    name            text not null check (length(trim(name)) > 0),
    is_active       boolean not null default true,
    created_at      timestamptz not null default now(),
    constraint site_divisions_org_id_key unique (organization_id, id)
);
-- "Concrete works" and "concrete Works " are the same division
create unique index site_divisions_org_name_key on site_divisions(organization_id, lower(trim(name)));
alter table site_divisions enable row level security;

-- Every company starts with the usual construction divisions and can add its own afterwards.
-- One function holds the list, used for the companies that already exist (right below) and, through the
-- trigger, for every company created later.
create function add_standard_site_divisions(target_organization_id bigint) returns void
language sql
set search_path = public
as $$
  insert into site_divisions (organization_id, name)
  select target_organization_id, d.name
  from (values
    ('Excavation'), ('Concrete Works'), ('ReadyMix Works'), ('Steel Supply'), ('Masonry Works'),
    ('Plaster Works'), ('Waterproof Materials'), ('Insulation'), ('Electrical Works'), ('Mechanical Works'),
    ('Plumbing Works'), ('Tiling Works'), ('Painting Works'), ('Gypsum Works'), ('Aluminium Works'),
    ('Cladding Works'), ('Swimming Pool'), ('Miscellaneous Supplies')
  ) as d(name)
  on conflict do nothing;
$$;

select add_standard_site_divisions(id) from organizations;

create function organizations_add_standard_site_divisions() returns trigger
language plpgsql
set search_path = public
as $$
begin
  perform add_standard_site_divisions(new.id);
  return new;
end;
$$;

create trigger organizations_add_standard_site_divisions
  after insert on organizations
  for each row execute function organizations_add_standard_site_divisions();


-- ---------------------------------------------------------------------
-- Site expenses: one row per receipt, filed under one site and one division
-- ---------------------------------------------------------------------
create table site_expenses (
    id                 bigint generated always as identity primary key,
    organization_id    bigint not null references organizations(id) on delete restrict,
    project_id         bigint not null,
    division_id        bigint not null,
    supplier_name      text,
    amount             numeric(14,2) not null check (amount > 0),
    expense_date       date not null,
    reference          text,   -- the receipt's own number, when it has one
    created_by_user_id bigint references app_users(id) on delete set null,
    created_at         timestamptz not null default now(),
    updated_at         timestamptz not null default now(),
    -- Money records are never hard-deleted (same rule as receipts and payments): a wrong one is
    -- cancelled with who/why/when and stops counting.
    cancelled_at       timestamptz,
    cancelled_by       bigint references app_users(id) on delete set null,
    cancel_reason      text,
    -- same-company links: a receipt can never point at another company's project or division
    constraint site_expenses_project_fk  foreign key (organization_id, project_id)  references projects(organization_id, id) on delete restrict,
    constraint site_expenses_division_fk foreign key (organization_id, division_id) references site_divisions(organization_id, id) on delete restrict,
    constraint site_expenses_cancel_fields_together check (
      (cancelled_at is null and cancelled_by is null and cancel_reason is null) or
      (cancelled_at is not null and cancelled_by is not null and cancel_reason is not null)
    )
);
create index site_expenses_org_project_idx on site_expenses(organization_id, project_id, division_id);
create index site_expenses_date_idx on site_expenses(organization_id, expense_date desc, id desc);
alter table site_expenses enable row level security;

-- The photo or PDF of the receipt, kept apart from the row above so listing and totalling receipts
-- never has to read the file bytes. At most one file per receipt.
create table site_expense_files (
    site_expense_id bigint primary key references site_expenses(id) on delete cascade,
    organization_id bigint not null references organizations(id) on delete restrict,
    file_name       text not null,
    mime_type       text not null check (mime_type in ('image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/heif', 'application/pdf')),
    size_bytes      integer not null check (size_bytes > 0 and size_bytes <= 10485760),
    data            bytea not null,
    uploaded_at     timestamptz not null default now()
);
alter table site_expense_files enable row level security;
