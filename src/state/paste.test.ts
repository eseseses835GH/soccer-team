import { describe, expect, it } from 'vitest';
import { isGuest } from './guests';
import { parseRoster } from './io';
import { parsePaste } from './paste';

const names = (t: string, roster: string[] = []) => parsePaste(t, roster).players.map((p) => p.name);

describe('pasting a WhatsApp sign-up list', () => {
  it('the audit case: title line, empty slots and emoji are no players', () => {
    expect(names('רשימה לשישי 20:00 ⚽\n1. אלי\n2. יוסי\n3. דני\n4. מוטי 👍\n5. רון\n6.\n7.\n')).toEqual(['אלי', 'יוסי', 'דני', 'מוטי', 'רון']);
  });

  it('numbering styles: "1.", "1)", "1 -", "1-", "1:", "#1", "1 ", keycaps, bullets', () => {
    const t = '1. אלי\n2) יוסי\n3 - דני\n4-רון\n5: גל\n#6 נועם\n7 עומר\n8️⃣ שחר\n9⃣ תומר\n🔟 ליאור\n11.בן\n• גיל\n- עידו';
    expect(names(t)).toEqual(['אלי', 'יוסי', 'דני', 'רון', 'גל', 'נועם', 'עומר', 'שחר', 'תומר', 'ליאור', 'בן', 'גיל', 'עידו']);
  });

  it('empty slots in every style', () => {
    expect(names('1. אלי\n2.\n3)\n4 -\n5. -\n6. ___\n7. ...\n8.  \n9️⃣\n10. יוסי')).toEqual(['אלי', 'יוסי']);
  });

  it('emoji, ✅, skin tones, flags and *bold* / _italic_ are dropped from names', () => {
    const t = '1. אלי ✅\n2. יוסי ✔️\n3. *דני*\n4. _רון_\n5. 💪🏽 גל\n6. נועם 🇮🇱\n7. עומר⚽️\n8. 👨‍👩‍👦 שחר';
    expect(names(t)).toEqual(['אלי', 'יוסי', 'דני', 'רון', 'גל', 'נועם', 'עומר', 'שחר']);
  });

  it('notes in brackets, after a dash, and phone numbers are dropped', () => {
    const t = '1. אלי (מאחר קצת)\n2. יוסי - אולי\n3. דני [שילם]\n4. רון 050-1234567\n5. בן-חיים';
    expect(names(t)).toEqual(['אלי', 'יוסי', 'דני', 'רון', 'בן-חיים']);
  });

  it('crossed out, ❌ and "לא מגיע" lines are dropped', () => {
    expect(names('1. אלי\n2. ~יוסי~\n3. דני ❌\n4. רון - לא מגיע\n5. גל')).toEqual(['אלי', 'גל']);
  });

  it('"+1" brings a guest: "גיא +1", "(+1)", "+2"', () => {
    const r = parsePaste('1. גיא +1\n2. אלי (+1)\n3. דני +2\n4. רון', []);
    expect(r.players.map((p) => p.name)).toEqual(['גיא', 'האורח של גיא', 'אלי', 'האורח של אלי', 'דני', 'האורח של דני', 'האורח של דני 2', 'רון']);
    expect(r.players.filter(isGuest).map((p) => p.name)).toEqual(['האורח של גיא', 'האורח של אלי', 'האורח של דני', 'האורח של דני 2']);
  });

  it('headers, footers and section lines around the list', () => {
    const t = [
      '⚽⚽ כדורגל שישי ⚽⚽',
      'מגרש: הדר יוסף',
      'שעה 20:00-22:00',
      '21/12',
      'מחיר: 30 ₪ בביט',
      '',
      '1. אלי',
      '2. יוסי',
      '3. דני',
      '',
      'מחליפים:',
      '1. רון',
      '',
      'נא להגיע 10 דקות לפני',
      'https://chat.whatsapp.com/abc',
      'סה"כ 4',
      'תודה רבה',
    ].join('\n');
    expect(names(t)).toEqual(['אלי', 'יוסי', 'דני', 'רון']);
  });

  it('English list with a title, times and English names', () => {
    const t = 'Friday football 8pm 🏟️\nLocation: Sportek\n1. Dan\n2. Sarah Levi\n3) Mike ✅\n4. \n5.\nPlease pay on Bit';
    expect(names(t)).toEqual(['Dan', 'Sarah Levi', 'Mike']);
  });

  it('someone appended himself without a number', () => {
    expect(names('רשימה\n1. אלי\n2. יוסי\nדני')).toEqual(['אלי', 'יוסי', 'דני']);
  });

  it('levels on list lines are kept', () => {
    const r = parsePaste('1. אלי 8\n2. יוסי\n3. דני 6.5', []);
    expect(r.players.map((p) => [p.name, p.attrs.overall])).toEqual([
      ['אלי', 8],
      ['יוסי', 5],
      ['דני', 6.5],
    ]);
    expect(r.leveled.length).toBe(2);
  });

  it('direction marks and a BOM around the lines', () => {
    expect(names('\ufeff\u200fרשימה\n\u200f1. אלי\n\u202b2. יוסי\u202c')).toEqual(['אלי', 'יוסי']);
  });

  it('names already in the roster and repeats are left out (case and spaces ignored)', () => {
    expect(names('1. אלי\n2. Dan\n3. dan\n4. יוסי', ['אלי'])).toEqual(['Dan', 'יוסי']);
  });
});

