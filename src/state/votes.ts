// Level = the average of the organizers' ratings (DECISIONS → "Level = organizers' average (v9)").
// A player of a synced group may carry `levelVotes`: the 1–10 level each organizer (by auth user
// id) gave him. With votes, his level (`attrs.overall`) is their mean to the nearest half.
import { ATTR_KEYS, type Attributes } from '../engine';
import { applyCards, type CardId } from './cards';

export type LevelVotes = Record<string, number>;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** More organizers than this per group is unrealistic; it bounds a corrupt blob. */
const MAX_VOTES = 50;

/** Valid votes only (user ids are UUIDs, levels 1–10 in halves, v40); undefined when none are left. */
export function sanitizeVotes(raw: unknown): LevelVotes | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const out: LevelVotes = {};
  let n = 0;
  for (const [id, v] of Object.entries(raw as Record<string, unknown>)) {
    if (n >= MAX_VOTES) break;
    if (UUID.test(id) && typeof v === 'number' && Number.isInteger(v * 2) && v >= 1 && v <= 10) {
      out[id.toLowerCase()] = v;
      n++;
    }
  }
  return n ? out : undefined;
}

/** The mean to the nearest half, a quarter up (6 and 7 → 6.5; 7, 7, 8 → 7.5; v40). null without votes. */
export function averageLevel(votes: LevelVotes | undefined): number | null {
  const vs = Object.values(votes ?? {});
  if (!vs.length) return null;
  return Math.min(10, Math.max(1, Math.floor((2 * vs.reduce((a, b) => a + b, 0)) / vs.length + 0.5) / 2));
}

/** True when the sliders were moved away from what level + cards give. */
export const isTuned = (attrs: Attributes, cards: CardId[]) => {
  const base = applyCards(attrs.overall, cards);
  return ATTR_KEYS.some((k) => attrs[k] !== base[k]);
};

/**
 * The attributes at a new level: rebuilt from level + cards like a level change in the form,
 * unless they were tuned by hand; then only `overall` moves.
 */
export function attrsAtLevel(attrs: Attributes, cards: CardId[], level: number): Attributes {
  if (attrs.overall === level) return attrs;
  return isTuned(attrs, cards) ? { ...attrs, overall: level } : applyCards(level, cards);
}

/** Merge votes three-way per organizer: union by user id; for the same user, the side that changed wins. */
export function mergeVotes(base: LevelVotes | undefined, local: LevelVotes | undefined, remote: LevelVotes | undefined): LevelVotes | undefined {
  const b = base ?? {};
  const l = local ?? {};
  const r = remote ?? {};
  const out: LevelVotes = {};
  for (const id of new Set([...Object.keys(l), ...Object.keys(r)])) {
    const v = l[id] === b[id] ? (r[id] ?? l[id]) : (l[id] ?? r[id]);
    if (v !== undefined) out[id] = v;
  }
  return Object.keys(out).length ? out : undefined;
}

/**
 * A player's level switches to the average of everyone's votes only once this many distinct raters
 * (organizers and players together) voted on him (v18). Until then it stays what the organizers set.
 */
export const MIN_RATERS = 3;

/**
 * The level the votes give: with MIN_RATERS or more voters in `all` (organizers + players, one per
 * login), their average; otherwise the organizers' own average (v9); null = leave the level as is.
 */
export function ratedLevel(all: LevelVotes | undefined, organizers: LevelVotes | undefined): number | null {
  return Object.keys(all ?? {}).length >= MIN_RATERS ? averageLevel(all) : averageLevel(organizers);
}

/**
 * One-line summary under "הדירוג שלך" in a synced group's edit sheet. `votes` = everyone's (v18),
 * `level` = the player's level now. The organizer's own vote is the picker itself.
 */
export function votesLine(votes: LevelVotes | undefined, level: number): string {
  const n = Object.keys(votes ?? {}).length;
  if (n >= MIN_RATERS) return `רמה כרגע: ${averageLevel(votes)} (ממוצע של ${n} מדרגים)`;
  const left = MIN_RATERS - n;
  if (n === 0) return `רמה כרגע: ${level}`;
  return `רמה כרגע: ${level} · ${left === 1 ? 'עוד דירוג אחד עד ממוצע' : `עוד ${left} דירוגים עד ממוצע`}`;
}
