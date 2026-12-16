// A player's new evening before "התחלת משחק" (v39): kept on the phone so a reload (a new version,
// iOS dropping the app) lands on the same teams instead of an empty home. One per group.
import type { KV } from '../state/groups';
import { NEW_DAY_MS } from '../state/model';
import { parseEvening, type EveningRules } from '../state/evening';
import { parseSplitReply, type SplitReply } from './splitRemote';

export const draftKey = (gid: string) => `kochot:new-evening:${gid}`;

export interface EveningDraft {
  /** Last change (a draft older than the app's new-day rule is dropped). */
  at: number;
  /** Tonight's rules he changed. */
  tonight: Partial<EveningRules>;
  /** The server's split and the splits already shown (re-roll), null = still picking who's here. */
  teams: { reply: SplitReply; shown: number[][]; edited?: TeamsEdit } | null;
}

/** v39: his swaps on the server's split (players on teams + bench, team per player, keeper lists). */
export interface TeamsEdit {
  playerIds: string[];
  subIds: string[];
  assignment: number[];
  gkOrder: string[][];
}

const strs = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === 'string');
const counts = (asg: number[], k: number) => {
  const c = new Array<number>(k).fill(0);
  asg.forEach((t) => c[t]++);
  return c.join();
};

/** An edit that only swaps the reply's own players (same people, same team sizes); null = not one. */
export function parseEdit(raw: unknown, reply: SplitReply): TeamsEdit | null {
  if (!raw || typeof raw !== 'object') return null;
  const e = raw as Partial<TeamsEdit>;
  const k = reply.sizes.length;
  if (!strs(e.playerIds) || !strs(e.subIds) || !Array.isArray(e.assignment) || !Array.isArray(e.gkOrder)) return null;
  if (e.playerIds.length !== reply.playerIds.length || e.subIds.length !== reply.subIds.length || e.assignment.length !== e.playerIds.length) return null;
  const all = [...e.playerIds, ...e.subIds];
  if (new Set(all).size !== all.length || [...all].sort().join() !== [...reply.playerIds, ...reply.subIds].sort().join()) return null;
  if (!e.assignment.every((t) => Number.isInteger(t) && t >= 0 && t < k) || counts(e.assignment, k) !== counts(reply.assignment, k)) return null;
  const asg = e.assignment;
  const ids = e.playerIds;
  const teamOf = new Map(ids.map((id, i) => [id, asg[i]]));
  if (e.gkOrder.length !== k || !e.gkOrder.every((l, t) => strs(l) && l.every((id) => teamOf.get(id) === t))) return null;
  return { playerIds: [...ids], subIds: [...e.subIds], assignment: [...asg], gkOrder: e.gkOrder.map((l) => [...l]) };
}

/** A stored draft, checked (it's JSON from storage). null = none, broken or stale. */
export function parseDraft(raw: unknown, now = Date.now()): EveningDraft | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.at !== 'number' || !Number.isFinite(r.at) || now - r.at > NEW_DAY_MS || r.at - now > 60_000) return null;
  const tonight = parseEvening(r.tonight) ?? {};
  let teams: EveningDraft['teams'] = null;
  const t = r.teams as { reply?: unknown; shown?: unknown; edited?: unknown } | null | undefined;
  if (t && typeof t === 'object') {
    const reply = parseSplitReply(t.reply);
    if (!reply) return { at: r.at, tonight, teams: null };
    const n = reply.assignment.length;
    const shown = Array.isArray(t.shown)
      ? t.shown.filter((a): a is number[] => Array.isArray(a) && a.length === n && a.every((x) => Number.isInteger(x))).slice(-50)
      : [];
    const edited = t.edited === undefined ? null : parseEdit(t.edited, reply);
    teams = { reply, shown: shown.length ? shown : [reply.assignment], ...(edited ? { edited } : {}) };
  }
  return { at: r.at, tonight, teams };
}

export function loadDraft(kv: KV, gid: string, now = Date.now()): EveningDraft | null {
  const d = parseDraft(kv.get(draftKey(gid)), now);
  if (!d) kv.remove(draftKey(gid));
  return d;
}

export function saveDraft(kv: KV, gid: string, d: Omit<EveningDraft, 'at'>, now = Date.now()): void {
  kv.set(draftKey(gid), { at: now, tonight: d.tonight, teams: d.teams });
}

export function clearDraft(kv: KV, gid: string): void {
  kv.remove(draftKey(gid));
}
