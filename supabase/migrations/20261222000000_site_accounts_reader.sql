-- The receipt reader: may this company's receipt photos be sent to the AI service to be read?
-- Off for every company until its admin agrees. To turn it on for one company:
--   update organizations set site_accounts_reader_enabled = true where name = '<company name>';

alter table organizations add column site_accounts_reader_enabled boolean not null default false;