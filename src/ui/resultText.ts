import { matchWinner, type MatchRecord } from '../match/match';
import { verb, type TeamLook } from '../state/model';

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
