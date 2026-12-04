-- Expense Tracker — run this once in Supabase → SQL Editor → New query → Run.

create table if not exists public.tx (
  user_id    uuid not null default auth.uid() references auth.users (id) on delete cascade,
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
  manual     boolean not null default false,
  ignored    boolean not null default false,
  updated_at timestamptz not null default now(),
  primary key (user_id, msg_id)
);

create index if not exists tx_user_date_idx on public.tx (user_id, date);

-- Row-level security: a signed-in user can only ever see or change their own rows.
alter table public.tx enable row level security;

drop policy if exists "own rows" on public.tx;
create policy "own rows" on public.tx
  for all
  to authenticated
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

-- Live updates, so an edit on the phone appears on the laptop without a refresh.
do $$
begin
  alter publication supabase_realtime add table public.tx;
exception
  when duplicate_object then null;
  when undefined_object then null;
end $$;
