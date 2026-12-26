/**
 * "Winner stays" match night, as pure functions over a serialisable state:
 * two teams on the pitch, the rest queue outside. The loser goes to the back
 * of the queue and the next team comes in. A short team that comes on borrows
 * players from the team that just lost (see `borrowNeed`): for that match only,
 * or for good (the state layer moves them, `src/state/borrow.ts`).
 */

export interface Goal {
  team: number;
  scorerId?: string;
  at: number;
}

/**
 * Players from the losing team who play the current match for a short team.
 * They are not moved in the split: when the match ends they go back to their
 * own team. Never empty (the skip was removed in v38; old saved skips load as null).
 */
export interface Borrow {
  team: number;
  from: number;
  ids: string[];
}

export interface MatchRecord {
  a: number;
  b: number;
  goalsA: number;
  goalsB: number;
  /** Team that left the pitch (null when there is no queue). */
  out: number | null;
  goals: Goal[];
  endedAt: number;
  /** Who was borrowed for this match, if anyone. */
  borrow?: Borrow;
  /** Clock time of the match. */
  ms?: number;
  /** Who played for a and b (filled in by the reducer, which knows the rosters). */
  sides?: [string[], string[]];
  /** A level match decided on penalties: the winner stays, as after a normal win. */
  pens?: Pens;
}

/**
 * Penalty shoot-out after a level match. `winner` is `a` or `b` of the record;
 * `a`/`b` are the kicks scored, only when someone entered them (optional).
 * Kicks never count as goals.
 */
export interface Pens {
  winner: number;
  a?: number;
  b?: number;
}

export interface Clock {
  running: boolean;
  /** Timestamp the clock was (re)started; elapsed time survives reloads and screen locks. */
  startedAt: number | null;
  elapsedMs: number;
}

export interface MatchState {
  onPitch: [number, number];
  queue: number[];
  /** Consecutive wins of each team in its current stay on the pitch. */
  streak: number[];
  /** Match number at which each team (last) came onto the pitch. */
  pitchSince: number[];
  /** Goals conceded per team over the whole session (drives keeper rotation). */
  conceded: number[];
  clock: Clock;
  goals: Goal[];
  history: MatchRecord[];
  /** Dominance hint the user dismissed: don't nag again for a while. */
  dismissed: { team: number; atMatch: number } | null;
  /** Borrowers for the current match (null = not decided yet / not needed). */
  borrow: Borrow | null;
  /**
   * Length of the current match when it differs from the default (see `matchLength`). `at` is
   * the match it belongs to (`history.length`), so it lapses by itself when the match ends.
   * Missing (older saved states, or not changed) = the default from the settings.
   */
  length?: MatchLength;
  /** The match (`history.length`) that already got automatic extra time for a draw: only once. */
  extraAt?: number;
  /**
   * Per team, how many places the keeper was moved on from where the goals put him ("שוער הבא",
   * picking who is in goal, or keeping him there when the roster changed). Missing = all 0.
   */
  gkShift?: number[];
}

/** A match length in ms; null = no time limit (the clock counts up and never runs out). */
export interface MatchLength {
  at: number;
  ms: number | null;
}

export function startSession(numTeams: number): MatchState {
  return {
    onPitch: [0, 1],
    queue: Array.from({ length: Math.max(0, numTeams - 2) }, (_, i) => i + 2),
    streak: new Array(numTeams).fill(0),
    pitchSince: new Array(numTeams).fill(0),
    conceded: new Array(numTeams).fill(0),
    clock: { running: false, startedAt: null, elapsedMs: 0 },
    goals: [],
    history: [],
    dismissed: null,
    borrow: null,
  };
}

export function elapsedMs(c: Clock, now: number): number {
  return c.elapsedMs + (c.running && c.startedAt !== null ? Math.max(0, now - c.startedAt) : 0);
}

export function startClock(m: MatchState, now: number): MatchState {
  if (m.clock.running) return m;
  return { ...m, clock: { ...m.clock, running: true, startedAt: now } };
}

export function pauseClock(m: MatchState, now: number): MatchState {
  if (!m.clock.running) return m;
  return { ...m, clock: { running: false, startedAt: null, elapsedMs: elapsedMs(m.clock, now) } };
}

export function resetClock(m: MatchState): MatchState {
  return { ...m, clock: { running: false, startedAt: null, elapsedMs: 0 } };
}

