// "המשך עם Google" through our own domain, so Google's screen names this site instead of the
// Supabase project. A tap sends the whole page to Google's OpenID sign-in (no Google script and no
// iframe: our button is final from the first frame); Google posts the ID token to /api/gsi
// (api/gsi.ts), which hands it to the app as #gsi=; Supabase turns it into a session
// (signInWithIdToken with the raw nonce, authUrl.ts).

export const GOOGLE_CLIENT_ID = (import.meta.env.VITE_GOOGLE_CLIENT_ID as string | undefined)?.trim() ?? '';

const GOOGLE_AUTH = 'https://accounts.google.com/o/oauth2/v2/auth';

/** How the Google button works on this page. */
export type GoogleMode = 'off' | 'direct' | 'supabase';

/**
 * - off: Google isn't enabled in the Supabase project (the sheet says so).
 * - direct: the page goes straight to Google's sign-in, which posts the token to our /api/gsi
 *   (needs a client id and a secure context for the nonce hash).
 * - supabase: the old flow through Supabase's domain (no client id, insecure context, or the app
 *   runs from the iPhone home screen, where it shouldn't depend on this page's storage).
 * The button looks the same in every mode.
 */
export function googleMode(o: { clientId: string; secure: boolean; iosHomeScreen: boolean; provider: boolean | null }): GoogleMode {
  if (o.provider === false) return 'off';
  if (!o.clientId || !o.secure || o.iosHomeScreen) return 'supabase';
  return 'direct';
}

/** Can this page hash a nonce (crypto.subtle exists only on https and localhost)? */
export function secureForGis(): boolean {
  return typeof window !== 'undefined' && window.isSecureContext && !!globalThis.crypto?.subtle;
}

/** Opened from the iOS home screen (Safari's `navigator.standalone`). */
export function iosHomeScreen(): boolean {
  return typeof navigator !== 'undefined' && (navigator as Navigator & { standalone?: boolean }).standalone === true;
}

/** Where Google posts the token (must be in the client's Authorized redirect URIs). */
export const gsiLoginUri = () => `${location.origin}/api/gsi`;

const GSI_KEY = 'kochot:gsi';
const GSI_TTL_MS = 15 * 60_000;

/** Before Google's page opens: the raw nonce (Supabase checks it), the state Google echoes back, and where to return. */
export function saveGsiNonce(raw: string, back: string, state: string, now = Date.now()): void {
  try {
    sessionStorage.setItem(GSI_KEY, JSON.stringify({ raw, back, state, at: now }));
  } catch {
    /* storage off: the state check fails on the way back, and the app says so */
  }
}

/** Read once, when the token comes back. */
export function takeGsiNonce(now = Date.now()): { raw: string; back: string; state: string } | null {
  try {
    const v = sessionStorage.getItem(GSI_KEY);
    sessionStorage.removeItem(GSI_KEY);
    const o = v ? (JSON.parse(v) as { raw?: unknown; back?: unknown; state?: unknown; at?: unknown }) : null;
    if (!o || typeof o.raw !== 'string' || typeof o.state !== 'string' || typeof o.at !== 'number' || now - o.at > GSI_TTL_MS) return null;
    return { raw: o.raw, back: typeof o.back === 'string' && o.back.startsWith('#') ? o.back : '', state: o.state };
  } catch {
    return null;
  }
}

const hex = (buf: ArrayBuffer) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
const b64url = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

export async function sha256Hex(text: string): Promise<string> {
  return hex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)));
}

/** A fresh nonce: `raw` goes to Supabase, its SHA-256 (hex) `hashed` goes to Google (Supabase's documented pattern). */
export async function makeNonce(): Promise<{ raw: string; hashed: string }> {
  const raw = b64url(crypto.getRandomValues(new Uint8Array(32)));
  return { raw, hashed: await sha256Hex(raw) };
}

/** Google's sign-in page for this client; it posts the ID token and our state to `redirectUri`. */
export function googleAuthUrl(o: { clientId: string; redirectUri: string; nonce: string; state: string }): string {
  const u = new URL(GOOGLE_AUTH);
  u.search = new URLSearchParams({
    client_id: o.clientId,
    response_type: 'id_token',
    response_mode: 'form_post',
    redirect_uri: o.redirectUri,
    scope: 'openid email profile',
    nonce: o.nonce,
    state: o.state,
    prompt: 'select_account',
  }).toString();
  return u.toString();
}

/** The tap (direct mode): save a fresh nonce and state for the way back, and return Google's address. */
export async function startGoogle(back: string): Promise<string> {
  const nonce = await makeNonce();
  const state = b64url(crypto.getRandomValues(new Uint8Array(16)));
  saveGsiNonce(nonce.raw, back, state);
  return googleAuthUrl({ clientId: GOOGLE_CLIENT_ID, redirectUri: gsiLoginUri(), nonce: nonce.hashed, state });
}
