-- AI assistant, document search: the two tables of the ingestion pipeline.
--
--   project_files   the catalogue: which documents were uploaded, for which project
--   file_chunks     the searchable pieces: each document is cut into chunks, and each chunk
--                   keeps its text next to its vector (the numbers that capture its meaning)
--
-- Nothing existing is changed: one extension, two new tables, no row written.

-- pgvector: adds the "vector" column type and the nearest-vector search to Postgres.
-- Named schema, so it lands in the same place whatever schema the migration is run for.
create extension if not exists vector with schema public;

create table project_files (
    id                  bigint generated always as identity primary key, -- the document's id
    organization_id     bigint not null references organizations(id) on delete restrict,
    project_id          bigint not null,
    name                text not null check (char_length(name) between 1 and 255), -- the file name
    type                text not null check (type in ('pdf', 'docx', 'xlsx')),
    size_bytes          bigint not null check (size_bytes >= 0),
    uploaded_by_user_id bigint not null references app_users(id) on delete restrict,
    uploaded_at         timestamptz not null default now(),

    -- the project must belong to the SAME company as the file
    constraint project_files_project_fk foreign key (organization_id, project_id)
        references projects (organization_id, id) on delete restrict,
    -- lets a chunk say "my file must belong to MY company" (below)
    constraint project_files_org_id_key unique (organization_id, id)
);

-- Fast "all the files of this project"
create index project_files_project_idx on project_files (organization_id, project_id);

create table file_chunks (
    id              bigint generated always as identity primary key,
    -- The isolation rule: among all the chunks of all the companies, a search only ever reads its own company's
    organization_id bigint not null references organizations(id) on delete restrict,
    file_id         bigint not null,
    chunk_number    integer not null check (chunk_number >= 0), -- the chunk's position in its file: keeps the order, and lets an answer point back to its source
    content         text not null, -- the chunk's raw text
    embedding       vector(1024), -- the chunk's vector (1024 numbers: the size the embedding model bge-m3 produces); empty until it is computed

    constraint file_chunks_file_number_key unique (file_id, chunk_number),
    -- the file must belong to the SAME company as the chunk; deleting a file deletes its chunks (they are only a copy of its text)
    constraint file_chunks_file_fk foreign key (organization_id, file_id)
        references project_files (organization_id, id) on delete cascade
);

-- Fast "the chunks of this company", the first filter of every search.
-- No vector index yet: with the company filter first, the search compares the question with that company's chunks
-- one by one, which is exact and fast at this size. An approximate index (HNSW) is for hundreds of thousands of chunks.
create index file_chunks_org_file_idx on file_chunks (organization_id, file_id);

alter table project_files enable row level security;
alter table file_chunks enable row level security;