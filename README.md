# Clean Voice — starter project

A voice-over cleanup tool: automatic silence/breath removal, batch processing,
and a "Basic" panel (volume, fades, normalize, enhance voice, reduce noise) —
plus the scaffolding for a real SaaS around it (Google login, free/paid usage
limits, ad unlock, subscriptions).

## What actually works right now, with zero setup

Open `index.html` in a browser (or serve the folder with any static file
server). No build step, no dependencies to install.

- Landing page with a live try-it-yourself demo (`index.html`)
- The full audio engine: silence + breath detection, seamless crossfade
  cutting, volume/fade/normalize/noise-gate (`editor-engine.js`)
- The dashboard editor and batch mode (`dashboard.html`) — waveform,
  manual drag-to-cut, per-file batch cleaning, ZIP download
- A working **demo-mode login** (`auth.js`) — simulates Google sign-in and
  tracks your 5 free uses in `localStorage`, so you can test the entire
  free-limit → paywall flow immediately, before connecting anything real.

This means you can click through the *entire* product today: try the demo,
"log in", get gated after 5 renders, see the paywall modal. It just isn't
talking to a real backend yet.

## What needs real accounts before it's a real product

These are genuinely stubbed — not because they're hard to code, but because
they require you to create accounts and business relationships I can't
create on your behalf.

