-- Site Accounts, accounts payable: for every supplier, what the company owes right now.
--
--   what is owed to a supplier = their bills - the payments made to them
--
-- A bill is a row in site_expenses (it already says which site and division the cost belongs to).
-- A payment is a row in the new supplier_payments table; it is made to the supplier, not against one
-- particular bill, so a bill can be paid in as many parts as needed.

-- ---------------------------------------------------------------------
-- 1. The supplier on a receipt becomes a real supplier, picked from the company's list
--    (the suppliers table already exists; nothing was using it yet)
-- ---------------------------------------------------------------------
alter table site_expenses add column supplier_id bigint;
alter table site_expenses add constraint site_expenses_supplier_fk
  foreign key (organization_id, supplier_id) references suppliers(organization_id, id) on delete restrict;
create index site_expenses_supplier_idx on site_expenses(organization_id, supplier_id) where supplier_id is not null;

-- Names typed on receipts so far become suppliers ("Sabeh Beton" and "sabeh beton " are one supplier)
insert into suppliers (organization_id, name)
select distinct on (e.organization_id, lower(trim(e.supplier_name))) e.organization_id, trim(e.supplier_name)
from site_expenses e
where e.supplier_name is not null and trim(e.supplier_name) <> ''
on conflict do nothing;

update site_expenses e
set supplier_id = s.id
from suppliers s
where s.organization_id = e.organization_id
  and e.supplier_name is not null and trim(e.supplier_name) <> ''
  and lower(trim(s.name)) = lower(trim(e.supplier_name));

alter table site_expenses drop column supplier_name;


-- ---------------------------------------------------------------------
-- 2. Payments made to suppliers
-- ---------------------------------------------------------------------
create table supplier_payments (
    id                 bigint generated always as identity primary key,
    organization_id    bigint not null references organizations(id) on delete restrict,
    supplier_id        bigint not null,
    amount             numeric(14,2) not null check (amount > 0),
    payment_date       date not null,
    note               text,
    -- Set when the payment was made together with a bill ("Paid now" on a receipt): the two then live
    -- and die together. Empty for a payment recorded on its own, later.
    site_expense_id    bigint references site_expenses(id) on delete cascade,
    created_by_user_id bigint references app_users(id) on delete set null,
    created_at         timestamptz not null default now(),
    -- never hard-deleted: a wrong payment is cancelled with who/why/when and stops counting
    cancelled_at       timestamptz,
    cancelled_by       bigint references app_users(id) on delete set null,
    cancel_reason      text,
    constraint supplier_payments_supplier_fk foreign key (organization_id, supplier_id) references suppliers(organization_id, id) on delete restrict,
    constraint supplier_payments_cancel_fields_together check (
      (cancelled_at is null and cancelled_by is null and cancel_reason is null) or
      (cancelled_at is not null and cancelled_by is not null and cancel_reason is not null)
    )
);
create index supplier_payments_supplier_idx on supplier_payments(organization_id, supplier_id, payment_date);
-- a bill has at most one "paid now" payment
create unique index supplier_payments_expense_key on supplier_payments(site_expense_id) where site_expense_id is not null;
alter table supplier_payments enable row level security;

-- Every receipt saved before this was money already spent, so each one that names a supplier gets its
-- matching payment: nothing that was paid suddenly shows up as owed.
insert into supplier_payments (organization_id, supplier_id, amount, payment_date, site_expense_id, created_by_user_id, cancelled_at, cancelled_by, cancel_reason)
select e.organization_id, e.supplier_id, e.amount, e.expense_date, e.id, e.created_by_user_id, e.cancelled_at, e.cancelled_by, e.cancel_reason
from site_expenses e
where e.supplier_id is not null;
