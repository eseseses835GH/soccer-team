import {
  ATTR_KEYS,
  DEFAULT_OPTIONS,
  DEFAULT_WEIGHTS,
  MAX_TEAM_SIZE,
  MIN_TEAM_SIZE,
  type Attributes,
  type Constraints,
  type EngineOptions,
  type Player as EnginePlayer,
  type Solution,
  type Weights,
} from '../engine';
import { migrateCards, toHalf, type CardId } from './cards';
import { sanitizePositions } from './positions';
import { sanitizeVotes, type LevelVotes } from './votes';
import { sanitizeCard, sanitizePhoto, type CardStyle } from '../photos/style';
import { sanitizeForm } from './form';
import type { MatchState } from '../match/match';
import { sanitizeMatch } from '../match/match';
import { addEvening, buildEvening, sanitizeHistory, type EveningRecord } from './history';

export interface Player extends EnginePlayer {
  cards: CardId[];
  /** Synced groups: each organizer's 1–10 level by auth user id; the level is their average (votes.ts). */
  levelVotes?: LevelVotes;
  /** v23: a guest ("אורח"), not a regular: listed under "מזדמנים", left out of check-in and rating (guests.ts). */
  occasional?: true;
  /** A player asked for him as a regular ("קבוע בקבוצה"); a guest until an organizer approves (guests.ts). */
  pendingRegular?: true;
  /** "לא בשער": never in the keeper rotation (left out of the field when false). */
  noGK?: true;
  /** Cloud groups: version of his photo in the `player-photos` bucket (server-owned, set_player_photo). */
  photo?: string;
  /** Cloud groups: the style he chose for his player card (server-owned, set_my_card). */
  card?: CardStyle;
  /** Cloud groups (v37): "כושר אחרון", ±1.5 on top of the level when splitting (server-owned, review_evening; form.ts). */
  form?: number;
}

/** Ids out of the keeper rotation: marked "לא בשער" on the player, plus tonight's `result.outGK`. */
export function noGKIds(players: readonly { id: string; noGK?: boolean }[], result?: { outGK?: readonly string[] } | null): Set<string> {
  const out = new Set(players.filter((p) => p.noGK).map((p) => p.id));
  for (const id of result?.outGK ?? []) out.add(id);
  return out;
}

/** Take a player out of goal (or put him back) for this evening only; empty → no field. */
export function withOutGK<R extends { outGK?: string[] }>(r: R, id: string, out: boolean): R {
  const { outGK: was = [], ...rest } = r;
  const ids = out ? [...new Set([...was, id])] : was.filter((x) => x !== id);
  return (ids.length ? { ...rest, outGK: ids } : rest) as R;
}

/** Mark or unmark "לא בשער". Marking him also drops 🧤 טוב בשער (the two contradict each other). */
export function withNoGK<T extends { canGK: boolean; noGK?: true }>(p: T, on: boolean): T {
  const { noGK: _, ...rest } = p;
  return (on ? { ...rest, canGK: false, noGK: true } : rest) as T;
}

export type GkMode = 'rotate' | 'fixed';

export const BIBS = [
  { id: 'red', emoji: '🔴', name: 'אדומים', color: 'var(--bib-red)' },
  { id: 'blue', emoji: '🔵', name: 'כחולים', color: 'var(--bib-blue)' },
  { id: 'yellow', emoji: '🟡', name: 'צהובים', color: 'var(--bib-yellow)' },
  { id: 'green', emoji: '🟢', name: 'ירוקים', color: 'var(--bib-green)' },
  { id: 'orange', emoji: '🟠', name: 'כתומים', color: 'var(--bib-orange)' },
  { id: 'white', emoji: '⚪', name: 'לבנים', color: 'var(--bib-white)' },
  { id: 'black', emoji: '⚫', name: 'שחורים', color: 'var(--bib-black)' },
  { id: 'purple', emoji: '🟣', name: 'סגולים', color: 'var(--bib-purple)' },
] as const;
export type BibId = (typeof BIBS)[number]['id'];
const BIB_IDS = new Set<string>(BIBS.map((b) => b.id));

/** 'auto' follows the phone's light/dark setting. */
export type Theme = 'auto' | 'light' | 'dark';

