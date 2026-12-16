import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { googleAuthUrl, googleMode, makeNonce, saveGsiNonce, sha256Hex, takeGsiNonce } from './googleId';

describe('google sign-in nonce', () => {
  it('hashes like Supabase expects (SHA-256, lowercase hex)', async () => {
    expect(await sha256Hex('abc')).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  });

  it('makes a fresh random nonce whose hash is what Google gets', async () => {
    const a = await makeNonce();
    const b = await makeNonce();
    expect(a.raw).not.toBe(b.raw);
    expect(a.raw).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(a.hashed).toBe(await sha256Hex(a.raw));
    expect(a.hashed).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe('which Google flow', () => {
  const ok = { clientId: 'x.apps.googleusercontent.com', secure: true, iosHomeScreen: false, provider: true as boolean | null };
  it("goes straight to Google's page when everything is in place (no waiting for anything)", () => {
    expect(googleMode(ok)).toBe('direct');
    expect(googleMode({ ...ok, provider: null })).toBe('direct');
  });
  it('falls back to the redirect through Supabase', () => {
    expect(googleMode({ ...ok, clientId: '' })).toBe('supabase');
    expect(googleMode({ ...ok, secure: false })).toBe('supabase');
    expect(googleMode({ ...ok, iosHomeScreen: true })).toBe('supabase');
  });
  it('is off when the project has no Google', () => {
    expect(googleMode({ ...ok, provider: false })).toBe('off');
    expect(googleMode({ ...ok, provider: false, clientId: '' })).toBe('off');
  });
});

describe("Google's sign-in address", () => {
  it('asks for an ID token posted back to our /api/gsi, with the hashed nonce and the state', () => {
    const u = new URL(googleAuthUrl({ clientId: 'cid.apps.googleusercontent.com', redirectUri: 'https://www.kadoregel.com/api/gsi', nonce: 'h'.repeat(64), state: 'st' }));
    expect(u.origin + u.pathname).toBe('https://accounts.google.com/o/oauth2/v2/auth');
    expect(Object.fromEntries(u.searchParams)).toEqual({
      client_id: 'cid.apps.googleusercontent.com',
      response_type: 'id_token',
      response_mode: 'form_post',
      redirect_uri: 'https://www.kadoregel.com/api/gsi',
      scope: 'openid email profile',
      nonce: 'h'.repeat(64),
      state: 'st',
      prompt: 'select_account',
    });
  });
});

describe('the nonce across the Google redirect', () => {
  const mem = new Map<string, string>();
  beforeEach(() => {
    mem.clear();
    vi.stubGlobal('sessionStorage', { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => mem.set(k, v), removeItem: (k: string) => mem.delete(k) });
  });
  afterEach(() => vi.unstubAllGlobals());
  it('is read once, with the screen to return to', () => {
    saveGsiNonce('raw-1', '#settings', 'st-1', 1000);
    expect(takeGsiNonce(2000)).toEqual({ raw: 'raw-1', back: '#settings', state: 'st-1' });
    expect(takeGsiNonce(2000)).toBeNull();
  });
  it('expires after 15 minutes, and ignores junk', () => {
    saveGsiNonce('raw-1', '#home', 'st', 0);
    expect(takeGsiNonce(16 * 60_000)).toBeNull();
    mem.set('kochot:gsi', '{bad');
    expect(takeGsiNonce()).toBeNull();
    saveGsiNonce('raw-2', 'javascript:x', 'st', 0);
    expect(takeGsiNonce(1)).toEqual({ raw: 'raw-2', back: '', state: 'st' });
    mem.set('kochot:gsi', JSON.stringify({ raw: 'r', back: '#home', at: 0 })); // saved before v39: no state
    expect(takeGsiNonce(1)).toBeNull();
  });
});
