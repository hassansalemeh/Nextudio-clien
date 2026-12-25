-- Books (FEAT-08): the company's double-entry accounts.
--
-- Switched on per company (organizations.books_enabled, off by default). Nothing here changes Site Accounts:
-- its tables are untouched, and it only becomes read-only for a company once that company's 2026 books have
-- been imported and checked (organizations.site_accounts_archived_at, set by the import script).
--
-- Every money event is one books_entries row with two or more books_entry_lines, and an entry's debits and
-- credits always add up to the same amount: the database checks that when the transaction commits. Posted
-- entries and lines are never edited or deleted - a mistake is corrected by a reversing entry. Nothing dated on
-- or before organizations.books_locked_through, or inside a locked month, can be posted, reversed or changed.
--
-- Cash basis: an entry is real money moving. Invoices and carried-in open invoices (books_open_items) never post.

alter table organizations
    add column books_enabled             boolean not null default false,
    -- everything dated on or before this day is locked (the imported history)
    add column books_locked_through      date,
    add column site_accounts_archived_at timestamptz;

-- For the same-company foreign keys below. id is already unique on its own, so these change no data.
alter table employees add constraint employees_org_id_key unique (organization_id, id);
alter table invoices  add constraint invoices_org_id_key  unique (organization_id, id);

-- Invoices and estimates, extended in place (every default leaves an existing document exactly as it was):
--   VAT is ticked per line and worked out after the discount; the document keeps its VAT amount, and its total
--   is subtotal - discount + VAT.
--   An invoice can be a retention. What was paid before the app (in the previous invoicing tool) and what was
--   written off are kept apart from the payments recorded here: open = total - paid - written off.
--   An estimate can be "accepted" before it is turned into an invoice.
alter table invoice_items  add column vat boolean not null default false;
alter table estimate_items add column vat boolean not null default false;
alter table estimates add column vat numeric(14,2) not null default 0 check (vat >= 0);
alter table invoices
    add column vat          numeric(14,2) not null default 0 check (vat >= 0),
    add column is_retention boolean not null default false,
    add column paid_before  numeric(14,2) not null default 0 check (paid_before >= 0),
    add column written_off  numeric(14,2) not null default 0 check (written_off >= 0);
-- The number an invoice had before it was given its present one (two invoices once shared a number, and one of
-- them got the next free number). Kept so the invoice is still found by the number its client knows; it is shown
-- on the invoice page and never printed on the invoice.
alter table invoices add column previous_number text;
alter table estimates drop constraint if exists estimates_status_check;
alter table estimates add constraint estimates_status_check check (status in ('draft', 'pending', 'accepted', 'approved', 'rejected'));

-- The number pattern of new invoices and estimates, per company. Tokens: {YY} or {YYYY} for the year of the
-- document, and {N}, {NN}, {NNN}... for the counter (as many digits as there are N). Without a row the app's
-- own numbering is used. Existing documents are never renumbered.
create table document_number_patterns (
    organization_id bigint not null references organizations(id) on delete restrict,
    document        text not null check (document in ('invoice', 'estimate')),
    pattern         text not null check (pattern ~ '\{N+\}' and length(pattern) <= 60),
    next_number     integer not null default 1 check (next_number >= 1),
    updated_at      timestamptz not null default now(),
    primary key (organization_id, document)
);
alter table document_number_patterns enable row level security;
alter table payments  add constraint payments_org_id_key  unique (organization_id, id);

