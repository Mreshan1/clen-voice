// supabase/functions/verify-turnstile/index.ts
//
// Deploy with:  supabase functions deploy verify-turnstile
// Set the secret with:  supabase secrets set TURNSTILE_SECRET_KEY=your_secret_key
//
// Call it from the browser after the Turnstile widget calls back with a token:
//
//   const res = await fetch('https://<project>.functions.supabase.co/verify-turnstile', {
//     method: 'POST',
//     headers: { 'Content-Type': 'application/json' },
//     body: JSON.stringify({ token })
//   });
//   const { success } = await res.json();
//
// Only trust `success === true` from THIS server response — never trust a
// token's mere presence on the client, since that can be faked.

Deno.serve(async (req) => {
  try {
    const { token } = await req.json();
    if (!token) {
      return new Response(JSON.stringify({ success: false, error: 'missing token' }), { status: 400 });
    }

    const secret = Deno.env.get('TURNSTILE_SECRET_KEY');
    if (!secret) {
      return new Response(JSON.stringify({ success: false, error: 'server not configured' }), { status: 500 });
    }

    const verifyRes = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ secret, response: token })
    });
    const outcome = await verifyRes.json();

    return new Response(JSON.stringify({ success: !!outcome.success }), {
      headers: { 'Content-Type': 'application/json' }
    });
  } catch (err) {
    return new Response(JSON.stringify({ success: false, error: String(err) }), { status: 500 });
  }
});
