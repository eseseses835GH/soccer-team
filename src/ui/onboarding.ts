// The guided tour (v39, notes over the real screens) and the "design your card" invite: steps,
// placement, when to show them (pure) and the per-phone flags. DECISIONS → "v39: a tour across the screens".
import { loadJSON, saveJSON } from '../state/storage';

export type TourKind = 'org' | 'player';

/** Per phone: the tour ran (or was skipped) once, separately for organizer and player. */
export const tourKey = (k: TourKind) => `kochot:tour:${k}`;
/** Per phone and group: the card invite was answered ("לעצב" / "אחר כך"). */
export const cardInviteKey = (gid: string) => `kochot:card-invite:${gid}`;

/** A player group joined this recently on this phone counts as new (the player tour). */
export const NEW_GROUP_MS = 3 * 864e5;

export type TourRoute = 'home' | 'teams' | 'match';

export interface TourStep {
  /** The screen it's on. */
  route: TourRoute;
  /** CSS selectors: the first visible match of each, outlined together. None: a note in the middle. */
  sel?: string[];
  text: string;
  /** Before the step shows (the organizer's demo): make the teams, start the match. */
  needs?: 'teams' | 'match';
}

/** Organizer: on a demo group with the sample squad, across home → teams → match → home (v46: 5 steps). */
export const ORG_STEPS: TourStep[] = [
  { route: 'home', sel: ['.size-row', 'ul.attend'], text: 'מסמנים מי הגיע\nוכמה בכל קבוצה' },
  { route: 'home', sel: ['[data-tour="split"]'], text: 'לוחצים ״עושים כוחות״\nומקבלים קבוצות' },
  // The balance meter down to the first player: the swap hint and its little animation sit between them.
  { route: 'teams', sel: ['.teams .score', '.team .member'], text: '100 = כוחות שווים.\nלהחלפה: נוגעים בשניים', needs: 'teams' },
  { route: 'match', sel: ['.match .clock', '.match .pitch'], text: 'שעון ותוצאה.\nהמנצחת נשארת לשחק', needs: 'match' },
  { route: 'home', sel: ['[data-tour="players"]'], text: 'כאן מוסיפים שחקנים\nומדרגים אותם' },
];

/** The place on a player's home where he starts or takes over the evening ("ערב חדש" / "לנהל מהטלפון שלי"). */
const RUN_TEXT = 'גם אתה יכול לנהל ערב.\nהמארגן רואה גם דירוגים';

/** Player: his home only; steps whose element isn't there are left out. */
export const PLAYER_STEPS: TourStep[] = [
  { route: 'home', sel: ['[data-tour="tonight"]'], text: 'כאן רואים את הערב\nואת הקבוצות' },
  // One of these two is there: no evening → "ערב חדש"; an evening on → "לנהל מהטלפון שלי".
  { route: 'home', sel: ['[data-tour="tonight"] .empty .btn-primary'], text: RUN_TEXT },
  { route: 'home', sel: ['[data-tour="tonight"] .run-ctl'], text: RUN_TEXT },
  { route: 'home', sel: ['[data-tour="rate"]'], text: 'מדרגים חברים, בעילום שם.\nככה הכוחות יוצאים שווים' },
  { route: 'home', sel: ['[data-tour="cards"]'], text: 'הקלפים של כולם.\nכאן גם מעצבים את שלך' },
  { route: 'home', sel: ['[data-tour="me"]'], text: 'הדף שלך\nוהיסטוריית המשחקים' },
];

export const stepsFor = (k: TourKind) => (k === 'org' ? ORG_STEPS : PLAYER_STEPS);

/** Only the steps whose elements are on the page (a step with no target always stays). */
export function availableSteps(steps: TourStep[], has: (sel: string) => boolean): TourStep[] {
  return steps.filter((s) => !s.sel || s.sel.every(has));
}

/** The first visible element for each selector (all of them, or null). */
export function findTargets(sel: string[]): HTMLElement[] | null {
  const els: HTMLElement[] = [];
  for (const s of sel) {
    const el = Array.from(document.querySelectorAll<HTMLElement>(s)).find((e) => {
      const r = e.getBoundingClientRect();
      return r.width > 0 && r.height > 0;
    });
    if (!el) return null;
    els.push(el);
  }
  return els;
}

