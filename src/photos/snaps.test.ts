import { describe, expect, it, vi } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import { isSnap, pendingSnaps, photoVersion, saveSnap, uploadSnaps } from './photos';

function client(fail = false) {
  const log: string[] = [];
  const bucket = {
    upload: vi.fn(async (path: string) => {
      log.push(`upload ${path}`);
      return fail ? { data: null, error: { message: 'Failed to fetch' } } : { data: { path }, error: null };
    }),
  };
  const rpc = vi.fn(async (name: string, a: Record<string, unknown>) => {
    log.push(`rpc ${name} ${a.p_player_id} ${a.p_version}`);
    return { data: null, error: null };
  });
  return { sb: { storage: { from: () => bucket }, rpc } as unknown as SupabaseClient, log };
}
const jpeg = () => new Blob([new Uint8Array(20)], { type: 'image/jpeg' });

describe('quick snapshots', () => {
  it('shows a snapshot until the roster has a photo, which always wins', async () => {
    const v = await saveSnap('g1', 'a', jpeg());
    expect(photoVersion('g1', 'a', undefined)).toBe(v);
    expect(isSnap('g1', 'a', undefined)).toBe(true);
    expect(photoVersion('g1', 'a', 'own')).toBe('own');
    expect(isSnap('g1', 'a', 'own')).toBe(false);
    expect(photoVersion('g2', 'a', undefined)).toBeUndefined();
  });

  it('uploads waiting snapshots once, skips (and drops) players who have a photo or are gone', async () => {
    const va = await saveSnap('g3', 'a', jpeg());
    await saveSnap('g3', 'b', jpeg());
    await saveSnap('g3', 'c', jpeg());
    const { sb, log } = client();
    const n = await uploadSnaps('g3', [{ id: 'a' }, { id: 'b', photo: 'mine' }], sb);
    expect(n).toBe(1);
    expect(log).toEqual(['upload g3/a.webp', `rpc set_player_photo a ${va}`]);
    expect(pendingSnaps('g3')).toEqual({});
    expect(photoVersion('g3', 'a', undefined)).toBe(va);
    expect(await uploadSnaps('g3', [{ id: 'a' }], sb)).toBe(0);
  });

  it('keeps a snapshot when the upload fails', async () => {
    await saveSnap('g4', 'a', jpeg());
    await expect(uploadSnaps('g4', [{ id: 'a' }], client(true).sb)).rejects.toThrow();
    expect(Object.keys(pendingSnaps('g4'))).toEqual(['a']);
  });
});
