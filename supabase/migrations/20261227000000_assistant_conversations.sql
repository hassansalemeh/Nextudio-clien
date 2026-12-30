-- AI assistant: saved chats, shared by the admins of a company (like a chat app).
-- Each chat shows who started it; each question shows who asked it.

create table assistant_conversations (
    id                 bigint generated always as identity primary key,
    organization_id    bigint not null references organizations(id) on delete restrict,
    created_by_user_id bigint not null references app_users(id) on delete restrict,
    title              text not null,
    created_at         timestamptz not null default now(),
    updated_at         timestamptz not null default now(),
    deleted_at         timestamptz -- a deleted chat is hidden, never erased (the logs still point to its questions)
);

-- Fast "latest chats of this company"
create index assistant_conversations_org_updated_idx on assistant_conversations(organization_id, updated_at desc);

create table assistant_messages (
    id              bigint generated always as identity primary key,
    conversation_id bigint not null references assistant_conversations(id) on delete restrict,
    role            text not null check (role in ('user', 'assistant')),
    content         text not null,
    sources         jsonb not null default '[]'::jsonb, -- the source chips under an answer
    user_id         bigint references app_users(id) on delete restrict, -- who asked (only for 'user' messages)
    created_at      timestamptz not null default now()
);

-- Fast "all messages of this chat, in order"
create index assistant_messages_conversation_idx on assistant_messages(conversation_id, id);

alter table assistant_conversations enable row level security;
alter table assistant_messages enable row level security;