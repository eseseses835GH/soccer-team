import { describe, expect, it } from 'vitest';
import type { KV } from '../state/groups';
import { NEW_DAY_MS } from '../state/model';
import { clearDraft, draftKey, loadDraft, parseDraft, saveDraft } from './eveningDraft';
import type { SplitReply } from './splitRemote';

const T = 1_800_000_000_000;
const reply: SplitReply = {
  playerIds: ['a', 'b', 'c', 'd'],
  subIds: [],
  sizes: [2, 2],
  assignment: [0, 1, 0, 1],
  totals: [10, 11],
  gkOrder: [['a', 'c'], ['b', 'd']],
  teamSize: 2,
  seed: 7,
  rules: { gkMode: 'rotate', gkSwitchGoals: 2, matchMinutes: 7, matchNoLimit: false, drawExtraMinutes: 0, hasBibs: true, bibs: ['red', 'blue'] },
} as SplitReply;

function memKV(): KV & { data: Map<string, unknown> } {
  const data = new Map<string, unknown>();
  return { data, get: (k) => (data.has(k) ? JSON.parse(JSON.stringify(data.get(k))) : null), set: (k, v) => (data.set(k, v), true), remove: (k) => void data.delete(k) };
}

describe('eveningDraft', () => {
  it('keeps teams, the splits shown and tonight across a reload', () => {
    const kv = memKV();
    saveDraft(kv, 'g', { tonight: { matchMinutes: 10 }, teams: { reply, shown: [[1, 0, 1, 0], reply.assignment] } }, T);
    const d = loadDraft(kv, 'g', T + 60_000);
    expect(d?.teams?.reply.assignment).toEqual(reply.assignment);
    expect(d?.teams?.shown).toHaveLength(2);
    expect(d?.tonight).toEqual({ matchMinutes: 10 });
  });

  it('picking (no teams yet) is a draft too', () => {
    const kv = memKV();
    saveDraft(kv, 'g', { tonight: {}, teams: null }, T);
    expect(loadDraft(kv, 'g', T)).toEqual({ at: T, tonight: {}, teams: null });
  });

  it('drops a stale draft (new-day rule) and removes it', () => {
    const kv = memKV();
    saveDraft(kv, 'g', { tonight: {}, teams: { reply, shown: [reply.assignment] } }, T);
    expect(loadDraft(kv, 'g', T + NEW_DAY_MS + 1)).toBeNull();
    expect(kv.data.has(draftKey('g'))).toBe(false);
  });

  it('sanitizes what it reads', () => {
    expect(parseDraft(null, T)).toBeNull();
    expect(parseDraft({ at: 'x' }, T)).toBeNull();
    // A broken reply → back to picking; bad rules and bad shown entries are dropped.
    expect(parseDraft({ at: T, tonight: { matchMinutes: 999, gkMode: 'x' }, teams: { reply: { playerIds: 5 } } }, T)).toEqual({ at: T, tonight: {}, teams: null });
    const d = parseDraft({ at: T, tonight: [], teams: { reply, shown: [[0, 1], 'x', [0, 1, 0, 1.5]] } }, T);
    expect(d?.teams?.shown).toEqual([reply.assignment]);
    expect(d?.tonight).toEqual({});
  });

  it('v39: his swaps survive a reload; a broken or foreign edit falls back to the server split', () => {
    const kv = memKV();
    const edited = { playerIds: ['a', 'b', 'c', 'd'], subIds: [], assignment: [1, 0, 0, 1], gkOrder: [['c', 'b'], ['a', 'd']] };
    saveDraft(kv, 'g', { tonight: {}, teams: { reply, shown: [reply.assignment], edited } }, T);
    expect(loadDraft(kv, 'g', T)?.teams?.edited).toEqual(edited);
    const bad = (e: unknown) => parseDraft({ at: T, tonight: {}, teams: { reply, shown: [reply.assignment], edited: e } }, T)?.teams;
    expect(bad({ ...edited, assignment: [1, 1, 0, 1] })).toEqual({ reply, shown: [reply.assignment] });
    expect(bad({ ...edited, playerIds: ['a', 'b', 'c', 'zz'] })?.edited).toBeUndefined();
    expect(bad({ ...edited, playerIds: ['a', 'a', 'c', 'd'] })?.edited).toBeUndefined();
    expect(bad({ ...edited, assignment: [1, 0, 0, 2] })?.edited).toBeUndefined();
    expect(bad({ ...edited, gkOrder: [['a'], ['b']] })?.edited).toBeUndefined();
    expect(bad('x')?.edited).toBeUndefined();
  });

  it('clears', () => {
    const kv = memKV();
    saveDraft(kv, 'g', { tonight: {}, teams: null }, T);
    clearDraft(kv, 'g');
    expect(loadDraft(kv, 'g', T)).toBeNull();
  });
});
