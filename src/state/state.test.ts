import { describe, expect, it } from 'vitest';
import { applyCards, toggleCard } from './cards';
import { INITIAL_STATE, NEW_DAY_MS, defaultAttrs, defaultMatchMs, sanitize, sanitizeSettings, type AppState, type GameResult, type Player } from './model';
import { decodeBackup, encodeBackup, makeBackup, mergePlayers, parseRoster, restoreBackup } from './io';
import { isResultStale, reducer, teamsPlayed } from './reducer';
import { startSession } from '../match/match';
import { eveningId, type EveningRecord } from './history';
import { orderBySize } from './split';

const p = (id: string, level = 5): Player => ({ id, name: id, attrs: defaultAttrs(level), canGK: false, cards: [] });
const NOW = 1_800_000_000_000;

function result(teams: string[][], teamSize: number, subs: string[] = []): GameResult {
  const playerIds = teams.flat();
  const assignment = teams.flatMap((t, i) => t.map(() => i));
  return {
    playerIds,
    subIds: subs,
    teamSize,
    numTeams: teams.length,
    sizes: teams.map((t) => t.length),
    assignment,
    generated: assignment,
    pool: [],
    shown: [],
    gkOrder: teams.map((t) => [...t]),
    createdAt: 0,
  };
}

describe('sanitize / migration', () => {
  it('returns defaults for garbage', () => {
    expect(sanitize(null)).toEqual(INITIAL_STATE);
    expect(sanitize('x')).toEqual(INITIAL_STATE);
  });
  it('migrates a v1 blob (coordination → passing, drops v1 result)', () => {
    const s = sanitize(
      {
        version: 1,
        players: [{ id: 'a', name: 'A', attrs: { overall: 99, coordination: 3, goalkeeping: 9 }, canGK: true }, { bad: true }],
        presentIds: ['a', 'zzz'],
        numTeams: 3,
        constraints: { together: [['a', 'zzz']], apart: [] },
        result: { playerIds: ['a'], assignment: [0] },
      },
      NOW,
    );
    expect(s.version).toBe(2);
    expect(s.players).toHaveLength(1);
    expect(s.players[0].attrs.overall).toBe(10);
    expect(s.players[0].attrs.passing).toBe(3);
    expect(s.players[0].cards).toEqual([]);
    expect(s.presentIds).toEqual(['a']);
    expect(s.teamSize).toBe(5);
    expect(s.constraints.together).toEqual([]);
    expect(s.result).toBeNull();
  });
  it('a new game day starts with empty attendance and keeps "last time"', () => {
    const s = sanitize({ version: 2, players: [p('a')], presentIds: ['a'], dayAt: NOW - NEW_DAY_MS - 1 }, NOW);
    expect(s.presentIds).toEqual([]);
    expect(s.lastPresentIds).toEqual(['a']);
    const same = sanitize({ version: 2, players: [p('a')], presentIds: ['a'], dayAt: NOW - 1000 }, NOW);
    expect(same.presentIds).toEqual(['a']);
  });
});

describe('cards', () => {
  it('start every attribute at the level and apply deltas, clamped', () => {
    const a = applyCards(8, ['beast', 'noPass']);
    expect(a.overall).toBe(8);
    expect(a.stamina).toBe(10);
    expect(a.defense).toBe(10);
    expect(a.passing).toBe(5);
    expect(a.teamwork).toBe(5);
    expect(applyCards(1, ['noPass']).passing).toBe(1);
  });
  it('at most three cards', () => {
    expect(toggleCard(['beast', 'cheetah', 'tired'], 'sniper')).toEqual(['cheetah', 'tired', 'sniper']);
    expect(toggleCard(['beast'], 'beast')).toEqual([]);
  });
});

