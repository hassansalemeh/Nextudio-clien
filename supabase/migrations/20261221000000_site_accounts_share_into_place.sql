-- Site Accounts: when the company's share is taken from a site, the same step can put it into one
-- of the places the company keeps its own money (its safe, Whish, the bank). That creates one entry
-- in that place, tied to the site entry it came from, so the two can never drift apart:
-- cancelling the share on the site cancels this entry too.
alter table account_book_entries add column site_money_entry_id bigint references site_money_entries(id) on delete restrict;
create unique index account_book_entries_site_money_entry_key on account_book_entries(site_money_entry_id) where site_money_entry_id is not null;
