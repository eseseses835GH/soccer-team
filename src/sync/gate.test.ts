import { describe, expect, it } from 'vitest';
import { loadIndex, INDEX_KEY, type GroupMeta, type KV } from '../state/groups';
import { sampleSquad } from '../state/sample';
import { MAX_PLAYERS, afterLoginQueue, gateNewGroup, gatePlayers, gateTeams, limitText, ownCount, shouldAutoUpload } from './gate';
import { SyncError, fail } from './supabase';

const own = (n: number, from = 0) => Array.from({ length: n }, (_, i) => ({ id: `p${from + i}` }));
const meta = (m: Partial<GroupMeta> = {}): GroupMeta => ({ id: 'g', name: 'הקבוצה שלי', synced: false, createdAt: 0, ...m });

describe('adding players never needs a login (v40)', () => {
  it('any number, logged out or in', () => {
    expect(gatePlayers(own(4), own(1, 4))).toBe('ok');
    expect(gatePlayers([], own(19))).toBe('ok');
    expect(gatePlayers(own(9), own(2))).toBe('ok'); // same ids: nothing new
  });

  it(`a group holds at most ${MAX_PLAYERS} players, for everyone`, () => {
    expect(gatePlayers(own(MAX_PLAYERS - 1), own(1, 500))).toBe('ok');
    expect(gatePlayers(own(MAX_PLAYERS), own(1, 500))).toBe('full');
    expect(gatePlayers(own(MAX_PLAYERS), own(2))).toBe('ok'); // nothing new
  });
});

describe('making teams asks a logged-out organizer to log in (v40)', () => {
  it('own players, logged out', () => {
    expect(gateTeams(true, own(1))).toBe('teams');
    expect(gateTeams(false, own(20))).toBe('ok');
  });
  it('never for sample players or the demo group', () => {
    const sample = sampleSquad();
    expect(ownCount([...sample, ...own(2)])).toBe(2);
    expect(gateTeams(true, sample)).toBe('ok');
    expect(gateTeams(true, own(10), true)).toBe('ok');
  });
});

describe('one group when logged out', () => {
  it('"+ קבוצה חדשה" asks to log in', () => {
    expect(gateNewGroup(true)).toBe('group');
    expect(gateNewGroup(false)).toBe('ok');
  });
});

describe('blocked action → login → continues', () => {
  /** The app's flow in miniature: gate, open login with the action, the login fires the queue. */
  function app(loggedOut: boolean) {
    const q = afterLoginQueue();
    const players = own(6);
    const opened: string[] = [];
    let teams = 0;
    const make = () => {
      const r = gateTeams(loggedOut, players);
      const go = () => teams++;
      if (r === 'teams') {
        opened.push(r);
        q.set(go);
      } else go();
    };
    return { q, opened, make, teams: () => teams };
  }

  it('"עושים כוחות" opens login and makes the teams after it', () => {
    const a = app(true);
    a.make();
    expect(a.opened).toEqual(['teams']);
    expect(a.teams()).toBe(0);
    expect(a.q.run()).toBe(true);
    expect(a.teams()).toBe(1);
    expect(a.q.run()).toBe(false); // only once (a token refresh doesn't make them again)
  });

  it('closing the login sheet drops it', () => {
    const a = app(true);
    a.make();
    a.q.clear();
    a.q.run();
    expect(a.teams()).toBe(0);
  });

  it('logged in: right away', () => {
    const a = app(false);
    a.make();
    expect(a.opened).toEqual([]);
    expect(a.teams()).toBe(1);
  });
});

describe('local group goes to the cloud after login', () => {
  const app = { players: own(2) };
  it('uploads the open local group with own players once logged in', () => {
    expect(shouldAutoUpload({ loggedIn: true, meta: meta(), app, pendingJoin: false })).toBe(true);
    expect(shouldAutoUpload({ loggedIn: false, meta: meta(), app, pendingJoin: false })).toBe(false);
  });
  it('never a group kept on the phone after it was gone from the server', () => {
    expect(shouldAutoUpload({ loggedIn: true, meta: { ...meta(), keepLocal: true }, app, pendingJoin: false })).toBe(false);
  });
  it('not an empty or sample-only group, unless it was created logged in', () => {
    expect(shouldAutoUpload({ loggedIn: true, meta: meta(), app: { players: [] }, pendingJoin: false })).toBe(false);
    expect(shouldAutoUpload({ loggedIn: true, meta: meta(), app: { players: sampleSquad() }, pendingJoin: false })).toBe(false);
    expect(shouldAutoUpload({ loggedIn: true, meta: meta({ upload: true }), app: { players: [] }, pendingJoin: false })).toBe(true);
  });
  it('never a synced group, a player group, or while an invite is joined', () => {
    expect(shouldAutoUpload({ loggedIn: true, meta: meta({ synced: true }), app, pendingJoin: false })).toBe(false);
    expect(shouldAutoUpload({ loggedIn: true, meta: meta({ role: 'player' }), app, pendingJoin: false })).toBe(false);
    expect(shouldAutoUpload({ loggedIn: true, meta: meta(), app, pendingJoin: true })).toBe(false);
  });
  it('the "created logged in" mark survives a reload, and only for local groups', () => {
    const m = new Map<string, unknown>([[INDEX_KEY, { v: 1, currentId: 'a', groups: [meta({ id: 'a', upload: true }), meta({ id: 'b', synced: true, upload: true })] }]]);
    const kv: KV = { get: (k) => m.get(k) ?? null, set: (k, v) => (m.set(k, v), true), remove: (k) => void m.delete(k) };
    const idx = loadIndex(kv);
    expect(idx.groups[0].upload).toBe(true);
    expect(idx.groups[1].upload).toBeUndefined();
  });
});

describe('server caps', () => {
  it('54000 is a limit error, named in Hebrew', () => {
    let err: unknown;
    try {
      fail({ code: '54000', message: 'groups_limit' });
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(SyncError);
    expect((err as SyncError).code).toBe('limit');
    expect(limitText('groups_limit')).toBe('אפשר לפתוח עד 20 קבוצות בחשבון');
    expect(limitText('players_limit')).toContain('200');
    expect(limitText('memberships_limit')).toContain('50');
    expect(limitText('something new')).toBe('הגעתם למגבלה של השרת');
  });
});