export const MINUTE = 60_000;
/** Match lengths allowed, in minutes (the settings stepper uses the same range). */
export const MIN_MINUTES = 1;
export const MAX_MINUTES = 60;

const clampLength = (ms: number) => Math.min(MAX_MINUTES * MINUTE, Math.max(MIN_MINUTES * MINUTE, Math.round(ms / MINUTE) * MINUTE));

/** The current match's length in ms (null = no limit). `dflt` = the settings' length for a new match. */
export function matchLength(m: MatchState, dflt: number | null): number | null {
  return m.length && m.length.at === m.history.length ? m.length.ms : dflt;
}

/** Set the current match's length (whole minutes, 1–60), or null for no time limit. */
export function setMatchLength(m: MatchState, ms: number | null): MatchState {
  return { ...m, length: { at: m.history.length, ms: ms === null ? null : clampLength(ms) } };
}

/** Added (or taken off) time for this match only, e.g. +1 minute for an injury. No-op without a limit. */
export function adjustMatchLength(m: MatchState, deltaMs: number, dflt: number | null): MatchState {
  const len = matchLength(m, dflt);
  return len === null ? m : setMatchLength(m, len + deltaMs);
}

/**
 * Time left on the clock: negative = overtime, null = no limit. Changing the length mid-match
 * just moves the finish line: the elapsed time stays, so the remaining time follows from it.
 */
export function remainingMs(m: MatchState, now: number, dflt: number | null): number | null {
  const len = matchLength(m, dflt);
  return len === null ? null : len - elapsedMs(m.clock, now);
}

export function score(m: MatchState): [number, number] {
  const [a, b] = m.onPitch;
  return [m.goals.filter((g) => g.team === a).length, m.goals.filter((g) => g.team === b).length];
}

/**
 * A goal. A goal on a clock that never started means the match is on (v46: people score and forget
 * the clock): the clock starts with it, so the match can always be ended. A paused clock stays paused.
 */
export function addGoal(m: MatchState, team: number, now: number, scorerId?: string): MatchState {
  if (!m.onPitch.includes(team)) return m;
  const other = m.onPitch[0] === team ? m.onPitch[1] : m.onPitch[0];
  const conceded = [...m.conceded];
  conceded[other]++;
  const fresh = !m.clock.running && m.clock.elapsedMs === 0;
  return { ...m, goals: [...m.goals, { team, scorerId, at: now }], conceded, ...(fresh ? { clock: { running: true, startedAt: now, elapsedMs: 0 } } : {}) };
}

/** The match of the evening's start button: a new session with the clock already running (v46). */
export function kickOff(numTeams: number, now: number): MatchState {
  return startClock(startSession(numTeams), now);
}

export function setLastScorer(m: MatchState, scorerId: string | undefined): MatchState {
  if (!m.goals.length) return m;
  const goals = [...m.goals];
  goals[goals.length - 1] = { ...goals[goals.length - 1], scorerId };
  return { ...m, goals };
}

export function undoGoal(m: MatchState): MatchState {
  const last = m.goals[m.goals.length - 1];
  if (!last) return m;
  const other = m.onPitch[0] === last.team ? m.onPitch[1] : m.onPitch[0];
  const conceded = [...m.conceded];
  conceded[other] = Math.max(0, conceded[other] - 1);
  return { ...m, goals: m.goals.slice(0, -1), conceded };
}

/** Which team leaves on a draw by default: the one that has been on the pitch longer. Null on the first match. */
export function defaultOutOnDraw(m: MatchState): number | null {
  const [a, b] = m.onPitch;
  if (m.pitchSince[a] === m.pitchSince[b]) return null;
  return m.pitchSince[a] < m.pitchSince[b] ? a : b;
}

/** The team that leaves when the match ends with this score, or null for a draw (ask). */
export function loserOf(m: MatchState): number | null {
  const [ga, gb] = score(m);
  if (ga === gb) return null;
  return ga < gb ? m.onPitch[0] : m.onPitch[1];
}

/**
 * Finish the current match. `out` is the team that leaves (the loser, or the
 * team chosen on a draw). With only two teams nobody leaves.
 */