describe('reducer', () => {
  it('deleting a player cleans attendance, constraints and results', () => {
    let s = reducer(INITIAL_STATE, { type: 'addPlayer', player: p('a'), present: true });
    s = reducer(s, { type: 'addPlayer', player: p('b'), present: true });
    s = reducer(s, { type: 'addConstraint', kind: 'together', pair: ['a', 'b'] });
    s = { ...s, result: result([['a'], ['b']], 5) } as AppState;
    s = reducer(s, { type: 'deletePlayer', id: 'a' });
    expect(s.presentIds).toEqual(['b']);
    expect(s.constraints.together).toEqual([]);
    expect(s.result).toBeNull();
  });
  it('a pair cannot be both together and apart', () => {
    let s = reducer(INITIAL_STATE, { type: 'addConstraint', kind: 'together', pair: ['a', 'b'] });
    s = reducer(s, { type: 'addConstraint', kind: 'apart', pair: ['b', 'a'] });
    expect(s.constraints).toEqual({ together: [], apart: [['b', 'a']] });
  });
  it('swap keeps keeper slots; reset restores', () => {
    let s: AppState = { ...INITIAL_STATE, result: result([['a', 'b'], ['c', 'd']], 2) };
    s = reducer(s, { type: 'swap', i: 0, j: 2 });
    expect(s.result!.assignment).toEqual([1, 0, 0, 1]);
    expect(s.result!.gkOrder).toEqual([['c', 'b'], ['a', 'd']]);
    s = reducer(s, { type: 'resetSwaps' });
    expect(s.result!.assignment).toEqual([0, 0, 1, 1]);
    expect(s.result!.gkOrder.map((l) => [...l].sort())).toEqual([['a', 'b'], ['c', 'd']]);
  });
  it('swapping a sub in', () => {
    let s: AppState = { ...INITIAL_STATE, result: result([['a', 'b'], ['c', 'd']], 2, ['x']) };
    s = reducer(s, { type: 'swapSub', subId: 'x', i: 1 });
    expect(s.result!.playerIds).toEqual(['a', 'x', 'c', 'd']);
    expect(s.result!.subIds).toEqual(['b']);
    expect(s.result!.gkOrder[0]).toEqual(['a', 'x']);
  });
  it('loading the sample squad keeps own players', () => {
    let s = reducer(INITIAL_STATE, { type: 'addPlayer', player: p('mine'), present: true });
    s = reducer(s, { type: 'loadSample', now: 1 });
    s = reducer(s, { type: 'loadSample', now: 1 });
    expect(s.players.filter((x) => x.id === 'mine')).toHaveLength(1);
    expect(s.players).toHaveLength(15);
    expect(s.presentIds).toContain('mine');
  });
});

