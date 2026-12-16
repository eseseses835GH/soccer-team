// Players waiting for a login (v39). A logged-out phone past FREE_PLAYERS logs in before adding
// them; logins often reload the page (Google redirect, the email link in a new tab), so what was
// being added is kept on the phone, not only in memory, and finished once logged in. Pure (KV in).
import type { KV } from '../state/groups';
import type { Backup } from '../state/io';
import type { Player } from '../state/model';
import { nameKey } from '../state/whatsapp';

export const PENDING_ADD = 'kochot:pendingAdd';
/** Kept a day: a login that takes longer was given up. */
export const PENDING_ADD_MS = 24 * 3600_000;

/** How the add goes on once logged in (what the screen would have done next). */
export interface PendingFlow {
  /** Ids to rate one tap each ("בוא נדרג אותם"). */
  rate?: string[];
  /** Everyone added is ticked for tonight once done (the fast start). */
  tonight?: boolean;
  /** Added as here tonight right away (addPlayer's `present`). */
  present?: boolean;
  /** A backup file: merged whole (constraints, history), not only its players. */
  backup?: Backup;
}

export interface PendingAdd extends PendingFlow {
  id: string;
  gid: string;
  /** The page that asked: its own in-memory continuation finishes it there. */
  page: string;
  at: number;
  players: Player[];
}

const isRecord = (r: unknown): r is PendingAdd => {
  const x = r as PendingAdd | null;
  return !!x && typeof x.id === 'string' && typeof x.gid === 'string' && typeof x.page === 'string' && typeof x.at === 'number' && Array.isArray(x.players);
};

/** Keep it (one at a time: a newer add replaces it). A backup too big to keep is dropped first. */
export function savePendingAdd(kv: KV, rec: PendingAdd): boolean {
  if (kv.set(PENDING_ADD, rec)) return true;
  if (!rec.backup) return false;
  const { backup: _, ...rest } = rec;
  return kv.set(PENDING_ADD, rest);
}

/** What's waiting, if still fresh (an old or broken one is removed). */
export function loadPendingAdd(kv: KV, now = Date.now()): PendingAdd | null {
  const r = kv.get(PENDING_ADD);
  if (r == null) return null;
  if (!isRecord(r) || now - r.at > PENDING_ADD_MS || r.at > now + 60_000) {
    kv.remove(PENDING_ADD);
    return null;
  }
  return r;
}

/** Claim it to finish it: whoever takes it first (this page or another tab) is the only one that adds. */
export function takePendingAdd(kv: KV, id: string, now = Date.now()): PendingAdd | null {
  const r = loadPendingAdd(kv, now);
  if (!r || r.id !== id) return null;
  kv.remove(PENDING_ADD);
  return r;
}

export function dropPendingAdd(kv: KV, id?: string) {
  const r = kv.get(PENDING_ADD) as PendingAdd | null;
  if (r && id && r.id !== id) return;
  kv.remove(PENDING_ADD);
}

/** The pending players that aren't in the roster yet (by id or name; the roster may have changed meanwhile). */
export function freshPlayers(roster: Pick<Player, 'id' | 'name'>[], players: Player[]): Player[] {
  const ids = new Set(roster.map((p) => p.id));
  const names = new Set(roster.map((p) => nameKey(p.name)));
  const out: Player[] = [];
  for (const p of players) {
    const k = nameKey(p.name);
    if (ids.has(p.id) || names.has(k)) continue;
    ids.add(p.id);
    names.add(k);
    out.push(p);
  }
  return out;
}