export function endMatch(m: MatchState, out: number, now: number, pens?: Pens): MatchState {
  const [a, b] = m.onPitch;
  if (out !== a && out !== b) return m;
  const [ga, gb] = score(m);
  // Penalties only decide a level match, and their loser is the team that leaves.
  if (pens && (ga !== gb || pens.winner === out || (pens.winner !== a && pens.winner !== b))) pens = undefined;
  const stayer = out === a ? b : a;
  const winner = pens ? pens.winner : ga === gb ? null : ga > gb ? a : b;
  const matchNo = m.history.length + 1;
  const streak = [...m.streak];
  const pitchSince = [...m.pitchSince];
  let onPitch = m.onPitch;
  let queue = m.queue;
  const hasQueue = m.queue.length > 0;
  if (winner !== null) streak[winner]++;
  if (hasQueue) {
    const [next, ...rest] = m.queue;
    queue = [...rest, out];
    onPitch = (out === a ? [next, stayer] : [stayer, next]) as [number, number];
    streak[out] = 0;
    pitchSince[next] = matchNo;
  } else if (winner !== null) {
    streak[out] = 0;
  }
  return {
    ...m,
    onPitch,
    queue,
    streak,
    pitchSince,
    clock: { running: false, startedAt: null, elapsedMs: 0 },
    goals: [],
    history: [
      ...m.history,
      {
        a,
        b,
        goalsA: ga,
        goalsB: gb,
        out: hasQueue ? out : null,
        goals: m.goals,
        endedAt: now,
        ms: elapsedMs(m.clock, now),
        ...(m.borrow?.ids.length ? { borrow: m.borrow } : {}),
        ...(pens ? { pens: cleanPens(pens, a, b, ga, gb)! } : {}),
      },
    ],
    // Borrowers go back to their own team.
    borrow: null,
  };
}

export interface BorrowNeed {
  /** The short team on the pitch. */
  team: number;
  /** The team that just left (borrowers come from it). */
  from: number;
  /** The team the short team faces. */
  opponent: number;
  need: number;
}

/**
 * A short team on the pitch (it just came on, or it won and stays) completes
 * itself from the team that just left. With nobody just out (the first match,
 * or the queue formed after the last match) it borrows from the team at the
 * back of the queue. `sizes[t]` = players in team t. Null when nobody is short
 * or there is no queue (2 teams).
 */
export function borrowNeed(m: MatchState, sizes: number[], teamSize: number): BorrowNeed | null {
  const last = m.history[m.history.length - 1];
  const from = last && last.out !== null && !m.onPitch.includes(last.out) ? last.out : m.queue[m.queue.length - 1];
  if (from === undefined) return null;
  for (const team of m.onPitch) {
    const need = Math.min(teamSize - (sizes[team] ?? 0), sizes[from] ?? 0);
    if (need > 0) return { team, from, opponent: team === m.onPitch[0] ? m.onPitch[1] : m.onPitch[0], need };
  }
  return null;
}

/** Record who was borrowed for the current match, or clear it with null. */
export function setBorrow(m: MatchState, borrow: Borrow | null): MatchState {
  return { ...m, borrow: borrow ? { ...borrow, ids: [...borrow.ids] } : null };
}

/** Players borrowed into team `t` for the current match. */
export function borrowedInto(m: MatchState, t: number): string[] {
  return m.borrow?.team === t ? m.borrow.ids : [];
}

/** A team added mid-session (late arrivals formed a new team) joins the back of the queue. */
export function addTeam(m: MatchState, team: number): MatchState {
  if (m.queue.includes(team) || m.onPitch.includes(team)) return m;
  const grow = <T>(arr: T[], v: T) => {
    const out = [...arr];
    while (out.length <= team) out.push(v);
    return out;
  };
  return {
    ...m,
    queue: [...m.queue, team],
    streak: grow(m.streak, 0),
    pitchSince: grow(m.pitchSince, m.history.length),
    conceded: grow(m.conceded, 0),
    ...(m.gkShift ? { gkShift: grow(m.gkShift, 0) } : {}),
  };
}

export interface Standing {
  team: number;
  played: number;
  won: number;
  drawn: number;
  lost: number;
  goalsFor: number;
  goalsAgainst: number;
}

