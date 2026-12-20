-- A line item can be marked free: it shows "Free" instead of a price on the estimate and the invoice.
alter table estimate_items add column is_free boolean not null default false;
alter table estimate_items add constraint estimate_items_free_has_no_price check (not is_free or unit_price = 0);

alter table invoice_items add column is_free boolean not null default false;
alter table invoice_items add constraint invoice_items_free_has_no_price check (not is_free or unit_price = 0);