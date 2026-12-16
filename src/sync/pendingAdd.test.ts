import { describe, expect, it } from 'vitest';
import type { KV } from '../state/groups';
import type { Player } from '../state/model';
import { PENDING_ADD, PENDING_ADD_MS, dropPendingAdd, freshPlayers, loadPendingAdd, savePendingAdd, takePendingAdd, type PendingAdd } from './pendingAdd';

const mapKV = (full = false): KV & { m: Map<string, unknown> } => {
  const m = new Map<string, unknown>();
  return {
    m,
    get: (k) => (m.has(k) ? JSON.parse(JSON.stringify(m.get(k))) : null),
    set: (k, v) => {
      if (full && JSON.stringify(v).length > 300) return false;
      m.set(k, v);
      return true;
    },
    remove: (k) => void m.delete(k),
  };
};
const pl = (id: string, name: string): Player => ({ id, name, attrs: {} as Player['attrs'], canGK: false, cards: [] });
const rec = (m: Partial<PendingAdd> = {}): PendingAdd => ({ id: 'r1', gid: 'g', page: 'p', at: 1000, players: [pl('a', 'אבי'), pl('b', 'דני')], rate: ['a', 'b'], tonight: true, ...m });

describe('pending add (players waiting for a login)', () => {
  it('survives a reload and is taken once', () => {
    const kv = mapKV();
    expect(savePendingAdd(kv, rec())).toBe(true);
    expect(loadPendingAdd(kv, 2000)?.players.map((p) => p.name)).toEqual(['אבי', 'דני']);
    expect(takePendingAdd(kv, 'other', 2000)).toBeNull();
    expect(takePendingAdd(kv, 'r1', 2000)?.tonight).toBe(true);
    // The other tab / the in-memory continuation finds nothing: no double add.
    expect(takePendingAdd(kv, 'r1', 2000)).toBeNull();
  });

  it('expires after a day, and a broken record is dropped', () => {
    const kv = mapKV();
    savePendingAdd(kv, rec());
    expect(loadPendingAdd(kv, 1000 + PENDING_ADD_MS - 1)).not.toBeNull();
    expect(loadPendingAdd(kv, 1000 + PENDING_ADD_MS + 1)).toBeNull();
    expect(kv.m.has(PENDING_ADD)).toBe(false);
    kv.set(PENDING_ADD, { id: 1 });
    expect(loadPendingAdd(kv, 2000)).toBeNull();
    expect(kv.m.has(PENDING_ADD)).toBe(false);
  });

  it('drops only its own record when given an id', () => {
    const kv = mapKV();
    savePendingAdd(kv, rec());
    dropPendingAdd(kv, 'other');
    expect(kv.m.has(PENDING_ADD)).toBe(true);
    dropPendingAdd(kv);
    expect(kv.m.has(PENDING_ADD)).toBe(false);
  });

  it('a backup too big to keep is dropped, the players kept', () => {
    const kv = mapKV(true);
    const backup = { v: 1, players: Array.from({ length: 20 }, (_, i) => pl(`x${i}`, `שחקן ${i}`)) } as never;
    expect(savePendingAdd(kv, rec({ players: [pl('a', 'א')], backup }))).toBe(true);
    expect(loadPendingAdd(kv, 2000)?.backup).toBeUndefined();
  });

  it('adds only who is not in the roster yet (by id or name)', () => {
    const roster = [pl('a', 'אבי'), pl('z', ' דני  ')];
    const out = freshPlayers(roster, [pl('a', 'אחר'), pl('b', 'דני'), pl('c', 'יוסי'), pl('d', 'יוסי'), pl('e', 'Ben')]);
    expect(out.map((p) => p.id)).toEqual(['c', 'e']);
  });
});