/** A player in a group he just got, first time on this phone, not while a match is on. */
export function shouldRunPlayerTour(c: { seen: boolean; matchOn: boolean; groupAge: number }): boolean {
  return !c.seen && !c.matchOn && c.groupAge >= 0 && c.groupAge < NEW_GROUP_MS;
}

export interface CardInviteContext {
  synced: boolean;
  /** My claimed player in this group (null / undefined: none or unknown). */
  playerId: string | null | undefined;
  hasPhoto: boolean;
  /** "לעצב" / "אחר כך" before, on this phone. */
  answered: boolean;
  /** The tour ran in this session. */
  tourSession: boolean;
  matchOn: boolean;
}

export function shouldInviteCard(c: CardInviteContext): boolean {
  return c.synced && !!c.playerId && !c.hasPhoto && !c.answered && !c.tourSession && !c.matchOn;
}

// --- Placement ---

export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

const PAD = 8;

/** The hole: the targets' boxes together, with air, kept on screen and at most 55% of its height. */
export function holeBox(rects: { left: number; top: number; width: number; height: number }[], vw: number, vh: number): Box | null {
  if (!rects.length) return null;
  const top = Math.max(6, Math.min(...rects.map((r) => r.top)) - PAD);
  const bottom = Math.min(vh - 6, Math.max(...rects.map((r) => r.top + r.height)) + PAD, top + vh * 0.55);
  const left = Math.max(6, Math.min(...rects.map((r) => r.left)) - PAD);
  const right = Math.min(vw - 6, Math.max(...rects.map((r) => r.left + r.width)) + PAD);
  if (bottom <= top || right <= left) return null;
  return { x: left, y: top, w: right - left, h: bottom - top };
}

export interface NotePlace {
  top: number;
  /** The hand-drawn arrow from the note to the hole (none when the note had to sit on it). */
  arrow: string | null;
}

/**
 * The note sits on the roomier side of the hole, kept inside the screen (small phones too); no hole:
 * in the middle. The arrow curves from the note's edge to the hole's edge.
 */
export function placeNote(box: Box | null, vw: number, vh: number, cardH: number): NotePlace {
  const M = 10;
  if (!box) return { top: Math.max(M, (vh - cardH) / 2), arrow: null };
  const gap = Math.min(70, Math.max(28, vh * 0.08));
  const below = vh - (box.y + box.h) > box.y;
  let top = below ? box.y + box.h + gap : box.y - gap - cardH;
  top = Math.max(M, Math.min(top, vh - cardH - M));
  const ax = Math.min(Math.max(box.x + box.w / 2, 40), vw - 40);
  const ay = below ? box.y + box.h + 8 : box.y - 8;
  // Leaves the note a little toward the middle, lands straight up/down onto the hole's edge,
  // so the head always points right at it.
  const sx = Math.min(Math.max(ax + (vw / 2 - ax) * 0.4, 50), vw - 50);
  const sy = below ? top - 8 : top + cardH + 8;
  const room = below ? sy - ay : ay - sy;
  if (!cardH || room <= 18) return { top, arrow: null };
  const r = (n: number) => Math.round(n);
  const my = (sy + ay) / 2;
  return { top, arrow: `M ${r(sx)} ${r(sy)} C ${r(sx)} ${r(my)} ${r(ax)} ${r(my)} ${r(ax)} ${r(ay)}` };
}

// --- Flags (never throw: storage.ts) ---

let tourSession = false;
export const tourThisSession = () => tourSession;

export const tourSeen = (k: TourKind) => loadJSON<boolean>(tourKey(k)) === true;
export function markTourSeen(k: TourKind) {
  tourSession = true;
  saveJSON(tourKey(k), true);
}

export const cardInviteAnswered = (gid: string) => loadJSON<boolean>(cardInviteKey(gid)) === true;
export const answerCardInvite = (gid: string) => saveJSON(cardInviteKey(gid), true);

// --- Starting the tour from anywhere (the welcome, help, a player's first visit) ---

const START = 'kochot:tour-start';
let pending = false;

/** Ask the app to run the tour (the right one for the open group). */
export function startTour() {
  tourSession = true;
  pending = true;
  window.dispatchEvent(new Event(START));
}
export function takePendingTour(): boolean {
  const p = pending;
  pending = false;
  return p;
}
export function onTourStart(f: () => void): () => void {
  window.addEventListener(START, f);
  return () => window.removeEventListener(START, f);
}