describe('roster import', () => {
  it('parses free text and CSV', () => {
    const { players, skipped } = parseRoster(
      '﻿שם,רמה,שוער,כרטיסיות\nאבי,8,,הקפטן\nדני הקטן 6 שוער החיה\nיוסי\nגל; 7; ; לא מוסר\nאבי 3\nרון 14\n',
      [],
    );
    expect(players.map((x) => x.name)).toEqual(['אבי', 'דני הקטן', 'יוסי', 'גל']);
    expect(players[0].attrs.overall).toBe(8);
    expect(players[0].cards).toEqual(['captain']);
    expect(players[1].canGK).toBe(true);
    expect(players[1].cards).toEqual(['beast']);
    expect(players[2].attrs.overall).toBe(5);
    expect(players[3].cards).toEqual(['noPass']);
    expect(skipped.map((x) => x.reason)).toEqual(['השם כבר קיים', 'רמה חייבת להיות 1–10']);
  });
  it('drops list numbering and bullets, and says who came with a level (v39)', () => {
    const r = parseRoster('1. אבי\n2) דני 7\n3 - יוסי כהן\n4 רון\n• גל\n- נועם 3\n0541234567\n', []);
    expect(r.players.map((x) => x.name)).toEqual(['אבי', 'דני', 'יוסי כהן', 'רון', 'גל', 'נועם']);
    expect(r.players.map((x) => x.attrs.overall)).toEqual([5, 7, 5, 5, 5, 3]);
    expect(r.leveled).toEqual([r.players[1].id, r.players[5].id]);
    expect(r.skipped).toHaveLength(1);
  });
  it('skips names already in the roster', () => {
    expect(parseRoster('אבי 5', ['אבי']).players).toEqual([]);
  });
  it('merges by id or name', () => {
    const m = mergePlayers([p('a'), { ...p('b'), name: 'Bob' }], [{ ...p('zzz', 9), name: 'Bob' }, p('c')]);
    expect(m.added).toBe(1);
    expect(m.updated).toBe(1);
    expect(m.players.find((x) => x.name === 'Bob')!.attrs.overall).toBe(9);
    expect(m.players.find((x) => x.name === 'Bob')!.id).toBe('b');
  });
  it('restoring a backup file keeps its pair rules and leaves existing names alone', () => {
    const file = makeBackup([{ ...p('x1', 9), name: 'אבי' }, { ...p('x2'), name: 'בני' }, { ...p('x3'), name: 'גיל' }], { together: [['x2', 'x3']], apart: [['x1', 'x2']] }, INITIAL_STATE.settings, 5);
    const here = [{ ...p('a', 3), name: 'אבי' }, { ...p('c'), name: 'גיל' }];
    const r = restoreBackup(here, { together: [], apart: [['a', 'c']] }, file);
    expect(r.added).toBe(1);
    expect(r.players.find((x) => x.name === 'אבי')).toEqual(here[0]);
    const bni = r.players.find((x) => x.name === 'בני')!.id;
    expect(bni).not.toBe('x2');
    expect(r.constraints.apart).toEqual([['a', 'c'], ['a', bni]]);
    expect(r.constraints.together).toEqual([[bni, 'c']]);
    // A rule that contradicts one already here is skipped.
    const r2 = restoreBackup(here, { together: [['a', 'c']], apart: [] }, makeBackup(file.players, { together: [], apart: [['x1', 'x3']] }, INITIAL_STATE.settings, 5));
    expect(r2.constraints).toEqual({ together: [['a', 'c']], apart: [] });
  });
  it('backup link round-trips', async () => {
    const b = makeBackup([{ ...p('a', 7), name: 'אבי', cards: ['cheetah'] }], { together: [], apart: [] }, INITIAL_STATE.settings, 5);
    const enc = await encodeBackup(b);
    expect(enc).toMatch(/^[zj]\./);
    expect(await decodeBackup(enc)).toEqual(b);
    expect(await decodeBackup('z.garbage')).toBeNull();
  });
});

describe('orderBySize', () => {
  it('puts the short team last', () => {
    expect(orderBySize([0, 1, 1, 2, 2, 0, 1, 2], 3)).toEqual([2, 0, 0, 1, 1, 2, 0, 1]);
  });
});

describe('look (theme and accent)', () => {
  it('defaults to following the phone, green; bad values fall back', () => {
    const s = sanitize({ version: 2, players: [], settings: { theme: 'neon', accent: 'gold' } });
    expect(s.settings.theme).toBe('auto');
    expect(s.settings.accent).toBe('green');
    const t = sanitize({ version: 2, players: [], settings: { theme: 'light', accent: 'blue' } });
    expect(t.settings).toMatchObject({ theme: 'light', accent: 'blue' });
  });

  it("an imported backup keeps this phone's look", () => {
    const mine: AppState = { ...INITIAL_STATE, settings: { ...INITIAL_STATE.settings, theme: 'light', accent: 'pink' } };
    const theirs = { ...INITIAL_STATE.settings, theme: 'dark' as const, accent: 'blue' as const, matchMinutes: 12 };
    const next = reducer(mine, { type: 'importPlayers', players: [p('a')], settings: theirs });
    expect(next.settings).toMatchObject({ theme: 'light', accent: 'pink', matchMinutes: 12 });
  });
});

