-- Books: Edit on a line that came with the import.
--
-- The corrected version of an imported line is a new line: it is not a row of the import, so it has no
-- import_batch_id and (books_entries_import_fields_together) no import_source either. import_source is where an
-- imported line keeps the type its books gave it, so the corrected version keeps that type here instead.
--
-- One nullable column and nothing else: no row has to be written again. Null on every line as it was loaded (its
-- type is still read from import_source) and on every line made in Books.
alter table books_entries add column source_type text check (char_length(source_type) <= 300);
