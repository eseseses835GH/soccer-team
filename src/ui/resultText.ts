import { matchWinner, type MatchRecord } from '../match/match';
import { bibLook, verb, type TeamLook } from '../state/model';
import type { LiveData } from '../sync/live';

/** What the after-game moment says (v46): who won and by how much, who stays and who comes on. */
export interface ResultText {
  /** The winner, or null for a plain draw. */
  winner: number | null;
  /** "קבוצה 1 ניצחה" / "תיקו". */
  title: string;
  /** Winner's goals first ("2:0"); a draw as it ended. Shown left-to-right. */
  score: string;
  /** "נשארת · נכנסת: קבוצה 3" (empty with only two teams). */
  sub: string;
}

/**
 * `h`: the match that just ended. `inTeam`: who comes on next (null when nobody waits).
 * `look(t)`: the team's name and grammar.
 */
export function resultText(h: Pick<MatchRecord, 'a' | 'b' | 'goalsA' | 'goalsB' | 'out' | 'pens'>, inTeam: number | null, look: (t: number) => TeamLook): ResultText {
  const winner = matchWinner(h);
  const comes = inTeam === null ? '' : `${verb(look(inTeam), 'נכנסים', 'נכנסת')}: ${look(inTeam).the}`;
  if (winner === null) {
    const out = h.out === null || h.out === undefined ? null : look(h.out);
    return {
      winner,
      title: 'תיקו',
      score: `${h.goalsA}:${h.goalsB}`,
      sub: [out ? `${out.the} ${verb(out, 'יוצאים', 'יוצאת')}` : '', comes].filter(Boolean).join(' · '),
    };
  }
  const w = look(winner);
  const [wg, lg] = winner === h.a ? [h.goalsA, h.goalsB] : [h.goalsB, h.goalsA];
  return {
    winner,
    title: `${w.the} ${verb(w, 'ניצחו', 'ניצחה')}${h.pens ? ' בפנדלים' : ''}`,
    score: `${wg}:${lg}`,
    sub: inTeam === null ? '' : `${verb(w, 'נשארים', 'נשארת')} · ${comes}`,
  };
}

/** What a watching phone last saw of the live evening: its teams and how many matches had finished. */
export interface LiveSeen {
  createdAt: number | undefined;
  played: number;
}

export const liveSeen = (d: Pick<LiveData, 'createdAt' | 'match'> | null | undefined): LiveSeen | null => (d ? { createdAt: d.createdAt, played: d.match?.played.length ?? 0 } : null);

/**
 * v46: a phone that watches the evening (a player's, or an organizer's while another phone runs it)
 * shows the result moment too when a match ends there: the same teams, one more finished match.
 * Nothing on the first sight of the evening, after a shuffle (new teams) or when several came at once
 * (the phone was away: old news).
 */
export function liveResult(prev: LiveSeen | null, d: Pick<LiveData, 'createdAt' | 'match' | 'teams'>): { text: ResultText; colors: string[] } | null {
  const m = d.match;
  if (!prev || !m || prev.createdAt !== d.createdAt || m.played.length !== prev.played + 1) return null;
  const h = m.played[m.played.length - 1];
  const look = (t: number) => bibLook(d.teams[t]?.bib, t);
  const inTeam = m.onPitch.find((t) => t !== h.a && t !== h.b) ?? null;
  const text = resultText({ ...h, out: h.out ?? null }, inTeam, look);
  return { text, colors: text.winner === null ? [look(h.a).color, look(h.b).color] : [look(text.winner).color] };
}