describe('match length settings (v5)', () => {
  it('"no timer" is off unless explicitly on; the default length follows it', () => {
    expect(sanitizeSettings({ matchMinutes: 6 })).toMatchObject({ matchMinutes: 6, matchNoLimit: false });
    expect(sanitizeSettings({ matchNoLimit: 'yes' }).matchNoLimit).toBe(false);
    expect(defaultMatchMs(sanitizeSettings({ matchMinutes: 6 }))).toBe(6 * 60_000);
    expect(defaultMatchMs(sanitizeSettings({ matchMinutes: 6, matchNoLimit: true }))).toBeNull();
  });
});

describe('teams nobody played with (v46)', () => {
  const base = (): AppState => ({
    ...INITIAL_STATE,
    players: ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'].map((id) => p(id)),
    presentIds: ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'],
    teamSize: 4,
    result: result([['a', 'b', 'c', 'd'], ['e', 'f', 'g', 'h']], 4),
  });

  it('attendance or team size changed before any game: the teams go', () => {
    expect(reducer(base(), { type: 'setPresent', ids: [], now: NOW }).result).toBeNull();
    expect(reducer(base(), { type: 'togglePresent', id: 'a', now: NOW }).result).toBeNull();
    expect(reducer(base(), { type: 'setTeamSize', size: 5 }).result).toBeNull();
  });

  it('an empty match session (opened, nothing played) goes with them', () => {
    const s = { ...base(), match: startSession(2) };
    const next = reducer(s, { type: 'setTeamSize', size: 5 });
    expect(next.result).toBeNull();
    expect(next.match).toBeNull();
    expect(next.history).toEqual([]);
  });

  it('a goal or a moved clock counts as played: the teams stay (stale)', () => {
    const m = startSession(2);
    const goal = { ...base(), match: { ...m, goals: [{ team: 0, at: NOW }] } };
    expect(reducer(goal, { type: 'setTeamSize', size: 5 }).result).not.toBeNull();
    const clock = { ...base(), match: { ...m, clock: { ...m.clock, elapsedMs: 5000 } } };
    expect(reducer(clock, { type: 'togglePresent', id: 'a', now: NOW }).result).not.toBeNull();
    expect(teamsPlayed(goal)).toBe(true);
  });

  it('an ended evening in the history keeps its teams', () => {
    const s = base();
    const ended = { ...s, history: [{ id: eveningId(s.result!) } as EveningRecord] };
    expect(reducer(ended, { type: 'setPresent', ids: [], now: NOW }).result).not.toBeNull();
  });

  it('nothing changed for the teams (a new name added, not here): they stay', () => {
    expect(reducer(base(), { type: 'addPlayer', player: p('z') }).result).not.toBeNull();
  });

  it('"ביטול החלוקה" and its undo', () => {
    const s = { ...base(), match: startSession(2) };
    const gone = reducer(s, { type: 'clearResult' });
    expect(gone.result).toBeNull();
    const back = reducer(gone, { type: 'restoreResult', result: s.result!, match: s.match });
    expect(back.result).toBe(s.result);
    expect(back.match).toBe(s.match);
    // Someone made other teams meanwhile: the undo doesn't replace them.
    const other = { ...gone, result: result([['a', 'e'], ['b', 'f']], 2) };
    expect(reducer(other, { type: 'restoreResult', result: s.result!, match: null }).result).toBe(other.result);
  });

  it('the undo of a drop puts back the attendance and size the teams were made for', () => {
    const s = base();
    const dropped = reducer(reducer(s, { type: 'togglePresent', id: 'a', now: NOW }), { type: 'setTeamSize', size: 6 });
    expect(dropped.result).toBeNull();
    const back = reducer(dropped, { type: 'restoreResult', result: s.result!, match: null, presentIds: s.presentIds, teamSize: s.teamSize });
    expect(back.presentIds).toEqual(s.presentIds);
    expect(back.teamSize).toBe(4);
    expect(isResultStale(back)).toBe(false);
  });
});