-- ---- the chart of accounts: editable data, typed in by the admin (no code is fixed in the program) ----
create table books_accounts (
    id              bigint generated always as identity primary key,
    organization_id bigint not null references organizations(id) on delete restrict,
    code            text not null check (trim(code) <> ''),
    name            text not null check (trim(name) <> ''),
    -- money:        a place money sits (the safe, Whish, a bank account, a card, one site's cash box)
    -- project:      the one "client money held" control account of the company: what it owes its clients for
    --               site work. Every line on it carries the project, so what is held per project is read from
    --               the lines. (A project's own account is a money account with project_id set.)
    -- income / expense: the company's own results
    -- partners:     partners' money put in and taken out
    -- pass_through: money received for someone else and paid on to them
    -- equity:       opening balances (one per company)
    -- clearing:     money in transit: a transfer passes through it, so it always ends at zero
    kind            text not null check (kind in ('money', 'project', 'income', 'expense', 'partners', 'pass_through', 'equity', 'clearing')),
    money_type      text check (money_type in ('cash', 'wallet', 'bank', 'card')),
    -- the profit-and-loss heading an income or expense account is added up under
    report_group    text check (report_group in ('fees', 'paid_back', 'other_income', 'staff', 'office', 'sub_consultants', 'client_costs', 'bank', 'other_costs', 'partners')),
    -- set for a money account that is one project's own account (client money held for its site work)
    project_id      bigint,
    -- the account or card number the bank prints on its own statements
    external_number text,
    -- clients' money that sits in this account of the company's, as the admin states it. Empty: it is worked out
    -- from the lines. (The imported books state it; the dashboard takes it off the company's own money.)
    clients_money_kept numeric(14,2) check (clients_money_kept >= 0),
    -- a few words the admin keeps with the account, shown under its name
    note            text check (char_length(note) <= 500),
    -- a project's own account: client money of that project that is not in this account's cash but still sits in
    -- one of the company's accounts (which one, and the short name the books use for the project in a sentence).
    -- The parts add up to that company account's clients_money_kept. Set by the import, like that amount.
    kept_elsewhere  numeric(14,2) check (kept_elsewhere > 0),
    kept_in_account_id bigint,
    kept_label      text check (char_length(kept_label) <= 100),
    is_active       boolean not null default true,
    created_at      timestamptz not null default now(),
    constraint books_accounts_org_id_key unique (organization_id, id),
    constraint books_accounts_kept_in_fk foreign key (organization_id, kept_in_account_id) references books_accounts(organization_id, id) on delete restrict,
    constraint books_accounts_kept_elsewhere_only_for_project check ((kept_elsewhere is null and kept_in_account_id is null and kept_label is null) or (kind = 'money' and project_id is not null and kept_elsewhere is not null and kept_in_account_id is not null)),
    constraint books_accounts_project_same_org foreign key (organization_id, project_id) references projects(organization_id, id) on delete restrict,
    constraint books_accounts_money_type check ((kind = 'money') = (money_type is not null)),
    constraint books_accounts_report_group check ((kind in ('income', 'expense')) = (report_group is not null)),
    constraint books_accounts_project_only_for_money check (project_id is null or kind = 'money'),
    constraint books_accounts_kept_only_for_company_money check (clients_money_kept is null or (kind = 'money' and project_id is null))
);
create unique index books_accounts_code_key on books_accounts(organization_id, lower(trim(code)));
create unique index books_accounts_one_client_money on books_accounts(organization_id) where kind = 'project';
create unique index books_accounts_one_equity on books_accounts(organization_id) where kind = 'equity';
create unique index books_accounts_one_clearing on books_accounts(organization_id) where kind = 'clearing';
alter table books_accounts enable row level security;

-- ---- what money comes in for and goes out on; each choice posts to one account ----
create table books_categories (
    id                 bigint generated always as identity primary key,
    organization_id    bigint not null references organizations(id) on delete restrict,
    name               text not null check (trim(name) <> ''),
    direction          text not null check (direction in ('in', 'out')),
    -- the account the other side of the entry goes to. Empty when it goes to the entry's own project
    -- account instead (client site money in, site costs paid from site money)
    account_id         bigint,
    to_project_account boolean not null default false,
    needs_project      boolean not null default false,
    -- a project fee: also saved as a payment, so invoices, the project page and the dashboard see it
    records_payment    boolean not null default false,
    is_active          boolean not null default true,
    position           integer not null default 0,
    created_at         timestamptz not null default now(),
    constraint books_categories_org_id_key unique (organization_id, id),
    constraint books_categories_account_fk foreign key (organization_id, account_id) references books_accounts(organization_id, id) on delete restrict,
    constraint books_categories_target check ((account_id is null) = to_project_account),
    constraint books_categories_project_account_needs_project check (not to_project_account or needs_project),
    constraint books_categories_payment check (not records_payment or (direction = 'in' and needs_project and not to_project_account))
);
create unique index books_categories_name_key on books_categories(organization_id, direction, lower(trim(name)));
alter table books_categories enable row level security;

-- ---- partners: who the partners' lines belong to. The lines themselves post to the partners accounts of the
-- chart; a partner's statement is a view: a line marked with one partner is fully theirs, a line with no
-- partner is split equally between all of them (the last one takes the odd cent) ----
create table books_partners (
    id              bigint generated always as identity primary key,
    organization_id bigint not null references organizations(id) on delete restrict,
    name            text not null check (trim(name) <> ''),
    -- the code the partner's statement is printed under
    code            text,
    position        int not null default 0,
    is_active       boolean not null default true,
    created_at      timestamptz not null default now(),
    constraint books_partners_org_id_key unique (organization_id, id)
);
create unique index books_partners_name_key on books_partners(organization_id, lower(trim(name)));
alter table books_partners enable row level security;

-- ---- one run of the 2026 import (never stores a file name or path) ----
create table books_import_batches (
    id              bigint generated always as identity primary key,
    organization_id bigint not null references organizations(id) on delete restrict,
    label           text not null check (trim(label) <> ''),
    -- every check the import ran: what the workbook says, what the books say
    checked_totals  jsonb not null,
    applied_at      timestamptz not null default now(),
    -- set once the totals were checked again after loading, in the same transaction
    checked_at      timestamptz,
    constraint books_import_batches_org_id_key unique (organization_id, id),
    constraint books_import_batches_label_key unique (organization_id, label)
);
alter table books_import_batches enable row level security;

-- ---- invoices carried in from before Books: only the amount still to collect is known. Memo only, never posted ----
create table books_open_items (
    id              bigint generated always as identity primary key,
    organization_id bigint not null references organizations(id) on delete restrict,
    client_id       bigint,
    project_id      bigint,
    description     text not null check (trim(description) <> ''),
    -- the invoice's number in the tool it was issued from
    external_ref    text not null check (trim(external_ref) <> ''),
    amount_open     numeric(14,2) not null check (amount_open > 0),
    as_of           date not null,
    import_batch_id bigint,
    created_at      timestamptz not null default now(),
    cancelled_at    timestamptz,
    cancelled_by    bigint references app_users(id) on delete set null,
    cancel_reason   text,
    constraint books_open_items_org_id_key unique (organization_id, id),
    constraint books_open_items_client_same_org foreign key (organization_id, client_id) references clients(organization_id, id) on delete restrict,
    constraint books_open_items_project_same_org foreign key (organization_id, project_id) references projects(organization_id, id) on delete restrict,
    constraint books_open_items_batch_same_org foreign key (organization_id, import_batch_id) references books_import_batches(organization_id, id) on delete restrict
);
create unique index books_open_items_ref_key on books_open_items(organization_id, lower(trim(external_ref)));
alter table books_open_items enable row level security;

-- ---- entries and their lines ----
create table books_entries (
    id                bigint generated always as identity primary key,
    organization_id   bigint not null references organizations(id) on delete restrict,
    entry_date        date not null,
    kind              text not null check (kind in ('money_in', 'money_out', 'transfer', 'fee_from_site', 'fee_adjust', 'fee_move', 'correction', 'opening')),
    -- the amount as the admin sees it (a transfer's amount, a payment's amount...)
    amount            numeric(14,2) not null check (amount > 0),
    description       text not null check (trim(description) <> ''),
    category_id       bigint,
    project_id        bigint,
    client_id         bigint,
    supplier_id       bigint,
    employee_id       bigint,
    -- who paid or was paid, when it is none of the above
    counterparty_name text,
    invoice_id        bigint,
    open_item_id      bigint,
    -- set when this entry records a payment (payments): a payment has at most one live entry
    payment_id        bigint,
    -- a fee taken from site money points to the client site payment it was worked out from
    parent_entry_id   bigint,
    -- a correction entry in the open month points to the locked line it corrects (the locked line never changes)
    corrects_entry_id bigint,
    -- a partners line that belongs to one partner; empty: it is split between all partners
    partner_id        bigint,
    -- counts on the partners' statements although no line is on a partners account (lines of the imported history)
    for_partners      boolean not null default false,
    -- an imported line that the source showed on two accounts (a company account and a project's own account):
    -- this copy keeps its account's balance right, and is left out of the money lists and of people's statements
    is_mirror         boolean not null default false,
    fee_percent       numeric(5,2) check (fee_percent between 0 and 100),
    -- a site cost: the fee it was charged at that rate (charged, not collected)
    fee_amount        numeric(14,2) check (fee_amount >= 0),
    -- the voucher or journal number in the source the entry came from
    external_ref      text,
    -- a reversing entry points to the entry it cancels; the cancelled entry gets reversed_at
    reversal_of_id    bigint,
    reversed_at       timestamptz,
    reversed_by       bigint references app_users(id) on delete set null,
    reverse_reason    text,
    import_batch_id   bigint,
    -- where in the imported file the line came from (sheet and row)
    import_source     text,
    -- How the imported books themselves read a line of theirs, kept so that the year they closed shows the same
    -- figures here. All four are empty for an entry made in Books, which follows the rules of Books.
    --   source_label:   the name the imported books gave the line in their money in / money out by category
    --   source_counted: how they counted it in the year's money. On a company account: 'in', 'out' or 'none'.
    --                   On a project's own account: 'opening', 'received', 'paid_out', 'moved' (to the company)
    --                   or 'put_back' (by the company).
    --   source_part:    'history' for a line of the year's books, 'typed' for a line typed after those books were
    --                   closed (the imported books show the two apart, per project), 'calculated' for a line they
    --                   do not keep but work out from another one (a fee on a site cost of the history)
    --   source_line:    the line's own id in the imported books. One line of theirs can be several entries here
    --                   (a transfer is two); they count as one line.
    source_label      text,
    source_counted    text check (source_counted in ('in', 'out', 'none', 'opening', 'received', 'paid_out', 'moved', 'put_back')),
    source_part       text check (source_part in ('history', 'typed', 'calculated')),
    source_line       text,
    created_by        bigint references app_users(id) on delete set null,
    created_at        timestamptz not null default now(),
    constraint books_entries_org_id_key unique (organization_id, id),
    constraint books_entries_category_same_org foreign key (organization_id, category_id) references books_categories(organization_id, id) on delete restrict,
    constraint books_entries_project_same_org foreign key (organization_id, project_id) references projects(organization_id, id) on delete restrict,
    constraint books_entries_client_same_org foreign key (organization_id, client_id) references clients(organization_id, id) on delete restrict,
    constraint books_entries_supplier_same_org foreign key (organization_id, supplier_id) references suppliers(organization_id, id) on delete restrict,
    constraint books_entries_employee_same_org foreign key (organization_id, employee_id) references employees(organization_id, id) on delete restrict,
    constraint books_entries_invoice_same_org foreign key (organization_id, invoice_id) references invoices(organization_id, id) on delete restrict,
    constraint books_entries_open_item_same_org foreign key (organization_id, open_item_id) references books_open_items(organization_id, id) on delete restrict,
    constraint books_entries_payment_same_org foreign key (organization_id, payment_id) references payments(organization_id, id) on delete restrict,
    constraint books_entries_parent_same_org foreign key (organization_id, parent_entry_id) references books_entries(organization_id, id) on delete restrict,
    constraint books_entries_corrects_same_org foreign key (organization_id, corrects_entry_id) references books_entries(organization_id, id) on delete restrict,
    constraint books_entries_partner_same_org foreign key (organization_id, partner_id) references books_partners(organization_id, id) on delete restrict,
    constraint books_entries_reversal_same_org foreign key (organization_id, reversal_of_id) references books_entries(organization_id, id) on delete restrict,
    constraint books_entries_batch_same_org foreign key (organization_id, import_batch_id) references books_import_batches(organization_id, id) on delete restrict,
    constraint books_entries_reversed_fields_together check ((reversed_at is null) = (reverse_reason is null)),
    constraint books_entries_import_fields_together check ((import_batch_id is null) = (import_source is null)),
    constraint books_entries_reversal_is_final check (reversal_of_id is null or reversed_at is null)
);
create unique index books_entries_reversal_key on books_entries(reversal_of_id) where reversal_of_id is not null;
create unique index books_entries_live_payment_key on books_entries(organization_id, payment_id)
    where payment_id is not null and reversal_of_id is null and reversed_at is null;
create unique index books_entries_import_key on books_entries(organization_id, import_batch_id, import_source) where import_batch_id is not null;
create index books_entries_date_idx on books_entries(organization_id, entry_date, id);
create index books_entries_project_idx on books_entries(organization_id, project_id) where project_id is not null;
alter table books_entries enable row level security;

create table books_entry_lines (
    id              bigint generated always as identity primary key,
    organization_id bigint not null references organizations(id) on delete restrict,
    entry_id        bigint not null,
    account_id      bigint not null,
    debit           numeric(14,2) not null default 0,
    credit          numeric(14,2) not null default 0,
    -- tags income and cost lines with their project, for the per-project reports
    project_id      bigint,
    constraint books_entry_lines_org_id_key unique (organization_id, id),
    constraint books_entry_lines_entry_same_org foreign key (organization_id, entry_id) references books_entries(organization_id, id) on delete restrict,
    constraint books_entry_lines_account_same_org foreign key (organization_id, account_id) references books_accounts(organization_id, id) on delete restrict,
    constraint books_entry_lines_project_same_org foreign key (organization_id, project_id) references projects(organization_id, id) on delete restrict,
    constraint books_entry_lines_one_side check (debit >= 0 and credit >= 0 and (debit > 0) <> (credit > 0))
);
create index books_entry_lines_entry_idx on books_entry_lines(entry_id);
create index books_entry_lines_account_idx on books_entry_lines(organization_id, account_id);
alter table books_entry_lines enable row level security;

-- ---- payment and receipt vouchers: the signed paper for one entry ----
create table books_vouchers (
    id                bigint generated always as identity primary key,
    organization_id   bigint not null references organizations(id) on delete restrict,
    voucher_type      text not null check (voucher_type in ('payment', 'receipt')),
    voucher_number    text not null check (trim(voucher_number) <> ''),
    -- the entry this voucher recorded when it was saved. Empty for a receipt made for money already in the books:
    -- that one posts nothing and points at its lines through books_voucher_entries.
    entry_id          bigint,
    party_name        text not null check (trim(party_name) <> ''),
    party_phone       text,
    service           text,
    -- the project written on a receipt made for money already in the books, when it is not the line's own project
    project_id        bigint references projects(id) on delete restrict,
    -- when the company signed with a stored signature from Signatures & Stamps
    company_signer_id bigint,
    created_by        bigint references app_users(id) on delete set null,
    created_at        timestamptz not null default now(),
    cancelled_at      timestamptz,
    cancelled_by      bigint references app_users(id) on delete set null,
    cancel_reason     text,
    constraint books_vouchers_org_id_key unique (organization_id, id),
    constraint books_vouchers_entry_same_org foreign key (organization_id, entry_id) references books_entries(organization_id, id) on delete restrict,
    constraint books_vouchers_signer_same_org foreign key (organization_id, company_signer_id) references document_signers(organization_id, id) on delete restrict
);
create unique index books_vouchers_entry_key on books_vouchers(entry_id);
create unique index books_vouchers_number_key on books_vouchers(organization_id, voucher_type, lower(trim(voucher_number)));
alter table books_vouchers enable row level security;

-- A receipt (or payment voucher) made for lines that are already in the books: it never records the money again.
-- One line, or several money-in lines of the same project and account for a combined receipt.
create table books_voucher_entries (
    voucher_id      bigint not null,
    entry_id        bigint not null,
    organization_id bigint not null references organizations(id) on delete restrict,
    primary key (voucher_id, entry_id),
    constraint books_voucher_entries_voucher_same_org foreign key (organization_id, voucher_id) references books_vouchers(organization_id, id) on delete restrict,
    constraint books_voucher_entries_entry_same_org foreign key (organization_id, entry_id) references books_entries(organization_id, id) on delete restrict
);
create index books_voucher_entries_entry_idx on books_voucher_entries(entry_id);
alter table books_voucher_entries enable row level security;

create table books_voucher_items (
    id              bigint generated always as identity primary key,
    organization_id bigint not null references organizations(id) on delete restrict,
    voucher_id      bigint not null,
    position        integer not null,
    description     text not null check (trim(description) <> ''),
    amount          numeric(14,2) not null check (amount > 0),
    constraint books_voucher_items_voucher_same_org foreign key (organization_id, voucher_id) references books_vouchers(organization_id, id) on delete restrict,
    constraint books_voucher_items_position_key unique (voucher_id, position)
);
alter table books_voucher_items enable row level security;

create table books_voucher_signatures (
    id              bigint generated always as identity primary key,
    organization_id bigint not null references organizations(id) on delete restrict,
    voucher_id      bigint not null,
    -- other_party: the person who paid or was paid, always signed fresh on the pad
    party           text not null check (party in ('other_party', 'company')),
    signer_name     text not null check (trim(signer_name) <> ''),
    -- drawn on the pad (a PNG), or copied from the stored signer at the moment of signing
    image           bytea not null check (octet_length(image) between 1 and 1048576),
    mime_type       text not null default 'image/png' check (mime_type in ('image/png', 'image/jpeg', 'image/webp')),
    signed_at       timestamptz not null default now(),
    constraint books_voucher_signatures_voucher_same_org foreign key (organization_id, voucher_id) references books_vouchers(organization_id, id) on delete restrict,
    constraint books_voucher_signatures_party_key unique (voucher_id, party)
);
alter table books_voucher_signatures enable row level security;

-- the photo or PDF of the paper the voucher was made from, if there was one (kept apart: it is large)
create table books_voucher_photos (
    id              bigint generated always as identity primary key,
    organization_id bigint not null references organizations(id) on delete restrict,
    voucher_id      bigint not null,
    mime_type       text not null,
    file            bytea not null check (octet_length(file) between 1 and 10485760),
    uploaded_at     timestamptz not null default now(),
    constraint books_voucher_photos_voucher_same_org foreign key (organization_id, voucher_id) references books_vouchers(organization_id, id) on delete restrict,
    constraint books_voucher_photos_voucher_key unique (voucher_id)
);
alter table books_voucher_photos enable row level security;

-- ---- bank and Whish statements, and matching them against the books ----
create table books_statements (
    id              bigint generated always as identity primary key,
    organization_id bigint not null references organizations(id) on delete restrict,
    account_id      bigint not null,
    file_name       text not null check (trim(file_name) <> ''),
    period_from     date not null,
    period_to       date not null,
    uploaded_by     bigint references app_users(id) on delete set null,
    uploaded_at     timestamptz not null default now(),
    constraint books_statements_org_id_key unique (organization_id, id),
    constraint books_statements_account_same_org foreign key (organization_id, account_id) references books_accounts(organization_id, id) on delete restrict,
    constraint books_statements_period check (period_to >= period_from)
);
create index books_statements_account_idx on books_statements(organization_id, account_id, period_from);
alter table books_statements enable row level security;

-- the column mapping used last time for an account, so next month's file needs no mapping again
create table books_statement_mappings (
    organization_id bigint not null references organizations(id) on delete restrict,
    account_id      bigint not null,
    mapping         jsonb not null,
    updated_at      timestamptz not null default now(),
    primary key (organization_id, account_id),
    constraint books_statement_mappings_account_same_org foreign key (organization_id, account_id) references books_accounts(organization_id, id) on delete restrict
);
alter table books_statement_mappings enable row level security;

create table books_statement_lines (
    id              bigint generated always as identity primary key,
    organization_id bigint not null references organizations(id) on delete restrict,
    statement_id    bigint not null,
    position        integer not null,
    line_date       date not null,
    -- money in is positive, money out negative, as on the statement
    amount          numeric(14,2) not null check (amount <> 0),
    description     text not null default '',
    status          text not null default 'unmatched' check (status in ('unmatched', 'matched', 'added', 'ignored')),
    matched_line_id bigint,
    constraint books_statement_lines_statement_same_org foreign key (organization_id, statement_id) references books_statements(organization_id, id) on delete cascade,
    constraint books_statement_lines_line_same_org foreign key (organization_id, matched_line_id) references books_entry_lines(organization_id, id) on delete restrict,
    constraint books_statement_lines_match check ((status in ('matched', 'added')) = (matched_line_id is not null))
);
-- a line in the books is matched to at most one statement line
create unique index books_statement_lines_matched_key on books_statement_lines(matched_line_id) where matched_line_id is not null;
create index books_statement_lines_statement_idx on books_statement_lines(statement_id, position);
alter table books_statement_lines enable row level security;

-- ---- small corrections of a month's money in and money out, stated by the imported books ----
-- The imported books state each month's money in and money out, and for a month or two that is a little more or a
-- little less than their own lines add up to. They show the difference as one line, "small book corrections". It is
-- kept here, per month, so that the dashboard shows the same months. Written by the import only.
create table books_month_corrections (
    id              bigint generated always as identity primary key,
    organization_id bigint not null references organizations(id) on delete restrict,
    month           date not null check (month = date_trunc('month', month)::date),
    money_in        numeric(14,2) not null default 0,
    money_out       numeric(14,2) not null default 0,
    import_batch_id bigint,
    created_at      timestamptz not null default now(),
    constraint books_month_corrections_key unique (organization_id, month),
    constraint books_month_corrections_batch_same_org foreign key (organization_id, import_batch_id) references books_import_batches(organization_id, id) on delete restrict
);
alter table books_month_corrections enable row level security;

-- ---- month close. A lock is never deleted: unlocking keeps the row, with who and when ----
create table books_month_locks (
    id              bigint generated always as identity primary key,
    organization_id bigint not null references organizations(id) on delete restrict,
    month           date not null check (month = date_trunc('month', month)::date),
    locked_at       timestamptz not null default now(),
    locked_by       bigint references app_users(id) on delete set null,
    unlocked_at     timestamptz,
    unlocked_by     bigint references app_users(id) on delete set null,
    -- why it was opened again: a month is never reopened without a written reason
    unlock_reason   text,
    constraint books_month_locks_reason check (unlocked_at is null or trim(coalesce(unlock_reason, '')) <> '')
);
create unique index books_month_locks_open_key on books_month_locks(organization_id, month) where unlocked_at is null;
alter table books_month_locks enable row level security;

-- Every lock, reopening and change of the start date, as it happened. Rows are only ever added: the trigger
-- below refuses any change or removal, whoever asks.
create table books_lock_log (
    id              bigint generated always as identity primary key,
    organization_id bigint not null references organizations(id) on delete restrict,
    action          text not null check (action in ('lock', 'reopen', 'start_date')),
    -- the month locked or reopened; empty for a change of the start date
    month           date,
    -- start_date: everything up to this day is locked (empty: the start date was removed)
    locked_through  date,
    reason          text,
    at              timestamptz not null default now(),
    -- kept as plain values, so the log still reads when the user is removed
    user_id         bigint,
    user_name       text,
    constraint books_lock_log_reopen_reason check (action <> 'reopen' or trim(coalesce(reason, '')) <> '')
);
create index books_lock_log_org_idx on books_lock_log(organization_id, id);
alter table books_lock_log enable row level security;

-- ---- company settings for Books ----
create table books_settings (
    organization_id             bigint primary key references organizations(id) on delete restrict,
    -- the fee categories a project's fees post to, by what the project's fees count as. A fee is income when it
    -- is charged.
    contracting_fee_category_id bigint,
    design_fee_category_id      bigint,
    -- receipt vouchers and payment vouchers are numbered apart: PREFIX-0001
    receipt_voucher_prefix      text not null default 'RV' check (receipt_voucher_prefix ~ '^[A-Za-z0-9][A-Za-z0-9_-]{0,19}$'),
    payment_voucher_prefix      text not null default 'PV' check (payment_voucher_prefix ~ '^[A-Za-z0-9][A-Za-z0-9_-]{0,19}$'),
    -- the company's signature, saved once in Signatures & Stamps and put on every receipt and voucher
    default_signer_id           bigint,
    -- Nextudio's own signature (a PNG), saved from the Receipts screen and filled in on every new receipt
    saved_signature             bytea,
    -- how many customers the imported books say they took from the invoicing program they were kept in before
    -- (shown in the sentence on the Customers screen); null: none were imported
    wave_customers              integer check (wave_customers >= 0),
    updated_at                  timestamptz not null default now(),
    constraint books_settings_signer_fk foreign key (organization_id, default_signer_id) references document_signers(organization_id, id) on delete restrict,
    constraint books_settings_contracting_fk foreign key (organization_id, contracting_fee_category_id) references books_categories(organization_id, id) on delete restrict,
    constraint books_settings_design_fk foreign key (organization_id, design_fee_category_id) references books_categories(organization_id, id) on delete restrict
);
alter table books_settings enable row level security;

-- A few words that are the admin's own, kept as they were written and shown inside the screens' own sentences:
-- 'partners shared lines' (what the lines booked for all partners at once are) and 'cash flow accounts' (how the
-- cash flow report names the company's accounts). Filled by the import.
create table books_screen_notes (
    organization_id bigint not null references organizations(id) on delete restrict,
    key             text not null check (key ~ '^[a-z][a-z ]{1,60}$'),
    text            text not null check (char_length(text) between 1 and 500),
    updated_at      timestamptz not null default now(),
    primary key (organization_id, key)
);
alter table books_screen_notes enable row level security;

-- The company's details as printed on every document (invoices, estimates, receipts, vouchers, reports). The app
-- stored only the company's name before; nothing here is in the code, it is typed in settings or filled by the import.
create table books_company_details (
    organization_id bigint primary key references organizations(id) on delete restrict,
    name            text,
    address         text,
    phone           text,
    mobile          text,
    website         text,
    vat_number      text,
    footer          text,
    bank_details    text,
    -- the details as they were first filled in (by the import, or the first time they were saved): "Back to the
    -- original details" puts them back
    original        jsonb,
    updated_at      timestamptz not null default now()
);
alter table books_company_details enable row level security;

-- what a project's fees taken from site money count as (no row: contracting)
create table books_project_settings (
    organization_id bigint not null references organizations(id) on delete restrict,
    project_id      bigint not null,
    fees_count_as   text not null default 'contracting' check (fees_count_as in ('contracting', 'design')),
    -- the kind of project (empty: not said yet)
    project_type    text check (project_type in ('design', 'contracting', 'design_build', 'project_management')),
    -- where the project stands in the lists of projects (empty: after those that have a place, as they were made)
    position        integer check (position >= 0),
    primary key (organization_id, project_id),
    constraint books_project_settings_project_same_org foreign key (organization_id, project_id) references projects(organization_id, id) on delete cascade
);
alter table books_project_settings enable row level security;

-- the statement sheet of an account in the books that were imported, as it was there (rows of cells): shown as
-- the account's full statement of that closed year
create table books_account_sheets (
    organization_id bigint not null references organizations(id) on delete restrict,
    account_id      bigint not null,
    rows            jsonb not null check (jsonb_typeof(rows) = 'array'),
    created_at      timestamptz not null default now(),
    primary key (organization_id, account_id),
    constraint books_account_sheets_account_same_org foreign key (organization_id, account_id) references books_accounts(organization_id, id) on delete cascade
);
alter table books_account_sheets enable row level security;

-- ---- the fee invoice of a project: the fees charged on its site costs, made official, then paid ----
create table books_fee_invoices (
    id                bigint generated always as identity primary key,
    organization_id   bigint not null references organizations(id) on delete restrict,
    project_id        bigint not null,
    invoice_number    text not null check (trim(invoice_number) <> ''),
    issued_on         date not null,
    charged_total     numeric(14,2) not null check (charged_total > 0),
    discount_kind     text not null default 'none' check (discount_kind in ('none', 'amount', 'round5')),
    discount_amount   numeric(14,2) not null default 0 check (discount_amount >= 0),
    total             numeric(14,2) not null check (total > 0),
    -- the entry that took the discount off the fee income (only when income is counted when charged)
    discount_entry_id bigint,
    -- the "fee taken from site money" that paid it
    payment_entry_id  bigint,
    created_by        bigint references app_users(id) on delete set null,
    created_at        timestamptz not null default now(),
    cancelled_at      timestamptz,
    cancelled_by      bigint references app_users(id) on delete set null,
    cancel_reason     text,
    constraint books_fee_invoices_org_id_key unique (organization_id, id),
    constraint books_fee_invoices_total check (total = charged_total - discount_amount),
    constraint books_fee_invoices_project_same_org foreign key (organization_id, project_id) references projects(organization_id, id) on delete restrict,
    constraint books_fee_invoices_discount_same_org foreign key (organization_id, discount_entry_id) references books_entries(organization_id, id) on delete restrict,
    constraint books_fee_invoices_payment_same_org foreign key (organization_id, payment_entry_id) references books_entries(organization_id, id) on delete restrict
);
create unique index books_fee_invoices_number_key on books_fee_invoices(organization_id, lower(trim(invoice_number)));
alter table books_fee_invoices enable row level security;

-- the site costs on a fee invoice. A site cost is on one live fee invoice at most: cancelling the invoice removes its rows.
create table books_fee_invoice_entries (
    entry_id        bigint primary key,
    organization_id bigint not null references organizations(id) on delete restrict,
    fee_invoice_id  bigint not null,
    base_amount     numeric(14,2) not null,
    fee_percent     numeric(5,2) not null,
    fee_amount      numeric(14,2) not null,
    constraint books_fee_invoice_entries_invoice_same_org foreign key (organization_id, fee_invoice_id) references books_fee_invoices(organization_id, id) on delete restrict,
    constraint books_fee_invoice_entries_entry_same_org foreign key (organization_id, entry_id) references books_entries(organization_id, id) on delete restrict
);
create index books_fee_invoice_entries_invoice_idx on books_fee_invoice_entries(fee_invoice_id);
alter table books_fee_invoice_entries enable row level security;

-- ---- what Books knows about a supplier, beside the shared suppliers table (which Site Accounts also uses) ----
create table books_supplier_details (
    supplier_id         bigint primary key,
    organization_id     bigint not null references organizations(id) on delete restrict,
    -- the supplier's class in the chart of accounts
    code                text,
    email               text,
    -- a recurring provider paid every month (kept out of salaries)
    is_monthly_provider boolean not null default false,
    monthly_amount      numeric(14,2) check (monthly_amount >= 0),
    -- the money-out category its monthly payment posts to
    category_id         bigint,
    -- what a monthly provider does, in a few words (shown in the list of monthly service providers)
    monthly_service     text check (char_length(monthly_service) <= 200),
    -- where the supplier's card came from: 'import' (the imported, locked books) or 'books' (added on the
    -- Suppliers screen); null: a supplier the app already had. edited_at: last saved from the Suppliers screen.
    origin              text check (origin in ('import', 'books')),
    edited_at           timestamptz,
    constraint books_supplier_details_supplier_same_org foreign key (organization_id, supplier_id) references suppliers(organization_id, id) on delete cascade,
    constraint books_supplier_details_category_same_org foreign key (organization_id, category_id) references books_categories(organization_id, id) on delete restrict
);
alter table books_supplier_details enable row level security;

-- ---- what Books knows about a customer, beside the shared clients table: its class in the chart of accounts.
-- A client who is also a supplier has one card of each (a client and a supplier); the two are never merged.
create table books_customer_details (
    client_id       bigint primary key,
    organization_id bigint not null references organizations(id) on delete restrict,
    code            text,
    constraint books_customer_details_client_same_org foreign key (organization_id, client_id) references clients(organization_id, id) on delete cascade
);
alter table books_customer_details enable row level security;

-- ---- the projects written on a customer's card, in the card's own order. A project has one client in the app,
-- but the imported books can name one project on the cards of two customers: both cards list it. Projects and
-- invoices made afterwards are read from the app itself and need no row here.
create table books_customer_projects (
    client_id       bigint not null,
    project_id      bigint not null,
    organization_id bigint not null references organizations(id) on delete restrict,
    position        integer not null,
    primary key (client_id, project_id),
    constraint books_customer_projects_client_same_org foreign key (organization_id, client_id) references clients(organization_id, id) on delete cascade,
    constraint books_customer_projects_project_same_org foreign key (organization_id, project_id) references projects(organization_id, id) on delete cascade
);
create index books_customer_projects_org_idx on books_customer_projects(organization_id, client_id, position);
alter table books_customer_projects enable row level security;

-- ---- what Books knows about an employee, beside the shared employees table (the role is the employee's position
-- there): the code in the chart of accounts, the status as the accounts keep it, the start date, the phone and
-- the social security number. origin: 'import' (the imported, locked books) or 'books' (added on the Employees
-- screen); null: an employee the app already had.
create table books_employee_details (
    employee_id     bigint primary key,
    organization_id bigint not null references organizations(id) on delete restrict,
    code            text,
    status          text check (status in ('Active', 'On leave', 'Left')),
    start_date      date,
    phone           text check (char_length(phone) <= 50),
    nssf_number     text check (char_length(nssf_number) <= 50),
    origin          text check (origin in ('import', 'books')),
    constraint books_employee_details_employee_same_org foreign key (organization_id, employee_id) references employees(organization_id, id) on delete cascade
);
alter table books_employee_details enable row level security;

-- ---- corrections: the original entry is reversed, never overwritten, and a replacement is posted ----
create table books_corrections (
    id                   bigint generated always as identity primary key,
    organization_id      bigint not null references organizations(id) on delete restrict,
    original_entry_id    bigint not null,
    replacement_entry_id bigint not null,
    -- what changed: { field: { from, to } }
    changes              jsonb not null,
    created_by           bigint references app_users(id) on delete set null,
    created_at           timestamptz not null default now(),
    -- Undo: the replacement was reversed and the original values posted again as restored_entry_id
    undone_at            timestamptz,
    undone_by            bigint references app_users(id) on delete set null,
    restored_entry_id    bigint,
    constraint books_corrections_original_same_org foreign key (organization_id, original_entry_id) references books_entries(organization_id, id) on delete restrict,
    constraint books_corrections_replacement_same_org foreign key (organization_id, replacement_entry_id) references books_entries(organization_id, id) on delete restrict,
    constraint books_corrections_restored_same_org foreign key (organization_id, restored_entry_id) references books_entries(organization_id, id) on delete restrict
);
create unique index books_corrections_original_key on books_corrections(original_entry_id);
create unique index books_corrections_replacement_key on books_corrections(replacement_entry_id);
create index books_corrections_org_idx on books_corrections(organization_id, created_at);
alter table books_corrections enable row level security;

-- ---- the rules the database keeps by itself, whatever the program does ----

create function books_date_is_locked(org bigint, day date) returns boolean
language sql stable as $$
    select coalesce((select o.books_locked_through >= day from organizations o where o.id = org), false)
        or exists (select 1 from books_month_locks l
                   where l.organization_id = org and l.month = date_trunc('month', day)::date and l.unlocked_at is null)
$$;

-- Only the 2026 import sets this, for its own transaction, to load the history of the locked months.
create function books_locks_bypassed() returns boolean
language sql stable as $$
    select coalesce(current_setting('books.import_in_progress', true), '') = 'on'
$$;

-- Entries: never deleted; never changed, except being marked reversed once (and a removed user's id
-- becoming empty); nothing new or reversed inside a locked period.
create function books_entries_guard() returns trigger
language plpgsql as $$
begin
    if tg_op = 'DELETE' then
        raise exception 'BOOKS_IMMUTABLE: a Books entry is never deleted; reverse it instead';
    end if;
    if tg_op = 'UPDATE' then
        if (to_jsonb(new) - 'reversed_at' - 'reversed_by' - 'reverse_reason' - 'created_by')
               is distinct from (to_jsonb(old) - 'reversed_at' - 'reversed_by' - 'reverse_reason' - 'created_by')
           or (new.created_by is distinct from old.created_by and new.created_by is not null)
           or (old.reversed_at is not null and (new.reversed_at is distinct from old.reversed_at
                                                or new.reverse_reason is distinct from old.reverse_reason
                                                or (new.reversed_by is distinct from old.reversed_by and new.reversed_by is not null))) then
            raise exception 'BOOKS_IMMUTABLE: a posted Books entry cannot be changed; reverse it instead';
        end if;
        if new.reversed_at is not distinct from old.reversed_at then
            return new;
        end if;
    end if;
    if not books_locks_bypassed() and books_date_is_locked(new.organization_id, new.entry_date) then
        raise exception 'BOOKS_PERIOD_LOCKED: % is in a locked period', new.entry_date;
    end if;
    return new;
end
$$;
create trigger books_entries_guard before insert or update or delete on books_entries
    for each row execute function books_entries_guard();

create function books_entry_lines_guard() returns trigger
language plpgsql as $$
declare
    day date;
begin
    if tg_op <> 'INSERT' then
        raise exception 'BOOKS_IMMUTABLE: a Books entry line is never changed or deleted; reverse the entry instead';
    end if;
    select entry_date into day from books_entries where id = new.entry_id;
    if not books_locks_bypassed() and books_date_is_locked(new.organization_id, day) then
        raise exception 'BOOKS_PERIOD_LOCKED: % is in a locked period', day;
    end if;
    return new;
end
$$;
create trigger books_entry_lines_guard before insert or update or delete on books_entry_lines
    for each row execute function books_entry_lines_guard();

-- Checked at COMMIT, once every line of the transaction is in: an entry has at least two lines, and its
-- debits equal its credits. A transaction that breaks this is refused as a whole.
create function books_entry_must_balance() returns trigger
language plpgsql as $$
declare
    eid bigint;
    total_debit numeric;
    total_credit numeric;
    line_count integer;
begin
    if tg_table_name = 'books_entries' then
        eid := new.id;
    else
        eid := new.entry_id;
    end if;
    select coalesce(sum(debit), 0), coalesce(sum(credit), 0), count(*)
      into total_debit, total_credit, line_count
      from books_entry_lines where entry_id = eid;
    if line_count < 2 or total_debit <> total_credit then
        raise exception 'BOOKS_UNBALANCED: entry % has % lines, debits % and credits %', eid, line_count, total_debit, total_credit;
    end if;
    return null;
end
$$;
create constraint trigger books_entries_balanced after insert on books_entries
    deferrable initially deferred for each row execute function books_entry_must_balance();
create constraint trigger books_entry_lines_balanced after insert on books_entry_lines
    deferrable initially deferred for each row execute function books_entry_must_balance();

-- The lock log is append-only: no row is ever changed or removed, whoever asks.
create function books_lock_log_guard() returns trigger
language plpgsql as $$
begin
    raise exception 'BOOKS_IMMUTABLE: the lock log is never changed or deleted';
end
$$;
create trigger books_lock_log_guard before update or delete on books_lock_log
    for each row execute function books_lock_log_guard();
create trigger books_lock_log_no_truncate before truncate on books_lock_log
    for each statement execute function books_lock_log_guard();

-- Vouchers keep what was signed: never deleted, only ever marked cancelled once. Items and signatures are
-- written with the voucher and never changed. The line a voucher stands on can move: when that line is
-- corrected, the voucher follows to the corrected line (entry_id), so a receipt always has its money behind it.
create function books_vouchers_guard() returns trigger
language plpgsql as $$
begin
    if tg_op = 'DELETE' then
        raise exception 'BOOKS_IMMUTABLE: a voucher is never deleted; cancel it instead';
    end if;
    if (to_jsonb(new) - 'cancelled_at' - 'cancelled_by' - 'cancel_reason' - 'created_by' - 'entry_id')
           is distinct from (to_jsonb(old) - 'cancelled_at' - 'cancelled_by' - 'cancel_reason' - 'created_by' - 'entry_id')
       or (new.created_by is distinct from old.created_by and new.created_by is not null)
       or (old.cancelled_at is not null and (new.cancelled_at is distinct from old.cancelled_at
                                             or new.cancel_reason is distinct from old.cancel_reason
                                             or (new.cancelled_by is distinct from old.cancelled_by and new.cancelled_by is not null))) then
        raise exception 'BOOKS_IMMUTABLE: a voucher cannot be changed; cancel it instead';
    end if;
    return new;
end
$$;
create trigger books_vouchers_guard before update or delete on books_vouchers
    for each row execute function books_vouchers_guard();

create function books_written_once_guard() returns trigger
language plpgsql as $$
begin
    raise exception 'BOOKS_IMMUTABLE: % rows are never changed or deleted', tg_table_name;
end
$$;
create trigger books_voucher_items_guard before update or delete on books_voucher_items
    for each row execute function books_written_once_guard();
create trigger books_voucher_signatures_guard before update or delete on books_voucher_signatures
    for each row execute function books_written_once_guard();
create trigger books_voucher_photos_guard before update or delete on books_voucher_photos
    for each row execute function books_written_once_guard();

-- ---- invoices and estimates written in Books: what the shared invoices / estimates tables do not hold.
-- One row for an invoice or for an estimate, never both. The imported invoices also keep here how the imported
-- books showed them (their old number, the note and the date in the list, the client's name as written there).
create table books_paper_details (
    id                            bigint generated always as identity primary key,
    organization_id               bigint not null references organizations(id) on delete restrict,
    invoice_id                    bigint unique,
    estimate_id                   bigint unique,
    po_number                     text,
    discount_name                 text,
    -- "Notes / Terms" at the bottom of the paper, and its footer line
    memo                          text,
    footer                        text,
    -- the "Acceptance & Signatures" page and who signs it
    accept                        boolean not null default false,
    client_representative_name    text,
    client_representative_title   text,
    nextudio_representative_name  text,
    nextudio_representative_title text,
    -- the company's e-signature as it was when the paper was signed (a data URL); null: not signed
    signature_image               text,
    -- an invoice loaded by the import: it is never deleted here
    imported                      boolean not null default false,
    wave_ref                      text,
    list_note                     text,
    -- the date the imported books show when it is not a full date (a year alone, or nothing)
    date_label                    text,
    date_guessed                  boolean not null default false,
    -- the invoice an estimate became, kept when that invoice is deleted later (the estimate still names it)
    became_invoice                text,
    client_label                  text,
    -- the fee invoice of a project account this invoice was made official for
    fee_invoice_id                bigint references books_fee_invoices(id) on delete set null,
    -- the dates that fee invoice was made for (the period picked on the screen)
    fee_from                      date,
    fee_to                        date,
    created_at                    timestamptz not null default now(),
    constraint books_paper_details_one_paper check ((invoice_id is null) <> (estimate_id is null)),
    constraint books_paper_details_invoice_same_org foreign key (organization_id, invoice_id) references invoices(organization_id, id) on delete cascade,
    constraint books_paper_details_estimate_fk foreign key (estimate_id) references estimates(id) on delete cascade
);
create index books_paper_details_org_idx on books_paper_details(organization_id);
alter table books_paper_details enable row level security;