/** Main colour of buttons, ticks and the score. The shades live in styles.css (`data-accent`). */
export const ACCENTS = [
  { id: 'green', name: 'ירוק', swatch: '#0b7a43' },
  { id: 'blue', name: 'כחול', swatch: '#1f5fcc' },
  { id: 'purple', name: 'סגול', swatch: '#7444c4' },
  { id: 'orange', name: 'כתום', swatch: '#c2560a' },
  { id: 'pink', name: 'ורוד', swatch: '#c22f6e' },
] as const;
export type AccentId = (typeof ACCENTS)[number]['id'];
const ACCENT_IDS = new Set<string>(ACCENTS.map((a) => a.id));

/** Match sounds (goal air horn + referee whistles) on or off; the goal animation always plays. */
export type GoalSound = 'on' | 'off';

export interface Settings {
  weights: Weights;
  leadershipThreshold: number;
  gkMode: GkMode;
  /** Keepers rotate every N goals conceded: 1 or 2, or 0 = every match (GK_EVERY_GAME). */
  gkSwitchGoals: number;
  matchMinutes: number;
  /** No time limit: the match clock counts up and never runs out (groups that play to a number of goals). */
  matchNoLimit: boolean;
  /** Level when the time runs out: this many minutes of extra time are added once (0 = off). */
  drawExtraMinutes: number;
  /** The group has bibs: teams are named after them. Off = "קבוצה 1", "קבוצה 2"… in fixed colours. */
  hasBibs: boolean;
  /** Bib colours the group owns, in the order teams get them (kept while `hasBibs` is off). */
  bibs: BibId[];
  /** Look of the app on this phone (not taken from an imported backup). */
  theme: Theme;
  accent: AccentId;
  /** Per phone, like the look. */
  goalSound: GoalSound;
}

export interface GameResult {
  /** Players on teams, index-aligned with `assignment`. */
  playerIds: string[];
  /** Substitutes: present but not on a team. */
  subIds: string[];
  teamSize: number;
  numTeams: number;
  /** Team sizes the split was made for (largest first). */
  sizes: number[];
  assignment: number[];
  /** Assignment before manual swaps (for "undo swaps"). */
  generated: number[];
  /** Near-optimal alternatives for re-roll (empty after a late arrival: re-roll then re-runs the search). */
  pool: Solution[];
  shown: number[][];
  /** Goalkeeper rotation per team (player ids, first = starts in goal). */
  gkOrder: string[][];
  createdAt: number;
  /** Teams made by a shuffle: the id of the night's first evening record (see eveningId). */
  night?: string;
  /** "להוציא מהשער" in the keeper order: out of goal for this evening only (kept by shuffles, gone with a new evening). */
  outGK?: string[];
}

export interface AppState {
  version: 2;
  players: Player[];
  presentIds: string[];
  /** Attendance of the previous game day ("same as last time"). */
  lastPresentIds: string[];
  /** When attendance/teams were last touched; a new game day starts fresh. */
  dayAt: number;
  teamSize: number;
  settings: Settings;
  constraints: Constraints;
  result: GameResult | null;
  match: MatchState | null;
  /** Past evenings, newest first (see history.ts). */
  history: EveningRecord[];
}

export const DEFAULT_SETTINGS: Settings = {
  weights: { ...DEFAULT_WEIGHTS },
  leadershipThreshold: DEFAULT_OPTIONS.leadershipThreshold,
  gkMode: 'rotate',
  gkSwitchGoals: 1,
  matchMinutes: 8,
  matchNoLimit: false,
  drawExtraMinutes: 2,
  hasBibs: false,
  bibs: BIBS.map((b) => b.id),
  theme: 'auto',
  accent: 'green',
  goalSound: 'on',
};

export const INITIAL_STATE: AppState = {
  version: 2,
  players: [],
  presentIds: [],
  lastPresentIds: [],
  dayAt: 0,
  teamSize: 5,
  settings: DEFAULT_SETTINGS,
  constraints: { together: [], apart: [] },
  result: null,
  match: null,
  history: [],
};

/** A new game day starts this long after the last activity. */
export const NEW_DAY_MS = 12 * 60 * 60 * 1000;

