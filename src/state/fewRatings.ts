// "עושים כוחות" with mostly unrated players (v44): ask once per session whether to rate them first.
// There is no "rated" flag: a player counts as unrated when nothing was ever set for him — no
// organizer or player votes, no cards, no positions or keeper mark, and every attribute still at the
// default 5 (what an import or a skipped quick rating leaves). A real "5 and nothing else" reads as
// unrated too; that only tips the count, and the question is asked once.
import { ATTR_KEYS } from '../engine';
import type { Player } from './model';
import { levelFromVotes, type VoteRow } from './playerVotes';

const ASKED = 'kochot:few-ratings-asked';

export function isUnrated(p: Player, rows: VoteRow[]): boolean {
  if (p.levelVotes && Object.keys(p.levelVotes).length) return false;
  if (levelFromVotes(p.levelVotes, rows, p.id) !== null) return false;
  if (p.cards?.length || p.positions?.length || p.canGK) return false;
  return ATTR_KEYS.every((k) => p.attrs[k] === 5);
}

/** Tonight's regulars (guests left out) still unrated, when they are more than half of them; else null. */
export function fewRatings(present: Player[], rows: VoteRow[]): string[] | null {
  const regulars = present.filter((p) => !p.occasional);
  const unrated = regulars.filter((p) => isUnrated(p, rows));
  return regulars.length >= 4 && unrated.length * 2 > regulars.length ? unrated.map((p) => p.id) : null;
}

/** Asked already in this session (the tab): never again until it closes. */
export function fewRatingsAsked(): boolean {
  try {
    return !!sessionStorage.getItem(ASKED);
  } catch {
    return true;
  }
}

export function markFewRatingsAsked() {
  try {
    sessionStorage.setItem(ASKED, 'true');
  } catch {
    /* ignore */
  }
}
