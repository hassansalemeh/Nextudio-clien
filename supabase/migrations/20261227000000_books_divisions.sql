-- Books (FEAT-09): construction divisions for site costs.
--
-- Three nullable columns and nothing else: no row has to be written again, and books that were already loaded stay
-- as they are (every line reads "not set" and its division is worked out when it is shown).

-- The division of a payment, kept only once somebody chose it:
--   null   not set: the division is worked out when the line is shown (the supplier's service, then the words of
--          the line, then general requirements)
--   ''     set to "none" on a line of the imported closed books: it is not worked out any more
--   '09'   the two digits of the division
alter table books_entries add column division text check (division ~ '^([0-9]{2})?$');

-- A project's own account whose site costs are sorted by division (null: they are not)
alter table books_accounts add column by_division boolean
    constraint books_accounts_by_division_only_for_project check (by_division is null or (kind = 'money' and project_id is not null));

-- Names (separated by commas) of who is paid for work that spans the divisions, a main contractor: a site cost
-- paid to one of them, or a line the imported books typed under such a name, is left "Not assigned" instead of
-- being put under general requirements. Typed by the admin or filled by the import; never in the code.
alter table books_settings add column division_unassigned text check (char_length(division_unassigned) <= 200);
