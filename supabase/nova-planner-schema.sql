-- NOVA PLANNER DATABASE
-- Run this in Supabase SQL Editor in the SAME project used by Nova Kitchen.
-- Existing kitchen_inventory / nova_tasks tables are not changed.

create extension if not exists pgcrypto;

create table if not exists public.planner_tasks (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  title text not null,
  notes text not null default '',
  due_date date,
  estimated_hours numeric(6,2),
  priority text not null default 'medium' check (priority in ('low','medium','high')),
  category text not null default 'Other',
  is_done boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.planner_recurring (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  name text not null,
  day_of_week integer not null check (day_of_week between 0 and 6),
  start_time time not null,
  end_time time not null,
  created_at timestamptz not null default now(),
  check (end_time > start_time)
);

create table if not exists public.planner_events (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  title text not null,
  event_type text not null default 'planned_session'
    check (event_type in ('fixed_event','planned_session')),
  starts_at timestamptz not null,
  ends_at timestamptz not null,
  task_id uuid references public.planner_tasks(id) on delete set null,
  notes text not null default '',
  created_at timestamptz not null default now(),
  check (ends_at > starts_at)
);

create table if not exists public.planner_proposals (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  title text not null,
  proposal jsonb not null,
  status text not null default 'pending'
    check (status in ('pending','approved','rejected')),
  created_at timestamptz not null default now()
);

create table if not exists public.planner_preferences (
  user_id uuid primary key references auth.users(id) on delete cascade,
  preferences jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);

create index if not exists planner_tasks_user_due_idx
  on public.planner_tasks(user_id, due_date);
create index if not exists planner_recurring_user_day_idx
  on public.planner_recurring(user_id, day_of_week);
create index if not exists planner_events_user_start_idx
  on public.planner_events(user_id, starts_at);
create index if not exists planner_proposals_user_status_idx
  on public.planner_proposals(user_id, status);

alter table public.planner_tasks enable row level security;
alter table public.planner_recurring enable row level security;
alter table public.planner_events enable row level security;
alter table public.planner_proposals enable row level security;
alter table public.planner_preferences enable row level security;

drop policy if exists "Users manage their planner tasks" on public.planner_tasks;
create policy "Users manage their planner tasks" on public.planner_tasks
  for all to authenticated using (auth.uid() = user_id) with check (auth.uid() = user_id);

drop policy if exists "Users manage their planner recurring" on public.planner_recurring;
create policy "Users manage their planner recurring" on public.planner_recurring
  for all to authenticated using (auth.uid() = user_id) with check (auth.uid() = user_id);

drop policy if exists "Users manage their planner events" on public.planner_events;
create policy "Users manage their planner events" on public.planner_events
  for all to authenticated using (auth.uid() = user_id) with check (auth.uid() = user_id);

drop policy if exists "Users manage their planner proposals" on public.planner_proposals;
create policy "Users manage their planner proposals" on public.planner_proposals
  for all to authenticated using (auth.uid() = user_id) with check (auth.uid() = user_id);

drop policy if exists "Users manage their planner preferences" on public.planner_preferences;
create policy "Users manage their planner preferences" on public.planner_preferences
  for all to authenticated using (auth.uid() = user_id) with check (auth.uid() = user_id);