export function standings(m: MatchState, numTeams: number): Standing[] {
  const rows: Standing[] = Array.from({ length: numTeams }, (_, team) => ({
    team,
    played: 0,
    won: 0,
    drawn: 0,
    lost: 0,
    goalsFor: 0,
    goalsAgainst: 0,
  }));
  for (const h of m.history) {
    const A = rows[h.a];
    const B = rows[h.b];
    if (!A || !B) continue;
    A.played++;
    B.played++;
    A.goalsFor += h.goalsA;
    A.goalsAgainst += h.goalsB;
    B.goalsFor += h.goalsB;
    B.goalsAgainst += h.goalsA;
    const w = matchWinner(h);
    if (w === null) {
      A.drawn++;
      B.drawn++;
    } else if (w === h.a) {
      A.won++;
      B.lost++;
    } else {
      B.won++;
      A.lost++;
    }
  }
  return rows;
}

/** Goals per player over the session, including the match in progress. Best first. */
export function topScorers(m: MatchState): [string, number][] {
  const count = new Map<string, number>();
  for (const g of [...m.history.flatMap((h) => h.goals), ...m.goals]) {
    if (g.scorerId) count.set(g.scorerId, (count.get(g.scorerId) ?? 0) + 1);
  }
  return [...count].sort((a, b) => b[1] - a[1]);
}

/**
 * A team that keeps winning: 3 wins in a row, or ≥75% wins after 4+ matches.
 * Respects a dismissal for the next two matches.
 */
export function dominantTeam(m: MatchState, numTeams: number): number | null {
  const rows = standings(m, numTeams);
  for (let t = 0; t < numTeams; t++) {
    const r = rows[t];
    const hot = (m.streak[t] ?? 0) >= 3 || (r.played >= 4 && r.won / r.played >= 0.75);
    if (!hot) continue;
    if (m.dismissed && m.dismissed.team === t && m.history.length < m.dismissed.atMatch + 2) continue;
    return t;
  }
  return null;
}

export function dismissDominance(m: MatchState, team: number): MatchState {
  return { ...m, dismissed: { team, atMatch: m.history.length } };
}

/** `gkSwitchGoals` / `every` value: the keeper changes at the start of every match, not after goals. */
export const GK_EVERY_GAME = 0;

/**
 * What a team's keeper rotation counts: goals conceded, or with `GK_EVERY_GAME` the matches it
 * finished tonight. Feed it to keeperAt / keeperIndex as `conceded`.
 */
export function gkCount(m: Pick<MatchState, 'conceded' | 'history'> | null | undefined, t: number, every: number): number {
  if (!m) return 0;
  return every === GK_EVERY_GAME ? m.history.filter((h) => h.a === t || h.b === t).length : (m.conceded[t] ?? 0);
}

/** Index into a team's keeper order: rotate every `every` counts (see gkCount), moved on by `shift`. */
export function keeperIndex(conceded: number, every: number, orderLength: number, shift = 0): number {
  if (orderLength <= 0) return 0;
  const i = Math.floor(conceded / Math.max(1, every)) + shift;
  return ((i % orderLength) + orderLength) % orderLength;
}

/**
 * Who takes turns in goal, in order: the keeper order without the players marked "לא בשער".
 * If that leaves nobody, everyone takes turns.
 */
export function rotation(order: string[], noGK?: ReadonlySet<string>): string[] {
  if (!noGK?.size) return order;
  const r = order.filter((id) => !noGK.has(id));
  return r.length ? r : order;
}

/**
 * The keeper now and the next one in the rotation. Fixed mode: the goals don't move him (only
 * `shift` does: who was picked to stay), no next.
 */
export function keeperAt(
  order: string[],
  conceded: number,
  every: number,
  rotate: boolean,
  noGK?: ReadonlySet<string>,
  shift = 0,
): { now: string | null; next: string | null } {
  const r = rotation(order, noGK);
  if (!r.length) return { now: null, next: null };
  const i = keeperIndex(rotate ? conceded : 0, every, r.length, shift);
  return { now: r[i], next: rotate && r.length > 1 ? r[(i + 1) % r.length] : null };
}

/** A team's keeper shift (0 when there is none). */
export const shiftOf = (m: Pick<MatchState, 'gkShift'> | null | undefined, t: number): number => m?.gkShift?.[t] ?? 0;

/** The match with team `t`'s shift set (kept within 0…len-1 of its rotation). */
export function withShift(m: MatchState, t: number, shift: number, len: number): MatchState {
  const v = len > 0 ? ((shift % len) + len) % len : 0;
  if (shiftOf(m, t) === v) return m;
  const n = Math.max(m.conceded.length, t + 1);
  const gkShift = Array.from({ length: n }, (_, i) => (i === t ? v : shiftOf(m, i)));
  return { ...m, gkShift };
}

