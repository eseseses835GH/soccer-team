import { describe, expect, it } from 'vitest';
import { GET, POST } from '../../api/gsi';

const JWT = 'eyJhbGciOiJSUzI1NiJ9.eyJzdWIiOiIxIn0.c2ln-_';
const STATE = 'Ab3_-xYz09QwErTy';
// What Google's form_post sends (response_mode=form_post): id_token + state, or error + state.
const post = (body: Record<string, string>) =>
  POST(
    new Request('https://www.kadoregel.com/api/gsi', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(body),
    }),
  );

describe('api/gsi (the way back from Google, v39)', () => {
  it('hands the token and the state to the app in the hash, uncached, no cookie needed', async () => {
    const r = await post({ id_token: JWT, state: STATE, authuser: '0', prompt: 'consent' });
    expect(r.status).toBe(303);
    expect(r.headers.get('location')).toBe(`/#gsi=${JWT}&gsi_state=${STATE}`);
    expect(r.headers.get('cache-control')).toBe('no-store');
    expect(r.headers.get('referrer-policy')).toBe('no-referrer');
  });
  it('closing Google (access_denied) and other Google errors go back to the app', async () => {
    expect((await post({ error: 'access_denied', state: STATE })).headers.get('location')).toBe('/#gsi_error=cancel');
    expect((await post({ error: 'interaction_required', state: STATE })).headers.get('location')).toBe('/#gsi_error=google');
  });
  it('refuses something that is not a token, or a missing/odd state', async () => {
    for (const id_token of ['', 'a.b', 'a.b.c<script>', `${'a'.repeat(9000)}.b.c`]) {
      expect((await post({ id_token, state: STATE })).headers.get('location')).toBe('/#gsi_error=bad');
    }
    for (const state of ['', 'short', 'a&gsi=x.y.z', 'x'.repeat(200)]) {
      expect((await post({ id_token: JWT, state })).headers.get('location')).toBe('/#gsi_error=bad');
    }
    expect((await post({ id_token: JWT })).headers.get('location')).toBe('/#gsi_error=bad');
    // The old GIS fields are no longer accepted.
    expect((await post({ credential: JWT, g_csrf_token: 'c' })).headers.get('location')).toBe('/#gsi_error=bad');
    const r = await POST(new Request('https://x/api/gsi', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{' }));
    expect(r.headers.get('location')).toMatch(/^\/#gsi_error=/);
  });
  it('rejects GET', async () => {
    const r = await GET(new Request('https://www.kadoregel.com/api/gsi'));
    expect(r.status).toBe(405);
    expect(r.headers.get('allow')).toBe('POST');
    expect(r.headers.get('cache-control')).toBe('no-store');
  });
});