export function defaultAttrs(level = 5): Attributes {
  const a = {} as Attributes;
  for (const k of ATTR_KEYS) a[k] = level;
  return a;
}

export function engineOptions(s: Settings): EngineOptions {
  return {
    ...DEFAULT_OPTIONS,
    weights: s.weights,
    leadershipThreshold: s.leadershipThreshold,
    gkPenalty: s.gkMode === 'fixed' ? DEFAULT_OPTIONS.gkPenalty : 0,
  };
}

export function newId(): string {
  try {
    if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) return crypto.randomUUID();
  } catch {
    /* fall through */
  }
  return Math.random().toString(36).slice(2) + Date.now().toString(36);
}

/**
 * How a team is called. With bibs a team is a plural noun ("האדומים ניצחו"), without bibs
 * it's "קבוצה 1", singular feminine ("קבוצה 1 ניצחה"). Build sentences from these fields and
 * `verb()` instead of gluing "ה" to the name.
 */
export interface TeamLook {
  /** Headers and lists: "אדומים" / "קבוצה 1". */
  name: string;
  /** Subject or object, with the article: "האדומים" / "קבוצה 1". */
  the: string;
  /** "לאדומים" / "לקבוצה 1". */
  to: string;
  /** "מהאדומים" / "מקבוצה 1". */
  from: string;
  /** "באדומים" / "בקבוצה 1". */
  in: string;
  /** Plural noun (bibs) or a singular "קבוצה N". */
  plural: boolean;
  emoji: string;
  color: string;
}

/** Colours of numbered teams (no bibs): clearly different from each other in light and dark. */
const NUMBERED = [
  { emoji: '🔵', color: 'var(--bib-blue)' },
  { emoji: '🟠', color: 'var(--bib-orange)' },
  { emoji: '🟣', color: 'var(--bib-purple)' },
  { emoji: '🟢', color: 'var(--bib-green)' },
  { emoji: '🔴', color: 'var(--bib-red)' },
  { emoji: '🟡', color: 'var(--bib-yellow)' },
  { emoji: '⚫', color: 'var(--bib-black)' },
  { emoji: '⚪', color: 'var(--bib-white)' },
] as const;

/** Stored in history records for a numbered team ("n1" = קבוצה 1). */
export const numberedBib = (t: number) => `n${t + 1}`;

function numberedLook(t: number): TeamLook {
  const name = `קבוצה ${t + 1}`;
  const c = NUMBERED[t % NUMBERED.length];
  return { name, the: name, to: `ל${name}`, from: `מ${name}`, in: `ב${name}`, plural: false, emoji: c.emoji, color: c.color };
}

/**
 * Look of a stored bib id: a bib colour, "n2" (numbered team 2), or anything else (old records with
 * more teams than bibs, '' ) → numbered by the team's position `t`.
 */
export function bibLook(bib: string | undefined, t: number): TeamLook {
  const b = BIBS.find((x) => x.id === bib);
  if (b) return { name: b.name, the: `ה${b.name}`, to: `ל${b.name}`, from: `מה${b.name}`, in: `ב${b.name}`, plural: true, emoji: b.emoji, color: b.color };
  const n = /^n(\d+)$/.exec(bib ?? '');
  return numberedLook(n ? Number(n[1]) - 1 : t);
}

/** Bib id of each team position as stored in the history (`n1`, `n2`… without bibs). */
export function teamBibs(settings: Settings, numTeams: number): string[] {
  return Array.from({ length: numTeams }, (_, t) => (settings.hasBibs ? (settings.bibs[t] ?? numberedBib(t)) : numberedBib(t)));
}

export function teamLook(settings: Settings, t: number): TeamLook {
  return bibLook(teamBibs(settings, t + 1)[t], t);
}

/** Verb agreeing with the team: `verb(look, 'ניצחו', 'ניצחה')`. */
export const verb = (look: TeamLook, plural: string, singular: string) => (look.plural ? plural : singular);

const num = (v: unknown, lo: number, hi: number, dflt: number) => {
  const n = Number(v);
  return Number.isFinite(n) && n >= lo && n <= hi ? n : dflt;
};

