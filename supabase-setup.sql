-- ============================================================
-- Clean Voice — Supabase Schema Setup
-- Run this in Supabase SQL Editor (https://supabase.com/dashboard/project/kmzmpvabrtdhfxutqfgd/sql/new)
--
-- Security model:
--   * RLS is ON for both tables.
--   * SECURITY DEFINER functions NEVER accept a user id from the caller.
--     They derive auth.uid() internally, so a caller can only ever touch
--     their own row, even though the function runs with elevated privileges.
--   * Self-referral and double-referral are rejected server-side.
--   * Functions are executable by authenticated users only (not anon).
-- ============================================================

-- Profiles table (one row per user, created on signup)
create table if not exists profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  plan text not null default 'free' check (plan in ('free', 'pro', 'studio')),
  is_subscriber boolean not null default false,
  referral_code text unique,
  referred_by text,
  bonus_uses int not null default 0,
  created_at timestamptz default now()
);

-- Usage tracking (one row per user per month)
create table if not exists usage (
  user_id uuid references auth.users(id) on delete cascade,
  month text not null,
  count int not null default 0,
  primary key (user_id, month)
);

-- Enable Row Level Security
alter table profiles enable row level security;
alter table usage enable row level security;

-- Profiles: users can only read/update their own row
drop policy if exists "profiles_read_own" on profiles;
create policy "profiles_read_own"
  on profiles for select
  using (auth.uid() = id);

drop policy if exists "profiles_update_own" on profiles;
create policy "profiles_update_own"
  on profiles for update
  using (auth.uid() = id);

-- Usage: users can only read their own rows
drop policy if exists "usage_read_own" on usage;
create policy "usage_read_own"
  on usage for select
  using (auth.uid() = user_id);

-- ============================================================
-- Functions (SECURITY DEFINER = elevated privileges)
-- IMPORTANT: no function takes a user id parameter. Each derives
-- auth.uid() itself so callers cannot act on other users' rows.
-- ============================================================

-- Increment the caller's usage count for a given month by 1.
create or replace function increment_usage(p_month text)
returns void
language sql
security definer
set search_path = public
as $$
  insert into usage (user_id, month, count)
  values (auth.uid(), p_month, 1)
  on conflict (user_id, month)
  do update set count = usage.count + 1;
$$;

-- Get usage info for the caller.
create or replace function get_usage()
returns table (
  used int,
  limit_val int,
  plan text,
  is_subscriber boolean,
  bonus_uses int,
  referral_code text
)
language plpgsql
security definer
set search_path = public
as $$
declare
  current_month text := to_char(now(), 'YYYY-MM');
begin
  return query
  select
    coalesce(u.count, 0) as used,
    6 as limit_val,
    coalesce(p.plan, 'free') as plan,
    coalesce(p.is_subscriber, false) as is_subscriber,
    coalesce(p.bonus_uses, 0) as bonus_uses,
    coalesce(p.referral_code, '') as referral_code
  from profiles p
  left join usage u on u.user_id = p.id and u.month = current_month
  where p.id = auth.uid();
end;
$$;

-- Set the caller's plan ('free' | 'pro' | 'studio').
-- In production, this is called by a server-side Stripe/Paddle webhook,
-- never directly by the client with a privileged plan.
create or replace function set_plan(p_plan text)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if p_plan not in ('free', 'pro', 'studio') then
    raise exception 'invalid plan';
  end if;
  update profiles
  set plan = p_plan,
      is_subscriber = (p_plan <> 'free')
  where id = auth.uid();
end;
$$;

-- Apply a referral code for the caller. Guards:
--   * self-referral (referrer == caller) -> invalid
--   * double-referral (caller already has referred_by) -> already_referred
--   * unknown code -> invalid_code
-- Rewards: caller (new user) +25 bonus uses, referrer +5.
create or replace function apply_referral(p_code text)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  referrer_id uuid;
  caller_plan text;
  current_used int;
  current_month text := to_char(now(), 'YYYY-MM');
begin
  -- Normalize and find the referrer
  select id into referrer_id
  from profiles
  where referral_code = upper(p_code);

  if not found then
    return 'invalid_code';
  end if;

  if referrer_id = auth.uid() then
    return 'invalid_code'; -- self-referral
  end if;

  -- Single-use: only the first referral counts for the caller
  if exists (select 1 from profiles where id = auth.uid() and referred_by is not null) then
    return 'already_referred';
  end if;

  -- Give the caller 25 bonus uses
  update profiles
  set bonus_uses = bonus_uses + 25, referred_by = upper(p_code)
  where id = auth.uid();

  -- Give the referrer 5 bonus uses
  update profiles
  set bonus_uses = bonus_uses + 5
  where id = referrer_id;

  return 'ok';
end;
$$;

-- Auto-create a profile row when a new user signs up
create or replace function handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  ref_code text;
begin
  -- Generate a unique 8-char referral code
  loop
    ref_code := upper(substr(md5(new.id::text || clock_timestamp()::text), 1, 8));
    begin
      insert into profiles (id, referral_code) values (new.id, ref_code);
      exit;
    exception when unique_violation then
      -- try again with a different code
    end;
  end loop;
  return new;
end;
$$;

-- Trigger to auto-create profile on signup
drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute procedure handle_new_user();

-- ============================================================
-- Lock down EXECUTE: only authenticated users may call the RPCs.
-- ============================================================
revoke execute on function increment_usage(text) from public, anon;
grant execute on function increment_usage(text) to authenticated;

revoke execute on function get_usage() from public, anon;
grant execute on function get_usage() to authenticated;

revoke execute on function set_plan(text) from public, anon;
grant execute on function set_plan(text) to authenticated;

revoke execute on function apply_referral(text) from public, anon;
grant execute on function apply_referral(text) to authenticated;