/**
 * The shift that puts `id` in goal for a team whose rotation is `order` (null: he isn't in it).
 * The order itself doesn't change.
 */
export function shiftFor(order: string[], id: string, conceded: number, every: number, rotate: boolean, noGK?: ReadonlySet<string>): number | null {
  const r = rotation(order, noGK);
  const at = r.indexOf(id);
  if (at < 0) return null;
  const base = keeperIndex(rotate ? conceded : 0, every, r.length);
  return (((at - base) % r.length) + r.length) % r.length;
}

/** "מי בשער?": put `id` in goal for team `t` now. */
export function pickKeeper(m: MatchState, t: number, order: string[], id: string, every: number, rotate: boolean, noGK?: ReadonlySet<string>): MatchState {
  const s = shiftFor(order, id, gkCount(m, t, every), every, rotate, noGK);
  return s === null ? m : withShift(m, t, s, rotation(order, noGK).length);
}

/** "שוער הבא": the next one in the rotation goes in goal for each of `teams`. */
export function nextKeeper(m: MatchState, teams: number[], orders: (t: number) => string[], noGK?: ReadonlySet<string>): MatchState {
  let out = m;
  for (const t of teams) {
    const len = rotation(orders(t), noGK).length;
    if (len > 1) out = withShift(out, t, shiftOf(out, t) + 1, len);
  }
  return out;
}

/** Swap two players in a keeper order (anything else stays where it is). */
export function swapKeepers(order: string[], a: string, b: string): string[] {
  if (a === b || !order.includes(a) || !order.includes(b)) return order;
  return order.map((id) => (id === a ? b : id === b ? a : id));
}

export function sanitizeMatch(raw: unknown, numTeams: number): MatchState | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Partial<MatchState>;
  const inRange = (t: unknown) => Number.isInteger(t) && (t as number) >= 0 && (t as number) < numTeams;
  if (!Array.isArray(r.onPitch) || r.onPitch.length !== 2 || !r.onPitch.every(inRange) || r.onPitch[0] === r.onPitch[1]) return null;
  const base = startSession(numTeams);
  const fill = (arr: unknown) =>
    Array.from({ length: numTeams }, (_, i) => (Array.isArray(arr) && Number.isFinite(Number(arr[i])) ? Number(arr[i]) : 0));
  const queue = Array.isArray(r.queue) ? r.queue.filter((t) => inRange(t) && !r.onPitch!.includes(t)) : base.queue;
  // Teams missing from both the pitch and the queue go to the back of the queue.
  for (let t = 0; t < numTeams; t++) if (!queue.includes(t) && !r.onPitch.includes(t)) queue.push(t);
  return {
    onPitch: [r.onPitch[0], r.onPitch[1]],
    queue,
    streak: fill(r.streak),
    pitchSince: fill(r.pitchSince),
    conceded: fill(r.conceded),
    clock: {
      running: !!r.clock?.running && typeof r.clock?.startedAt === 'number',
      startedAt: typeof r.clock?.startedAt === 'number' ? r.clock.startedAt : null,
      elapsedMs: Number(r.clock?.elapsedMs) || 0,
    },
    goals: Array.isArray(r.goals) ? r.goals.filter((g) => inRange(g?.team)) : [],
    history: Array.isArray(r.history) ? r.history.filter((h) => inRange(h?.a) && inRange(h?.b)).map(sanitizeRecordPens) : [],
    dismissed: r.dismissed && inRange(r.dismissed.team) ? r.dismissed : null,
    borrow: sanitizeBorrow(r.borrow, numTeams, r.onPitch),
    ...sanitizeLength(r.length, Array.isArray(r.history) ? r.history.filter((h) => inRange(h?.a) && inRange(h?.b)).length : 0),
    ...(Array.isArray(r.gkShift) ? { gkShift: Array.from({ length: numTeams }, (_, i) => (Number.isInteger(r.gkShift![i]) ? Math.max(0, Math.min(1000, r.gkShift![i])) : 0)) } : {}),
    ...(typeof r.extraAt === 'number' && r.extraAt === (Array.isArray(r.history) ? r.history.filter((h) => inRange(h?.a) && inRange(h?.b)).length : 0) ? { extraAt: r.extraAt } : {}),
  };
}

