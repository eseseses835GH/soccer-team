import { describe, expect, it } from 'vitest';
import { addGoal, gkCount, keeperAt, rotation, shiftOf, startSession } from '../match/match';
import { importLive, liveToState } from '../sync/control';
import { liveFromState, sanitizeLive } from '../sync/live';
import { DEFAULT_SETTINGS, INITIAL_STATE, defaultAttrs, noGKIds, sanitize, withNoGK, type AppState, type GameResult, type Player } from './model';
import { reducer } from './reducer';

const p = (id: string, extra: Partial<Player> = {}): Player => ({ id, name: id, attrs: defaultAttrs(5), canGK: false, cards: [], ...extra });

function result(teams: string[][], subs: string[] = []): GameResult {
  const playerIds = teams.flat();
  const assignment = teams.flatMap((t, i) => t.map(() => i));
  return {
    playerIds,
    subIds: subs,
    teamSize: Math.max(...teams.map((t) => t.length)),
    numTeams: teams.length,
    sizes: teams.map((t) => t.length),
    assignment,
    generated: assignment,
    pool: [],
    shown: [],
    gkOrder: teams.map((t) => [...t]),
    createdAt: 1,
  };
}

const ids = ['a', 'b', 'c', 'd', 'e', 'f'];
const base: AppState = {
  ...INITIAL_STATE,
  settings: { ...DEFAULT_SETTINGS, gkMode: 'rotate', gkSwitchGoals: 1 },
  players: ids.map((id) => p(id)),
  presentIds: ids,
  dayAt: 1,
  result: result([['a', 'b', 'c'], ['d', 'e', 'f']]),
};
const keeper = (s: AppState, t: number) =>
  keeperAt(s.result!.gkOrder[t], gkCount(s.match, t, s.settings.gkSwitchGoals), s.settings.gkSwitchGoals, true, noGKIds(s.players, s.result), shiftOf(s.match, t)).now;

describe('"להוציא מהשער": this evening only', () => {
  it('out of the rotation tonight; the player himself is not marked', () => {
    const s = reducer(base, { type: 'setOutGK', id: 'b', out: true });
    expect(s.result!.outGK).toEqual(['b']);
    expect(s.players).toBe(base.players);
    expect(rotation(s.result!.gkOrder[0], noGKIds(s.players, s.result))).toEqual(['a', 'c']);
    const back = reducer(s, { type: 'setOutGK', id: 'b', out: false });
    expect('outGK' in back.result!).toBe(false);
    // Only players on a team; the same mark twice changes nothing.
    expect(reducer(base, { type: 'setOutGK', id: 'x', out: true })).toBe(base);
    expect(reducer(s, { type: 'setOutGK', id: 'b', out: true })).toBe(s);
  });

  it('mid-match: the keeper in goal stays unless it is him', () => {
    let s: AppState = { ...base, match: addGoal(startSession(2), 1, 10) }; // team 0 conceded 1 → b in goal
    expect(keeper(s, 0)).toBe('b');
    const other = reducer(s, { type: 'setOutGK', id: 'c', out: true });
    expect(keeper(other, 0)).toBe('b');
    s = reducer(s, { type: 'setOutGK', id: 'b', out: true });
    expect(keeper(s, 0)).not.toBe('b');
  });

  it('a shuffle the same evening keeps it; ending the evening drops it; the next evening starts clean', () => {
    const s: AppState = { ...reducer(base, { type: 'setOutGK', id: 'b', out: true }), match: startSession(2) };
    const sh = reducer(s, { type: 'shuffle', playerIds: ['a', 'd', 'b', 'e', 'c', 'f'], subIds: [], sizes: [3, 3], teamSize: 3, assignment: [0, 0, 0, 1, 1, 1], pool: [], gkOrder: [['a', 'd', 'b'], ['e', 'c', 'f']], now: 5 });
    expect(sh.result!.outGK).toEqual(['b']);
    expect(sh.result!.gkOrder[0].at(-1)).toBe('b'); // goes after the others
    const ended = reducer(sh, { type: 'endEvening', id: 'x', now: 6 });
    expect(ended.result && 'outGK' in ended.result).toBe(false);
    const next = reducer(s, { type: 'setResult', playerIds: ids, subIds: [], sizes: [3, 3], teamSize: 3, assignment: [0, 0, 0, 1, 1, 1], pool: [], gkOrder: [['a', 'b', 'c'], ['d', 'e', 'f']], now: 9 });
    expect('outGK' in next.result!).toBe(false);
    expect(rotation(next.result!.gkOrder[0], noGKIds(next.players, next.result))).toEqual(['a', 'b', 'c']);
  });

  it('the permanent "לא בשער" is separate and stays', () => {
    const s = { ...base, players: base.players.map((x) => (x.id === 'c' ? withNoGK(x, true) : x)) };
    const out = reducer(s, { type: 'setOutGK', id: 'b', out: true });
    expect([...noGKIds(out.players, out.result)].sort()).toEqual(['b', 'c']);
    const ended = reducer(out, { type: 'endEvening', id: 'x', now: 6 });
    expect([...noGKIds(ended.players, ended.result)]).toEqual(['c']);
  });

  it('survives a reload (only ids on the roster)', () => {
    const s = reducer(base, { type: 'setOutGK', id: 'b', out: true });
    const raw = JSON.parse(JSON.stringify({ ...s, result: { ...s.result!, outGK: ['b', 'ghost'] } }));
    expect(sanitize(raw, 2).result!.outGK).toEqual(['b']);
  });

  it('players\' phones and a runner get it through the live snapshot', () => {
    const s: AppState = { ...reducer(base, { type: 'setOutGK', id: 'a', out: true }), match: startSession(2) };
    const live = liveFromState({ result: s.result, match: s.match, players: s.players, settings: s.settings, now: 3 })!;
    expect(live.outGK).toEqual(['a']);
    expect(live.teams[0].keeper).toBe('b');
    const parsed = sanitizeLive(JSON.parse(JSON.stringify(live)))!;
    expect(parsed.outGK).toEqual(['a']);
    expect(liveToState(parsed).result.outGK).toEqual(['a']);
    // Taking control back: tonight's mark follows the snapshot.
    expect(importLive({ result: base.result }, parsed).result.outGK).toEqual(['a']);
    expect('outGK' in importLive({ result: s.result }, { ...parsed, outGK: undefined }).result).toBe(false);
  });
});