export function sanitizePlayer(p: unknown): Player | null {
  if (!p || typeof p !== 'object') return null;
  const r = p as Partial<Player> & { attrs?: Record<string, unknown> };
  if (typeof r.id !== 'string' || typeof r.name !== 'string' || !r.name.trim()) return null;
  const attrs = defaultAttrs(toHalf(num(r.attrs?.overall, 1, 10, 5)));
  for (const k of ATTR_KEYS) {
    // v1 had "coordination" where v2 has "passing".
    const raw = r.attrs?.[k] ?? (k === 'passing' ? r.attrs?.coordination : undefined);
    const v = Number(raw);
    if (Number.isFinite(v)) attrs[k] = Math.min(10, Math.max(1, toHalf(v)));
  }
  // v7: old card deltas → today's (unless hand-tuned); the dropped 🧱 card becomes 🛡️ הגנה.
  const m = migrateCards(r.cards, attrs);
  // No positions (and players from before positions existed) = the field is left out, so such a
  // player looks exactly as before: synced docs and backups don't change for nothing.
  const positions = sanitizePositions([...(Array.isArray(r.positions) ? r.positions : []), ...(m.addDef ? ['def'] : [])]);
  // Same for votes: players nobody voted on (local groups, logged out) have no field.
  const levelVotes = sanitizeVotes(r.levelVotes);
  const photo = sanitizePhoto(r.photo);
  const card = sanitizeCard(r.card);
  const form = sanitizeForm(r.form);
  return {
    id: r.id,
    name: r.name.trim().slice(0, 24),
    attrs: m.attrs,
    canGK: !!r.canGK,
    cards: m.cards,
    ...(positions.length ? { positions } : {}),
    ...(levelVotes ? { levelVotes } : {}),
    ...(r.occasional === true ? { occasional: true as const } : {}),
    ...(r.occasional === true && r.pendingRegular === true ? { pendingRegular: true as const } : {}),
    ...(r.noGK === true ? { noGK: true as const } : {}),
    ...(photo ? { photo } : {}),
    ...(card ? { card } : {}),
    ...(form !== undefined ? { form } : {}),
  };
}

/** Keeper switch: 0 (every match), 1 or 2 goals. Older saves had up to 5 goals: 3+ become 2. */
function gkEvery(v: unknown): number {
  if (typeof v !== 'number' || !Number.isFinite(v)) return 1;
  const n = Math.round(v);
  return n === 0 ? 0 : n >= 2 ? 2 : 1;
}

export function sanitizeSettings(raw: unknown): Settings {
  const r = (raw ?? {}) as Partial<Settings>;
  const weights = { ...DEFAULT_WEIGHTS };
  for (const k of ATTR_KEYS) weights[k] = num(r.weights?.[k], 0, 10, DEFAULT_WEIGHTS[k]);
  const bibs = Array.isArray(r.bibs) ? r.bibs.filter((b): b is BibId => BIB_IDS.has(b)) : [];
  const cleanBibs = bibs.length >= 2 ? [...new Set(bibs)] : DEFAULT_SETTINGS.bibs;
  return {
    weights,
    leadershipThreshold: num(r.leadershipThreshold, 1, 10, DEFAULT_SETTINGS.leadershipThreshold),
    gkMode: r.gkMode === 'fixed' ? 'fixed' : 'rotate',
    gkSwitchGoals: gkEvery(r.gkSwitchGoals),
    matchMinutes: Math.round(num(r.matchMinutes, 1, 60, DEFAULT_SETTINGS.matchMinutes)),
    matchNoLimit: r.matchNoLimit === true,
    drawExtraMinutes: Math.round(num(r.drawExtraMinutes, 0, 10, 2)),
    // Before v7 everyone had bibs. Whoever changed the list (picked their colours) keeps them on;
    // the untouched default list means they never set it up, so they get numbered teams.
    hasBibs: typeof r.hasBibs === 'boolean' ? r.hasBibs : cleanBibs.join() !== DEFAULT_SETTINGS.bibs.join(),
    bibs: cleanBibs,
    theme: r.theme === 'light' || r.theme === 'dark' ? r.theme : 'auto',
    accent: typeof r.accent === 'string' && ACCENT_IDS.has(r.accent) ? r.accent : 'green',
    // Older versions had 'all' (crowd + announcer) and 'crowd': both mean sound on.
    goalSound: r.goalSound === 'off' ? 'off' : 'on',
  };
}

