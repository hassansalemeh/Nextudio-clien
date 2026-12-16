-- Site Accounts, the Money page: a statement of account (money in, money out, balance) for
--
--   1. the company's own money  - its safe, its Whish account...            (kind = 'company')
--   2. money a client handed over for their project - who it was paid to,
--      and what is left of it. It is never the company's money.             (kind = 'client')
--
-- Each of these is one "book" (account_books); every line in it is one entry (account_book_entries).
-- The balance of a book is its money in minus its money out.

create table account_books (
    id              bigint generated always as identity primary key,
    organization_id bigint not null references organizations(id) on delete restrict,
    name            text not null check (trim(name) <> ''),
    kind            text not null check (kind in ('company', 'client')),
    -- for a client book: whose money it is
    client_name     text,
    is_active       boolean not null default true,
    created_at      timestamptz not null default now(),
    constraint account_books_org_id_key unique (organization_id, id)
);
create unique index account_books_name_key on account_books(organization_id, lower(trim(name)));
alter table account_books enable row level security;

create table account_book_entries (
    id                 bigint generated always as identity primary key,
    organization_id    bigint not null references organizations(id) on delete restrict,
    book_id            bigint not null,
    direction          text not null check (direction in ('in', 'out')),
    -- An entry made on the page is always a positive amount. A negative one only comes from loaded
    -- history, where the original sheet wrote money given back as a minus in the same column.
    amount             numeric(14,2) not null check (amount <> 0),
    -- Empty only for loaded history whose original line had no date
    entry_date         date,
    description        text not null check (trim(description) <> ''),
    -- Who or what the money was for (a person, "Bank fees"...): the statement adds these up
    category           text,
    -- The line's place in the sheet it was loaded from: keeps the original order
    position           integer,
    import_batch       text,
    created_by_user_id bigint references app_users(id) on delete set null,
    created_at         timestamptz not null default now(),
    -- never hard-deleted: a wrong entry is cancelled with who/why/when and stops counting
    cancelled_at       timestamptz,
    cancelled_by       bigint references app_users(id) on delete set null,
    cancel_reason      text,
    constraint account_book_entries_book_fk foreign key (organization_id, book_id) references account_books(organization_id, id) on delete restrict,
    constraint account_book_entries_cancel_fields_together check (
      (cancelled_at is null and cancelled_by is null and cancel_reason is null) or
      (cancelled_at is not null and cancelled_by is not null and cancel_reason is not null)
    )
);
create index account_book_entries_book_idx on account_book_entries(organization_id, book_id, entry_date);
create index account_book_entries_import_batch_idx on account_book_entries(import_batch) where import_batch is not null;
alter table account_book_entries enable row level security;
