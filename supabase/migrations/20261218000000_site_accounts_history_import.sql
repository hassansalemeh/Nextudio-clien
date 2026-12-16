-- Site Accounts: what loading earlier history (from the previous accounting software) needs.
--
-- 1. A free-text note on a bill, for the accountant's own description of the entry.
-- 2. A batch label on everything a load creates, so one load can be found again and taken back out as a
--    whole (server/src/scripts/import-site-history.ts). Rows entered through the page have no label.

alter table site_expenses     add column note text;
alter table site_expenses     add column import_batch text;
alter table supplier_payments add column import_batch text;

create index site_expenses_import_batch_idx     on site_expenses(import_batch)     where import_batch is not null;
create index supplier_payments_import_batch_idx on supplier_payments(import_batch) where import_batch is not null;