/** Validate/repair anything loaded from storage (v1 or v2) so a bad blob never crashes the app. */
export function sanitize(raw: unknown, now = Date.now()): AppState {
  if (!raw || typeof raw !== 'object') return INITIAL_STATE;
  const r = raw as Partial<AppState> & { version?: number };
  const players = Array.isArray(r.players) ? r.players.map(sanitizePlayer).filter((p): p is Player => !!p) : [];
  const ids = new Set(players.map((p) => p.id));
  const validPair = (pr: unknown): pr is [string, string] =>
    Array.isArray(pr) && pr.length === 2 && ids.has(pr[0]) && ids.has(pr[1]) && pr[0] !== pr[1];
  const presentIds = Array.isArray(r.presentIds) ? r.presentIds.filter((id) => ids.has(id)) : [];
  const lastPresentIds = Array.isArray(r.lastPresentIds) ? r.lastPresentIds.filter((id) => ids.has(id)) : [];

  let result: GameResult | null = null;
  // v1 results have a different shape; only keep v2 ones that still make sense.
  if (r.version === 2 && r.result) {
    const g = r.result;
    const ok =
      Array.isArray(g.playerIds) &&
      Array.isArray(g.assignment) &&
      g.assignment.length === g.playerIds.length &&
      g.playerIds.every((id) => ids.has(id)) &&
      Array.isArray(g.subIds) &&
      g.subIds.every((id) => ids.has(id)) &&
      Number.isInteger(g.numTeams) &&
      g.assignment.every((t) => Number.isInteger(t) && t >= 0 && t < g.numTeams);
    if (ok) {
      const { night, outGK, ...rest } = g;
      const outIds = Array.isArray(outGK) ? [...new Set(outGK.filter((id) => typeof id === 'string' && ids.has(id)))] : [];
      result = {
        ...rest,
        ...(typeof night === 'string' && night && night.length <= 64 ? { night } : {}),
        ...(outIds.length ? { outGK: outIds } : {}),
        pool: Array.isArray(g.pool) ? g.pool.filter((s) => s?.assignment?.length === g.playerIds.length) : [],
        shown: Array.isArray(g.shown) ? g.shown : [],
        generated: g.generated?.length === g.assignment.length ? g.generated : g.assignment,
        gkOrder: Array.isArray(g.gkOrder) ? g.gkOrder.map((l) => (Array.isArray(l) ? l.filter((id) => ids.has(id)) : [])) : [],
        sizes: Array.isArray(g.sizes) ? g.sizes : [],
      };
    }
  }

  let state: AppState = {
    version: 2,
    players,
    presentIds,
    lastPresentIds,
    dayAt: num(r.dayAt, 0, Number.MAX_SAFE_INTEGER, 0),
    teamSize: Math.round(num(r.teamSize, MIN_TEAM_SIZE, MAX_TEAM_SIZE, 5)),
    settings: sanitizeSettings(r.settings),
    constraints: {
      together: Array.isArray(r.constraints?.together) ? r.constraints.together.filter(validPair) : [],
      apart: Array.isArray(r.constraints?.apart) ? r.constraints.apart.filter(validPair) : [],
    },
    result,
    match: result ? sanitizeMatch(r.match, result.numTeams) : null,
    history: sanitizeHistory(r.history),
  };

  // Games aren't weekly and attendance changes: a new day starts with an empty list.
  if (state.dayAt && now - state.dayAt > NEW_DAY_MS && (state.presentIds.length || state.result)) {
    // Nobody pressed "end the evening": save it to the history before it's cleared.
    const evening =
      state.match && state.result
        ? buildEvening({ match: state.match, result: state.result, players, bibs: teamBibs(state.settings, state.result.numTeams), now: state.dayAt })
        : null;
    state = {
      ...state,
      history: addEvening(state.history, evening),
      lastPresentIds: state.presentIds.length ? state.presentIds : state.lastPresentIds,
      presentIds: [],
      result: null,
      match: null,
    };
  }
  return state;
}

/** Length of a new match from the settings, in ms (null = no time limit). */
export function defaultMatchMs(s: Settings): number | null {
  return s.matchNoLimit ? null : s.matchMinutes * 60_000;
}