### 1. Google login + usage tracking (Supabase) — ~15 minutes
1. Create a free project at https://supabase.com
2. In **Authentication → Providers**, enable **Google** (you'll need a
   Google Cloud OAuth client — Supabase's docs walk through this).
3. In the **SQL editor**, run:
   ```sql
   create table profiles (
     id uuid primary key references auth.users(id),
     is_subscriber boolean default false
   );

   create table usage (
     user_id uuid references auth.users(id),
     month text,
     count int default 0,
     primary key (user_id, month)
   );

   -- ── Row Level Security ──────────────────────────────────────────
   -- Without this, anyone holding the public anon key (i.e. anyone who
   -- opens the site) could read or edit every user's row. RLS makes the
   -- database itself enforce "only your own data", regardless of what
   -- the client-side JS does or doesn't check.
   alter table profiles enable row level security;
   alter table usage enable row level security;

   create policy "read own profile" on profiles
     for select using (auth.uid() = id);
   create policy "update own profile" on profiles
     for update using (auth.uid() = id);
   -- no insert policy for profiles: rows are created only by the
   -- handle_new_user() trigger below, which runs as SECURITY DEFINER
   -- and so bypasses RLS — regular users can't insert their own row directly.

   create policy "read own usage" on usage
     for select using (auth.uid() = user_id);
   -- no insert/update policy for usage: all writes go through
   -- increment_usage() below (SECURITY DEFINER), so a user can never
   -- set their own count directly, only increment it by 1 via the function.

   -- ── Functions ────────────────────────────────────────────────────
   -- security definer = runs with elevated privileges, ignoring the RLS
   -- policies above, but ONLY does exactly what's coded here (add 1).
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

   -- auto-create a profile row on signup
   create or replace function handle_new_user()
   returns trigger
   language plpgsql
   security definer
   set search_path = public
   as $$
   begin
     insert into profiles (id) values (new.id);
     return new;
   end;
   $$;

   create trigger on_auth_user_created
     after insert on auth.users
     for each row execute procedure handle_new_user();
   ```
4. Copy your project's **URL** and **anon public key** (Settings → API)
   into `auth.js`:
   ```js
   const SUPABASE_URL = 'https://xxxxxxxx.supabase.co';
   const SUPABASE_ANON_KEY = 'eyJ...';
   ```
   As soon as both are filled in, `DEMO_MODE` turns off automatically and
   real Google login + server-tracked usage takes over. The anon key is
   *meant* to be public and safe to ship in client code — it's the RLS
   policies above, not secrecy, that keep people's data private.

### Realtime channels (only needed if you add live features later)
Nothing in this starter uses Supabase Realtime yet — the usage bar just
re-reads the database on demand. If you later add something live (e.g. a
shared "team activity" feed for the Studio plan), lock channel access down
the same way as the tables, using Realtime Authorization:

```sql
alter table realtime.messages enable row level security;

-- only let a user listen on their own private channel, e.g. "usage:<their-id>"
create policy "listen to own channel only"
on realtime.messages
for select
using ( realtime.topic() = 'usage:' || auth.uid()::text );

-- and only let them broadcast on it too
create policy "broadcast to own channel only"
on realtime.messages
for insert
with check ( realtime.topic() = 'usage:' || auth.uid()::text );
```
Without policies like these, once RLS is enabled on `realtime.messages`
every channel is blocked by default — which is the safe starting point;
you open up only the specific channels you actually need.

### 2. Human verification (Cloudflare Turnstile) — ~5 minutes
Turnstile is a free CAPTCHA alternative that doesn't track visitors across
sites the way Google's reCAPTCHA does.
1. Go to https://dash.cloudflare.com/?to=/:account/turnstile and add a
   site (the "Managed" widget type is the easiest to start with).
2. Put the **site key** into `turnstile.js`:
   ```js
   const TURNSTILE_SITE_KEY = '0x4AAAAAAAxxxxxxxxxxxxxx';
   ```
   The widget then appears in both login modals (`index.html` and
   `dashboard.html`) and the "Continue with Google" button stays disabled
   until it's solved.
3. **Keep the secret key server-side only** — never put it in a client
   file. Deploy `supabase/functions/verify-turnstile/index.ts` and set
   the secret with:
   ```
   supabase functions deploy verify-turnstile
   supabase secrets set TURNSTILE_SECRET_KEY=your_secret_key
   ```
   The client-side widget alone is a good UX deterrent, but the only way
   to actually *trust* that a request is human is to check the token
   against that function's response before doing something sensitive
   (like granting a signup or a bonus use).

### 3. Payments (Stripe) — for the Pro/Studio subscriptions
`pricing.html` has a `subscribe()` function with the exact steps as
comments. Short version: create Products/Prices in Stripe, add one small
server function (a Supabase Edge Function is the easiest fit here) that
creates a Checkout Session, and a webhook that flips
`profiles.is_subscriber` when a subscription starts/ends. This can't be
done from static HTML alone — it needs that one server function.

### 4. Ads (for the "watch an ad to unlock 1 more" flow)
`dashboard.html` has a `watchAdBtn` handler with a TODO. To make this real:
1. Apply for **Google AdSense** (needs a live, published site with real
   content — approval isn't instant).
2. Once approved, use their **H5 rewarded ad unit** for web, and only
   call your usage-refund logic in the ad's "reward earned" callback —
   never on the client alone, or people can fake it by editing JS. Route
   the actual grant through a server function, same pattern as usage
   tracking above.

### 5. Hosting — deploying to Vercel
No build step is needed since this is plain HTML/CSS/JS, which makes this
the easy part.

**Option A — via GitHub (recommended):**
1. Push this folder to a new GitHub repo (root of the repo = this folder,
   so `index.html` sits at the repo root).
2. Go to https://vercel.com → **Add New → Project** → import that repo.
3. Framework Preset: choose **Other** (there's no framework here).
4. Build Command: leave **empty**. Output Directory: leave as **`.`**
   (the root) — there's nothing to build, Vercel just serves the files.
5. Click **Deploy**. You'll get a `*.vercel.app` URL within a minute;
   add a custom domain later under Project → Settings → Domains.

**Option B — via the CLI, without GitHub:**
```
npm i -g vercel
cd cleanvoice
vercel          # first deploy, follow the prompts (preview URL)
vercel --prod   # promote to your production URL
```

**Important — where each secret goes:**
- `SUPABASE_URL` / `SUPABASE_ANON_KEY` (in `auth.js`) and
  `TURNSTILE_SITE_KEY` (in `turnstile.js`) are **public by design** —
  it's fine that they end up in files Vercel serves to the browser.
- The **Stripe secret key**, **Turnstile secret key**, and **Supabase
  service role key** must *never* go into any file in this folder. Those
  belong only in Supabase Edge Function secrets (`supabase secrets set
  ...`), not in Vercel's environment variables — this project doesn't
  run any of its own server code on Vercel, so there's nothing there to
  configure them into.

## Honest notes on the audio features

- **"Enhance voice" / "Normalize loudness"** here is simple peak
  normalization — it brings the loudest point up to a target level. Real
  broadcast-style loudness matching (what Premiere/CapCut do) uses an
  EBU R128 / LUFS meter, which is a bigger, separate feature to build.
- **"Reduce noise"** is a gentle gate that turns down quiet
  background hiss between words — not a spectral denoiser. A "real"
  noise reduction feature needs FFT-based spectral subtraction or a
  trained model; that's a genuinely bigger undertaking.
- **"Audio translator" / "Separate audio"** (seen in the reference
  screenshots) need real speech/source-separation ML models — they're
  shown in the dashboard as locked "Coming soon" items rather than faked.
- **Filler-word ("um"/"uh") removal** still isn't automatic — it needs
  real transcription. The manual drag-to-cut on the waveform is the
  practical stand-in.

## File map
```
index.html                                  landing page + try-it demo
dashboard.html                               logged-in editor + batch mode
pricing.html                                  plans, Stripe TODOs
editor-engine.js                            audio processing (silence detection, crossfade, volume/fade/normalize/noise-gate)
auth.js                                        Supabase auth + usage tracking (demo-mode fallback included)
turnstile.js                                   human-verification widget (demo-mode fallback included)
styles.css                                     shared design system
assets/logo.png                             logo mark
supabase/functions/verify-turnstile/     server-side Turnstile check (deploy to Supabase)
```
