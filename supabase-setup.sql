-- ============================================================
-- Clean Voice — Supabase Schema Setup
-- Run this in Supabase SQL Editor (https://supabase.com/dashboard/project/kmzmpvabrtdhfxutqfgd/sql/new)
-- ============================================================

-- Profiles table (one row per user, created on signup)
create table if not exists profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  is_subscriber boolean default false,
  referral_code text unique,
  referred_by text,
  bonus_uses int default 0,
  created_at timestamptz default now()
);

-- Usage tracking (one row per user per month)
create table if not exists usage (
  user_id uuid references auth.users(id) on delete cascade,
  month text not null,
  count int default 0,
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
-- Functions (run as SECURITY DEFINER = elevated privileges)
-- ============================================================

-- Increment usage count by 1 for a user in a given month
create or replace function increment_usage(p_user_id uuid, p_month text)
returns void
language sql
security definer
set search_path = public
as $$
  insert into usage (user_id, month, count)
  values (p_user_id, p_month, 1)
  on conflict (user_id, month)
  do update set count = usage.count + 1;
$$;

-- Get usage info for a user
create or replace function get_usage(p_user_id uuid)
returns table (
  used int,
  limit_val int,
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
    coalesce(p.is_subscriber, false) as is_subscriber,
    coalesce(p.bonus_uses, 0) as bonus_uses,
    coalesce(p.referral_code, '') as referral_code
  from profiles p
  left join usage u on u.user_id = p.id and u.month = current_month
  where p.id = p_user_id;
end;
$$;

-- Apply a referral code (gives referrer 5 bonus, new user 25 bonus)
create or replace function apply_referral(p_user_id uuid, p_code text)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  referrer_id uuid;
begin
  -- Find the referrer
  select id into referrer_id from profiles where referral_code = p_code;
  if not found then
    return 'invalid_code';
  end if;

  -- Give the new user 25 bonus uses
  update profiles set bonus_uses = bonus_uses + 25, referred_by = p_code
  where id = p_user_id;

  -- Give the referrer 5 bonus uses
  update profiles set bonus_uses = bonus_uses + 5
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
