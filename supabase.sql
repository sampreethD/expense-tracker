-- Expense Tracker schema (already applied to project pyzujvowasfujywidlqm).
-- Kept in the repo for reference and for rebuilding elsewhere.

create table if not exists public.tx (
  user_id    uuid not null,                    -- derived from the Google subject by the Edge Function
  msg_id     text not null,
  date       date not null,
  amount     numeric(14,2),
  type       text not null check (type in ('Debit','Credit')),
  merchant   text default '',
  category   text default 'Other',
  account    text default '',
  method     text default '',
  ref        text default '',
  subject    text default '',
  manual     boolean not null default false,   -- set when you edit a row by hand
  ignored    boolean not null default false,   -- set when you hide a row
  updated_at timestamptz not null default now(),
  primary key (user_id, msg_id)
);

create index if not exists tx_user_date_idx on public.tx (user_id, date);

-- The Edge Function writes with the service role and derives user_id itself, so rows do
-- not need an auth.users entry. Row-level security stays on: nothing else can read them.
alter table public.tx enable row level security;

do $$
begin
  alter publication supabase_realtime add table public.tx;
exception
  when duplicate_object then null;
  when undefined_object then null;
end $$;
