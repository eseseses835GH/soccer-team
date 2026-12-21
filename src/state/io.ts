import { CARDS, applyCards, sanitizeCards, type CardId } from './cards';
import { parsePositionWords } from './positions';
import { isPhone, nameKey } from './whatsapp';
import { newGuest } from './guests';
import { newId, sanitizePlayer, sanitizeSettings, type Player, type Settings } from './model';
import type { Constraints } from '../engine';
import { sanitizeHistory, type EveningRecord } from './history';

// ---------- plain-text / CSV roster ----------

export interface ParsedRoster {
  players: Player[];
  skipped: { line: string; reason: string }[];
  /** Ids of players whose line had a level (the rest are 5 by default). */
  leveled: string[];
}

/** A list's numbering or bullet, as WhatsApp lists have them: "1. ", "2) ", "3 - ", "#4", "5️⃣", "• ", "- ". */
const LIST_MARK = /^(?:#?\d{1,2}(?:\s*[.)\-–:]+\s*|\s+|$)(?=\D|$)|\d\ufe0f?\u20e3\s*|🔟\s*|[-–•*·▪►➖]\s*)/u;
/** A numbered line ("1. אלי", "6." an empty slot, "7️⃣ דני", "4 רון") — what makes a pasted text a sign-up list. */
const NUMBERED = /^(?:#?\d{1,2}\s*[.)\-–:]|\d{1,2}\s+\p{L}|\d\ufe0f?\u20e3|🔟)/u;
const BULLET = /^[-–•*·▪►➖]\s*\p{L}/u;

// "טוב בשער" (the 🧤 chip's label) is read through its second word.
const GK_WORDS = ['שוער', 'בשער', 'gk', 'goalkeeper', 'כן'];
const HEADER_WORDS = ['שם', 'name'];

/** Direction marks WhatsApp and phones wrap text in, and the BOM. */
const MARKS = /[\u200e\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g;
/** Emoji (with their joiners, variation selectors and skin tones) and check marks: never part of a name. */
const EMOJI = /[\p{Extended_Pictographic}\u200d\ufe0f\u20e3\u{1F3FB}-\u{1F3FF}\u{1F1E6}-\u{1F1FF}✓✔☑]/gu;
/** "Not coming": crossed out, ❌, "לא בא". */
const OUT = /[❌✖🚫⛔]|(?:^|\s)(?:לא\s+(?:בא|באה|מגיע|מגיעה|יכול|יכולה)|ביטל|ביטלה|cancel(?:led)?|out)(?:\s|$)/iu;
/** The first word of a title, footer or section line in a sign-up list (never a name). */
const TITLE_WORDS = new Set(
  (
    'רשימה רשימת הרשמה מגרש מגרשים מיקום כתובת שעה שעת תאריך מחיר עלות תשלום ביט פייבוקס בפייבוקס בביט משחק משחקים כדורגל אימון ' +
    'מחליפים ספסל ממתינים המתנה רזרבה רזרבות הערה הערות נא חובה להביא סה"כ סה״כ סהכ סך יום ימי ראשון שלישי רביעי חמישי שישי שבת ' +
    'מוצ"ש מוצ״ש מוצאי הערב מחר היום השבוע ' +
    'list game games match football soccer futsal pitch field location address time date price cost pay total bench subs waiting ' +
    'reserves note notes please sunday monday tuesday wednesday thursday friday saturday tonight tomorrow today'
  ).split(' '),
);
const LETTER = /\p{L}/u;
/** Short messages and footers that are no name ("יאללה", "תודה רבה", "מי בא?"). */
const CHATTER =
  /^(?:יאללה|יאלה|סבבה|אחלה|תודה(?: רבה)?|בהצלחה|מעולה|יופי|אוקי|אוקיי|בסדר|כן|לא|אולי|נו|וואו|חח+|ממש|טוב|נראה|מתי|איפה|מי|מה|למה|כמה|בואו|בוא|יש|אין|ok|okay|yes|no|maybe|thanks|thank you|lol|haha+|nice|cool|great|who|when|where|yalla)(?:\s|$)/i;
export const isChatter = (t: string) => /[?؟]/.test(t) || CHATTER.test(t.replace(EMOJI, '').replace(/[!.,]+/g, ' ').trim().toLowerCase());

/** A title, a footer, a time, a date, a link or a section header — a line of a pasted list that is no player. */
export function isJunkLine(line: string): boolean {
  const l = line.replace(MARKS, '').replace(EMOJI, ' ').replace(/[*_~]/g, '').replace(/\s+/g, ' ').trim();
  if (!l) return true;
  if (/https?:|www\.|\.com\b|\.co\.il\b/i.test(l)) return true;
  if (/\d{1,2}:\d{2}/.test(l) || /\d{1,2}\/\d{1,2}|\d{1,2}\.\d{1,2}\.\d{2,4}/.test(l)) return true;
  if (/:$/.test(l)) return true;
  const body = l.replace(LIST_MARK, '').trim();
  const first = body.split(/[\s:,]/)[0].toLowerCase();
  if (TITLE_WORDS.has(first) || TITLE_WORDS.has(first.replace(/^[בלה]/, ''))) return true;
  // A sentence ("נא להגיע 10 דקות לפני"), not a name: many words and no level or fields.
  if (!/[\d,;\t|]/.test(body) && body.split(' ').length > 4) return true;
  return false;
}

/**
 * The lines of a pasted text that hold players. A sign-up list (two numbered lines or more): what's
 * above its first numbered line is the title and goes; under it, numbered and bulleted lines, and
 * plain lines that look like a name (someone added himself without a number). Anything else: every
 * line. Titles, footers, times, dates, links and section headers ("מחליפים:") never count.
 */
const numberedLines = (lines: string[]) => lines.map((l) => NUMBERED.test(l.replace(/^[*_]+/, '')));
const splitLines = (text: string) => text.replace(MARKS, '').split(/\r?\n/).map((l) => l.trim());

/** Two numbered lines or more: a sign-up list. */
export const isSignUpList = (text: string) => numberedLines(splitLines(text)).filter(Boolean).length >= 2;

export function rosterLines(text: string): string[] {
  const lines = splitLines(text);
  const numbered = numberedLines(lines);
  const first = numbered.indexOf(true);
  const isList = numbered.filter(Boolean).length >= 2;
  return lines.filter((l, i) => {
    if (!l || isJunkLine(l)) return false;
    if (!isList) return true;
    if (i < first) return false;
    return numbered[i] || BULLET.test(l) || (l.split(/\s+/).length <= 3 && !isChatter(l));
  });
}

/** Fields that make a line one player with details ("אבי, 8, הגנה") rather than a list of names. */
const isDetail = (f: string) => {
  const words = f.toLowerCase().split(/\s+/);
  return /\d/.test(f) || GK_WORDS.some((w) => words.includes(w)) || parsePositionWords(words).length > 0 || parseCardNames(f).length > 0;
};

/** "אלי, יוסי, דני" on one line: names, split. "אבי, 8, הגנה" stays one player. */
export function splitNames(line: string): string[] {
  if (/\t/.test(line) || !/[,،;]/.test(line)) return [line];
  const fields = line.split(/[,،;]/).map((f) => f.trim());
  if (fields.some((f) => !f) || fields.some(isDetail) || fields.some((f) => f.split(/\s+/).length > 3)) return [line];
  if (HEADER_WORDS.includes(fields[0].replace(LIST_MARK, '').trim().toLowerCase())) return [line];
  return fields;
}

/**
 * One list line, cleaned: no numbering, emoji, check marks, *bold* / _italic_, notes in brackets, a
 * phone number or "- אולי" after the name. `guests`: "גיא +1" / "(+2)" brings that many friends.
 * Null for a line that's no player: an empty slot ("6."), crossed out (~דני~, ❌, "לא מגיע").
 */
export function cleanLine(raw: string): { line: string; guests: number } | null {
  let l = raw.replace(MARKS, '').trim().replace(/^[*_]+/, '').replace(LIST_MARK, '').trim();
  if (/^~[^~]+~/.test(l.replace(EMOJI, '').trim()) || OUT.test(l)) return null;
  let guests = 0;
  l = l.replace(/\(?\s*\+\s*([1-5])(?!\d)\s*\)?/g, (_, n) => {
    guests += Number(n);
    return ' ';
  });
  l = l
    .replace(/\([^)]*\)|\[[^\]]*\]/g, ' ')
    .replace(EMOJI, ' ')
    .replace(/[*_~]/g, '')
    .replace(/\+?\d[\d\s\-]{7,}\d/g, ' ')
    .replace(/\s+[-–—]\s+/, ', ')
    .replace(/[\s\u00a0]+/g, ' ')
    .replace(/[\s,.\-–:!?]+$/, '')
    .trim();
  return LETTER.test(l) ? { line: l, guests } : null;
}

/** "האורח של גיא" (and "2" on for a second one). */
export const guestName = (host: string, n: number) => `האורח של ${host}${n > 1 ? ` ${n}` : ''}`;

/**
 * Parse a roster typed or pasted by hand, one player per line:
 *   "אבי 8", "אבי, 8.5", "דני הקטן, 6, שוער, גורילה", "נועם 7 הגנה קישור", "יוסי" (level 5).
 * Works with CSV (comma/semicolon/tab) as exported from Excel or Sheets, and with a WhatsApp
 * sign-up list ("רשימה לשישי ⚽ / 1. אלי ✅ / 2. יוסי +1 / 3." — see rosterLines and cleanLine).
 */
export function parseRoster(text: string, existingNames: string[] = []): ParsedRoster {
  return parseRosterLines(rosterLines(text.replace(/^\ufeff/, '')), existingNames);
}

/** parseRoster on lines already picked (a list found in a pasted chat, its senders). */
export function parseRosterLines(lines: string[], existingNames: string[] = []): ParsedRoster {
  const taken = new Set(existingNames.map(nameKey));
  const players: Player[] = [];
  const skipped: ParsedRoster['skipped'] = [];
  const leveled: string[] = [];
  for (const raw of lines.flatMap(splitNames)) {
    // A bare phone number is never a name (and never stored).
    if (isPhone(raw.trim().replace(LIST_MARK, '').split(/[,;\t|]/)[0])) {
      skipped.push({ line: 'מספר טלפון', reason: 'בלי שם' });
      continue;
    }
    const c = cleanLine(raw);
    if (!c) continue;
    const line = c.line;
    let name = '';
    let level = 5;
    let hasLevel = false;
    let rest = '';
    if (/[,;\t|]/.test(line)) {
      const fields = line.split(/[,;\t|]/).map((f) => f.trim());
      name = fields[0];
      const lv = fields.slice(1).find((f) => /^\d{1,2}(?:\.5)?$/.test(f));
      if (lv) level = Number(lv);
      hasLevel = !!lv;
      rest = fields.slice(1).join(' ');
    } else {
      const m = line.match(/^(.*?)\s+(\d{1,2}(?:\.5)?)(?:\s+(.*))?$/);
      if (m) {
        name = m[1];
        level = Number(m[2]);
        hasLevel = true;
        rest = m[3] ?? '';
      } else name = line;
    }
    name = name.replace(/^["'\s]+|["'\s]+$/g, '').slice(0, 24).trim();
    if (!name || !LETTER.test(name) || HEADER_WORDS.includes(name.toLowerCase())) continue;
    if (level < 1 || level > 10) {
      skipped.push({ line, reason: 'רמה חייבת להיות 1–10' });
      continue;
    }
    if (taken.has(nameKey(name))) {
      skipped.push({ line, reason: 'השם כבר קיים' });
      continue;
    }
    const words = rest.toLowerCase().split(/\s+/);
    const canGK = GK_WORDS.some((w) => words.includes(w));
    const positions = parsePositionWords(words);
    const cards = parseCardNames(rest);
    taken.add(nameKey(name));
    const id = newId();
    if (hasLevel) leveled.push(id);
    players.push({ id, name, attrs: applyCards(level, cards), canGK, cards, ...(positions.length ? { positions } : {}) });
    for (let g = 1; g <= c.guests; g++) {
      const gn = guestName(name, g).slice(0, 24);
      if (taken.has(nameKey(gn))) continue;
      taken.add(nameKey(gn));
      players.push(newGuest(newId(), gn));
    }
  }
  return { players, skipped, leveled };
}

export const ROSTER_TEMPLATE =
  '\uFEFFשם,רמה,טוב בשער,עמדות,כרטיסיות\nאבי,8,,קישור,כוכב\nדני,5,כן,הגנה,איטי\nנועם,7,,התקפה,קוסם עצלן\nליאור,6,,הגנה קישור,גורילה\nגיל,3,,,מתחיל\n';

/**
 * Card names (or short aliases) in the order they appear in the text. Longer terms are
 * matched first and blanked out, so a short name inside a longer one can't match twice.
 * Opposites and the card limit apply as if the cards were tapped in that order.
 */
export function parseCardNames(text: string): CardId[] {
  const terms = CARDS.flatMap((c) => [c.name, ...(c.aliases ?? [])].map((term) => ({ id: c.id, term }))).sort((a, b) => b.term.length - a.term.length);
  let rest = text;
  const found: { id: CardId; at: number }[] = [];
  for (const { id, term } of terms) {
    const at = rest.indexOf(term);
    if (at < 0) continue;
    found.push({ id, at });
    rest = rest.slice(0, at) + ' '.repeat(term.length) + rest.slice(at + term.length);
  }
  return sanitizeCards(found.sort((a, b) => a.at - b.at).map((f) => f.id));
}

// ---------- full backup (file / link) ----------

export interface Backup {
  app: 'kochot';
  v: 2;
  exportedAt: number;
  players: Player[];
  constraints: Constraints;
  settings: Settings;
  /** Past evenings. In the backup file only: the link leaves them out to stay short. */
  history?: EveningRecord[];
}

export function makeBackup(players: Player[], constraints: Constraints, settings: Settings, now = Date.now(), history?: EveningRecord[]): Backup {
  return { app: 'kochot', v: 2, exportedAt: now, players, constraints, settings, ...(history?.length ? { history } : {}) };
}

export function parseBackup(raw: unknown): Backup | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Partial<Backup>;
  if (r.app !== 'kochot' || !Array.isArray(r.players)) return null;
  const players = r.players.map(sanitizePlayer).filter((p): p is Player => !!p);
  const ids = new Set(players.map((p) => p.id));
  const ok = (pr: unknown): pr is [string, string] => Array.isArray(pr) && pr.length === 2 && ids.has(pr[0]) && ids.has(pr[1]);
  return {
    app: 'kochot',
    v: 2,
    exportedAt: Number(r.exportedAt) || 0,
    players,
    constraints: {
      together: Array.isArray(r.constraints?.together) ? r.constraints.together.filter(ok) : [],
      apart: Array.isArray(r.constraints?.apart) ? r.constraints.apart.filter(ok) : [],
    },
    settings: sanitizeSettings(r.settings),
    ...(r.history ? { history: sanitizeHistory(r.history) } : {}),
  };
}

/**
 * Merge imported players into the roster: same id or same name updates the
 * existing player (ratings travel with the backup), anything else is added.
 */
export function mergePlayers(current: Player[], incoming: Player[]): { players: Player[]; added: number; updated: number; idMap: Map<string, string> } {
  const out = [...current];
  const idMap = new Map<string, string>();
  let added = 0;
  let updated = 0;
  for (const p of incoming) {
    const idx = out.findIndex((c) => c.id === p.id || c.name.trim() === p.name.trim());
    if (idx >= 0) {
      idMap.set(p.id, out[idx].id);
      out[idx] = { ...p, id: out[idx].id };
      updated++;
    } else {
      idMap.set(p.id, p.id);
      out.push(p);
      added++;
    }
  }
  return { players: out, added, updated, idMap };
}

/**
 * Restore a backup file into the roster: players whose name is new are added (with fresh ids), names
 * already here are kept as they are, and the backup's pair rules come along, pointed at the right
 * players. A rule that contradicts one already here (together vs apart) is skipped.
 */
export function restoreBackup(current: Player[], constraints: Constraints, b: Backup): { players: Player[]; constraints: Constraints; added: number } {
  const byName = new Map(current.map((p) => [p.name.trim(), p.id]));
  const idMap = new Map<string, string>();
  const added: Player[] = [];
  for (const p of b.players) {
    const have = byName.get(p.name.trim());
    if (have) idMap.set(p.id, have);
    else {
      const np = { ...p, id: newId() };
      byName.set(p.name.trim(), np.id);
      idMap.set(p.id, np.id);
      added.push(np);
    }
  }
  const same = (x: [string, string], y: [string, string]) => (x[0] === y[0] && x[1] === y[1]) || (x[0] === y[1] && x[1] === y[0]);
  const out: Constraints = { together: [...constraints.together], apart: [...constraints.apart] };
  for (const kind of ['together', 'apart'] as const) {
    const other = kind === 'together' ? 'apart' : 'together';
    for (const [a, c] of b.constraints[kind]) {
      const pr: [string, string] = [idMap.get(a) ?? '', idMap.get(c) ?? ''];
      if (!pr[0] || !pr[1] || pr[0] === pr[1]) continue;
      if (out[kind].some((x) => same(x, pr)) || out[other].some((x) => same(x, pr))) continue;
      out[kind].push(pr);
    }
  }
  return { players: [...current, ...added], constraints: out, added: added.length };
}

// ---------- link encoding (#import=...) ----------

function toBase64Url(bytes: Uint8Array): string {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromBase64Url(s: string): Uint8Array {
  const bin = atob(s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4));
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}

async function pipe(bytes: Uint8Array, stream: CompressionStream | DecompressionStream): Promise<Uint8Array> {
  const out = new Response(new Blob([bytes as BlobPart]).stream().pipeThrough(stream));
  return new Uint8Array(await out.arrayBuffer());
}

/** Compact, URL-safe encoding of a backup: "z." + deflate when supported, "j." + plain otherwise. */
export async function encodeBackup(b: Backup): Promise<string> {
  const bytes = new TextEncoder().encode(JSON.stringify(b));
  try {
    if (typeof CompressionStream !== 'undefined') return 'z.' + toBase64Url(await pipe(bytes, new CompressionStream('deflate-raw')));
  } catch {
    /* fall back */
  }
  return 'j.' + toBase64Url(bytes);
}

export async function decodeBackup(s: string): Promise<Backup | null> {
  try {
    const [kind, data] = [s.slice(0, 2), s.slice(2)];
    let bytes = fromBase64Url(data);
    if (kind === 'z.') bytes = await pipe(bytes, new DecompressionStream('deflate-raw'));
    else if (kind !== 'j.') return null;
    return parseBackup(JSON.parse(new TextDecoder().decode(bytes)));
  } catch {
    return null;
  }
}

export const IMPORT_HASH = '#import=';