/** Older saved states have no `length` (= the default); a stale or malformed one is dropped. */
function sanitizeLength(raw: unknown, matchNo: number): { length?: MatchLength } {
  if (!raw || typeof raw !== 'object') return {};
  const l = raw as Partial<MatchLength>;
  if (l.at !== matchNo) return {};
  if (l.ms === null) return { length: { at: matchNo, ms: null } };
  return typeof l.ms === 'number' && Number.isFinite(l.ms) && l.ms > 0 ? { length: { at: matchNo, ms: clampLength(l.ms) } } : {};
}

/** Older saved states have no `borrow`; anything malformed, or an old skip (no ids), is dropped (the step just shows again). */
function sanitizeBorrow(raw: unknown, numTeams: number, onPitch: unknown[]): Borrow | null {
  if (!raw || typeof raw !== 'object') return null;
  const b = raw as Partial<Borrow>;
  const inRange = (t: unknown) => Number.isInteger(t) && (t as number) >= 0 && (t as number) < numTeams;
  if (!inRange(b.team) || !inRange(b.from) || b.team === b.from || !onPitch.includes(b.team) || !Array.isArray(b.ids)) return null;
  const ids = [...new Set(b.ids.filter((id): id is string => typeof id === 'string'))];
  return ids.length ? { team: b.team!, from: b.from!, ids } : null;
}

// ---------- penalties ----------

/**
 * End a level match on penalties: `winner` stays, the other team leaves (to
 * the back of the queue, as after a normal loss). `kicks` = shoot-out score as
 * [kicks of onPitch[0], kicks of onPitch[1]], optional. Not level: unchanged.
 */
export function endOnPenalties(m: MatchState, winner: number, now: number, kicks?: [number, number] | null): MatchState {
  const [a, b] = m.onPitch;
  if (winner !== a && winner !== b) return m;
  const [ga, gb] = score(m);
  if (ga !== gb) return m;
  return endMatch(m, winner === a ? b : a, now, { winner, ...(kicks ? { a: kicks[0], b: kicks[1] } : {}) });
}

/** Who won a finished match: on goals, or on penalties after a level score. Null = draw. */
export function matchWinner(h: { a: number; b: number; goalsA: number; goalsB: number; pens?: Pens | null }): number | null {
  if (h.goalsA !== h.goalsB) return h.goalsA > h.goalsB ? h.a : h.b;
  return h.pens && (h.pens.winner === h.a || h.pens.winner === h.b) ? h.pens.winner : null;
}

const kick = (v: unknown) => (Number.isInteger(v) && (v as number) >= 0 && (v as number) <= 99 ? (v as number) : undefined);

/**
 * A valid `pens` for a match a–b ending ga–gb, or null. The kicks are kept
 * only when both are there and the winner scored more; otherwise just the winner.
 */
export function cleanPens(raw: unknown, a: number, b: number, ga: number, gb: number): Pens | null {
  if (!raw || typeof raw !== 'object' || ga !== gb) return null;
  const p = raw as Partial<Pens>;
  if (p.winner !== a && p.winner !== b) return null;
  const ka = kick(p.a);
  const kb = kick(p.b);
  const ok = ka !== undefined && kb !== undefined && (p.winner === a ? ka > kb : kb > ka);
  return ok ? { winner: p.winner, a: ka, b: kb } : { winner: p.winner };
}

/** Older saved records have no `pens`; a malformed one is dropped (the match reads as a plain draw). */
function sanitizeRecordPens(h: MatchRecord): MatchRecord {
  if (h.pens === undefined) return h;
  const { pens, ...rest } = h;
  const clean = cleanPens(pens, h.a, h.b, h.goalsA, h.goalsB);
  return clean ? { ...rest, pens: clean } : rest;
}

/**
 * Time ran out with the score level: add `minutes` of extra time once for this match (whistle and
 * carry on). Returns the match unchanged when it doesn't apply (not level, off, or already given).
 */
export function addDrawExtraTime(m: MatchState, minutes: number, dflt: number | null): MatchState {
  const [ga, gb] = score(m);
  if (ga !== gb || minutes <= 0 || m.extraAt === m.history.length) return m;
  const len = matchLength(m, dflt);
  if (len === null) return m;
  return { ...setMatchLength(m, len + minutes * MINUTE), extraAt: m.history.length };
}

/** This match is in its automatic extra time for a draw. */
export function inDrawExtraTime(m: MatchState): boolean {
  return m.extraAt === m.history.length;
}
