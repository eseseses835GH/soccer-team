// What the organizer pastes into "מי משחק אצלכם?" / "ייבוא רשימה" (DECISIONS → "Pasting a WhatsApp list
// (v44)"): a sign-up list, a few copied WhatsApp messages, a participants CSV, or a typed roster. Pure.
import { applyCards } from './cards';
import { isChatter, isSignUpList, parseRoster, parseRosterLines, rosterLines, type ParsedRoster } from './io';
import { newId, type Player } from './model';
import { chatMessages, cleanName, isPhone, isWhatsAppChat, nameKey, parseContactsCsv } from './whatsapp';

/** "I'm in" as a whole message: the sender is coming. */
const IN = /^(?:\+\s?1|אני\s+בא(?:ה)?|בא(?:ה)?|אני\s+מגיע(?:ה)?|מגיע(?:ה)?|גם\s+אני|אני|אני\s+בפנים|בפנים|רשום\s+אותי|תרשום\s+אותי|תרשמו\s+אותי|in|i'?m\s+in|me|me\s+too|count\s+me\s+in|[✅👍💪⚽🙋✋🏻🏼🏽🏾🏿\u200d\ufe0f♂♀\s]+)[!.\s]*$/iu;
/** "I'm out" as a whole message: the sender isn't coming. */
const OUT = /^(?:-\s?1|לא\s+(?:בא|באה|מגיע|מגיעה|יכול|יכולה)|תורידו\s+אותי|מוריד\s+את\s+עצמי|out|i'?m\s+out|can'?t|❌|👎)/iu;
/** A whole message that is a name or a few: letters, spaces, a list mark, commas. */
const NAMEY = /^(?:#?\d{1,2}\s*[.)\-–:]?\s*)?[\p{L}\p{M}'"׳״\-\s,]+$/u;

/** "דני", "11. רון", "נועם, עומר": a message that only names who's coming (two words a name at most, three when numbered). */
const isNameBody = (body: string) =>
  !body.includes('\n') &&
  NAMEY.test(body) &&
  !isChatter(body) &&
  body.split(',').every((n) => n.trim() && n.trim().split(/\s+/).length <= (/^#?\d/.test(body) ? 4 : 2));

/**
 * Lines of players from copied WhatsApp messages. A message with a numbered list wins: the last one
 * posted (lists are re-posted as people add themselves), then whoever wrote "אני בא" / "+1" or a name
 * after it. Without a list: those messages. Nothing like that: everyone who wrote, as a chat export.
 * `out`: senders who wrote "לא מגיע" after the list, dropped from it.
 */
export function chatLines(text: string): { lines: string[]; out: Set<string> } {
  const msgs = chatMessages(text).filter((m) => m.sender !== null) as { sender: string; body: string }[];
  const listAt = msgs.map((m) => isSignUpList(m.body)).lastIndexOf(true);
  const lines: string[] = listAt >= 0 ? rosterLines(msgs[listAt].body) : [];
  const out = new Set<string>();
  for (const m of msgs.slice(listAt + 1)) {
    const body = m.body.trim();
    const who = cleanName(m.sender);
    if (OUT.test(body)) {
      out.add(nameKey(who));
      continue;
    }
    if (IN.test(body)) {
      if (!isPhone(who)) lines.push(who);
      out.delete(nameKey(who));
    } else if (isNameBody(body)) lines.push(body);
  }
  if (!lines.length) for (const m of msgs) if (!isPhone(m.sender)) lines.push(cleanName(m.sender));
  return { lines, out };
}

/** Players from pasted text, in order; names already in the roster are left out. */
export function parsePaste(text: string, roster: string[]): ParsedRoster {
  if (isWhatsAppChat(text)) {
    const { lines, out } = chatLines(text);
    const r = parseRosterLines(lines, roster);
    const gone = new Set(r.players.filter((p) => out.has(nameKey(p.name))).map((p) => p.id));
    return { ...r, players: r.players.filter((p) => !gone.has(p.id)), leveled: r.leveled.filter((id) => !gone.has(id)) };
  }
  const csv = parseContactsCsv(text);
  if (csv) {
    const have = new Set(roster.map(nameKey));
    const players = csv.names.filter((n) => !have.has(nameKey(n.name))).map(({ name }): Player => ({ id: newId(), name, attrs: applyCards(5, []), canGK: false, cards: [] }));
    return { players, skipped: [], leveled: [] };
  }
  return parseRoster(text, roster);
}