describe('a one-line list', () => {
  it('"אלי, יוסי, דני" is three names', () => {
    expect(names('אלי, יוסי, דני')).toEqual(['אלי', 'יוסי', 'דני']);
    expect(names('אלי,יוסי,דני כהן;רון')).toEqual(['אלי', 'יוסי', 'דני כהן', 'רון']);
  });

  it('a player with details stays one player', () => {
    const r = parseRoster('אבי, 8, הגנה\nדני הקטן, טוב בשער\nנועם, קוסם');
    expect(r.players.map((p) => p.name)).toEqual(['אבי', 'דני הקטן', 'נועם']);
    expect(r.players[1].canGK).toBe(true);
  });

  it('the CSV template is untouched', () => {
    const r = parseRoster('\ufeffשם,רמה,טוב בשער,עמדות,כרטיסיות\nאבי,8,,קישור,כוכב\nדני,5,כן,הגנה,איטי\n');
    expect(r.players.map((p) => [p.name, p.attrs.overall > 0, p.canGK])).toEqual([
      ['אבי', true, false],
      ['דני', true, true],
    ]);
  });
});

describe('typed rosters (no list)', () => {
  it('one per line, unchanged', () => {
    expect(names('אבי 8 קישור\nדני הקטן, 6, טוב בשער, הגנה\nנועם, 7, התקפה, קוסם, עצלן\nיוסי')).toEqual(['אבי', 'דני הקטן', 'נועם', 'יוסי']);
  });

  it('a title line and a footer are dropped here too', () => {
    expect(names('רשימה לשישי 20:00\nאלי\nיוסי\nדני')).toEqual(['אלי', 'יוסי', 'דני']);
  });

  it('a sentence is no name', () => {
    expect(names('אלי\nיוסי\nמי שלא שילם בבקשה להעביר')).toEqual(['אלי', 'יוסי']);
  });
});

describe('copied WhatsApp messages', () => {
  it('iPhone: the list inside a message wins over the sender', () => {
    const t = '[21/12/2026, 18:02:11] אלי: רשימה לשישי 20:00 ⚽\n1. אלי\n2. יוסי\n3. דני\n4.\n5.';
    expect(names(t)).toEqual(['אלי', 'יוסי', 'דני']);
  });

  it('Android: the list inside a message', () => {
    const t = '21.12.2026, 18:02 - אלי: רשימה לשישי\n1. אלי\n2. יוסי\n3. דני ✅\n4.';
    expect(names(t)).toEqual(['אלי', 'יוסי', 'דני']);
  });

  it('the last posted list wins, then who joined after it', () => {
    const t = [
      '[21/12/2026, 18:02] אלי: רשימה',
      '1. אלי',
      '2.',
      '[21/12/2026, 18:05] יוסי: רשימה',
      '1. אלי',
      '2. יוסי',
      '3.',
      '[21/12/2026, 18:06] דני: אני בא',
      '[21/12/2026, 18:07] רון: 4. רון',
      '[21/12/2026, 18:08] גל: יאללה',
      '[21/12/2026, 18:09] יוסי: לא מגיע בסוף',
    ].join('\n');
    expect(names(t)).toEqual(['אלי', 'דני', 'רון']);
  });

  it('no list: "+1" / "אני בא" / 👍 count the sender, a name counts the name, chatter is nothing', () => {
    const t = [
      '21/12/2026, 18:02 - אלי: מי בא בשישי?',
      '21/12/2026, 18:03 - יוסי: +1',
      '21/12/2026, 18:03 - דני: אני בא',
      '21/12/2026, 18:04 - רון: 👍',
      '21/12/2026, 18:04 - גל: נועם ועומר',
      '21/12/2026, 18:05 - שחר: יאללה',
      '21/12/2026, 18:05 - תומר: לא יכול השבוע',
      '21/12/2026, 18:06 - ~ Ben: in',
    ].join('\n');
    expect(names(t)).toEqual(['יוסי', 'דני', 'רון', 'נועם ועומר', 'Ben']);
  });

  it('nothing like a sign-up: everyone who wrote, as before', () => {
    const t = '[21/12/2026, 18:02] אלי: מה קורה חבר׳ה איך היה אתמול\n[21/12/2026, 18:03] יוסי: היה מעולה האמת';
    expect(names(t)).toEqual(['אלי', 'יוסי']);
  });

  it('a phone-number sender is never a name', () => {
    const t = '[21/12/2026, 18:02] \u202a+972 52-123-4567\u202c: +1\n[21/12/2026, 18:03] דני: +1';
    expect(names(t)).toEqual(['דני']);
  });
});
