// Vercel Function: the way back from Google's sign-in page (v39; v16 used Google's GIS script).
// The app sends the page to Google with response_mode=form_post; Google posts the ID token
// (`id_token`) and our `state` here. We hand both to the app in the hash, which never reaches a
// server: 303 → /#gsi=<token>&gsi_state=<state>. The app checks the state against what it saved
// before leaving, then sends the token with the raw nonce to Supabase (signInWithIdToken), which
// checks the signature, audience and nonce. Nothing is logged or stored. Failures go back to the
// app too (#gsi_error=cancel|google|bad), so nobody is left on a blank page.

const JWT = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/;
const MAX_TOKEN = 8192;
const STATE = /^[A-Za-z0-9_-]{8,128}$/;

const headers = (extra: Record<string, string>) => ({ 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer', ...extra });
const back = (hash: string) => new Response(null, { status: 303, headers: headers({ Location: `/${hash}` }) });

async function handle(req: Request): Promise<Response> {
  if (req.method !== 'POST')
    return new Response('<!doctype html><meta charset="utf-8"><a href="/">כוחות</a>', {
      status: 405,
      headers: headers({ Allow: 'POST', 'Content-Type': 'text/html; charset=utf-8' }),
    });
  let form: FormData;
  try {
    form = await req.formData();
  } catch {
    return back('#gsi_error=bad');
  }
  const error = form.get('error');
  if (typeof error === 'string' && error) return back(error === 'access_denied' ? '#gsi_error=cancel' : '#gsi_error=google');
  const token = form.get('id_token');
  const state = form.get('state');
  if (typeof token !== 'string' || token.length > MAX_TOKEN || !JWT.test(token)) return back('#gsi_error=bad');
  if (typeof state !== 'string' || !STATE.test(state)) return back('#gsi_error=bad');
  return back(`#gsi=${token}&gsi_state=${state}`);
}

export const POST = handle;
export const GET = handle;
export const HEAD = handle;
export const PUT = handle;
export const DELETE = handle;
export const PATCH = handle;
