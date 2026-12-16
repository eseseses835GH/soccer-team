// Tap a player, then one from another team, to swap them; a sub, then a player, to bring him in.
// The organizer's teams screen and (v39) a player's own teams — before "התחלת משחק" and, when he
// runs the evening, between matches — use this same grid. A player's phone has no levels: its
// score and totals come from the split-teams function (`useServerScore`).
import { useEffect, useState, type ReactNode } from 'react';
import { teamLook, type GameResult, type Player, type Settings } from '../state/model';
import { FIELD_POSITIONS } from '../state/positions';
import { Avatar } from '../photos/Avatar';
import { splitApi, type EvaluateReply } from '../sync/splitRemote';
import { useSync } from '../sync/SyncProvider';
import { useUi } from './App';
import { CardBadges, ScoreMeter, Sheet } from './components';
import { useGroups, useStore } from '../state/store';

export type Sel = { kind: 'team'; i: number } | { kind: 'sub'; id: string } | null;

/** "🛡️2 🔄1 ⚡2": how many of a team's players are strong in each field position (a player can count twice). */
function PositionLine({ members }: { members: Player[] }) {
  const counts = FIELD_POSITIONS.map((x) => ({ ...x, n: members.filter((p) => p.positions?.includes(x.id)).length }));
  return (
    <span className="team-pos" aria-label={counts.map((c) => `${c.name} ${c.n}`).join(', ')}>
      {counts.map((c) => (
        <span key={c.id} aria-hidden="true" className={c.n ? '' : 'none'}>
          {c.emoji}
          {c.n}
        </span>
      ))}
    </span>
  );
}

export function SwapTeams({
  r,
  settings,
  players,
  sel,
  setSel,
  onSwap,
  onSwapSub,
  totals,
  place,
  afterGrid,
  benchExtra,
  animKey,
}: {
  r: GameResult;
  settings: Settings;
  players: Player[];
  sel: Sel;
  setSel(s: Sel): void;
  onSwap(i: number, j: number): void;
  onSwapSub(subId: string, i: number): void;
  /** One strength per team ("· כוח 31"); null = not known (a player's phone offline / waiting). */
  totals?: number[] | null;
  /** The line under a team's name (default: "פותחים" / "בתור #n"). */
  place?(t: number): string;
  afterGrid?: ReactNode;
  benchExtra?: ReactNode;
  animKey?: string;
}) {
  const { notify } = useUi();
  const byId = new Map(players.map((p) => [p.id, p]));
  const k = r.numTeams;
  const counts = new Array<number>(k).fill(0);
  r.assignment.forEach((t) => counts[t]++);
  const indexOf = new Map(r.playerIds.map((id, i) => [id, i]));
  const nameOf = (id: string) => byId.get(id)?.name ?? '?';
  const onTeams = r.playerIds.map((id) => byId.get(id));
  // Only when someone in the split has a field position; otherwise the line would be all zeros.
  const showPositions = onTeams.some((p) => p?.positions?.length);
  const rotate = settings.gkMode === 'rotate';

  const tapMember = (i: number) => {
    if (sel?.kind === 'sub') {
      const a = nameOf(sel.id);
      onSwapSub(sel.id, i);
      setSel(null);
      return notify(`${a} נכנס במקום ${nameOf(r.playerIds[i])}`);
    }
    if (!sel) return setSel({ kind: 'team', i });
    if (sel.i === i) return setSel(null);
    if (r.assignment[sel.i] === r.assignment[i]) return setSel({ kind: 'team', i });
    onSwap(sel.i, i);
    notify(`${nameOf(r.playerIds[sel.i])} ⇄ ${nameOf(r.playerIds[i])}`);
    setSel(null);
  };
  const tapSub = (id: string) => {
    if (sel?.kind === 'team') {
      const out = nameOf(r.playerIds[sel.i]);
      onSwapSub(id, sel.i);
      setSel(null);
      return notify(`${nameOf(id)} נכנס במקום ${out}`);
    }
    setSel(sel?.kind === 'sub' && sel.id === id ? null : { kind: 'sub', id });
  };

  return (
    <>
      <p className="hint center" aria-live="polite">
        {sel === null
          ? 'רוצים לשנות? נוגעים בשחקן ואז בשחקן מקבוצה אחרת'
          : sel.kind === 'team'
            ? `${nameOf(r.playerIds[sel.i])} נבחר · עכשיו שחקן מקבוצה אחרת`
            : `${nameOf(sel.id)} נבחר · במקום מי הוא נכנס?`}
      </p>

      <div className="team-grid" key={animKey}>
        {Array.from({ length: k }, (_, t) => {
          const look = teamLook(settings, t);
          // Rotating keepers: a plain list (the order is in "סדר שוערים"). Fixed: the keeper first, with 🧤.
          const order = rotate
            ? r.playerIds.filter((_, i) => r.assignment[i] === t)
            : (r.gkOrder[t]?.length ? r.gkOrder[t] : r.playerIds.filter((_, i) => r.assignment[i] === t)).filter((id) => r.assignment[indexOf.get(id) ?? -1] === t);
          // With a queue, any short team (the one outside, or one that lost a player) borrows from the loser.
          const short = counts[t] < r.teamSize && k > 2;
          const where = place ? place(t) : t < 2 ? 'פותחים' : `בתור #${t - 1}`;
          return (
            <article key={t} className={`team ${t >= 2 ? 'waiting' : ''}`} style={{ '--team': look.color, '--t': t } as React.CSSProperties} aria-label={look.the}>
              <header>
                <h2>{look.name}</h2>
                <span className="team-sub">
                  {where}
                  {short && ` · משלימים ${r.teamSize - counts[t]}`}
                  {totals && totals[t] !== undefined && ` · כוח ${totals[t]}`}
                </span>
                {showPositions && <PositionLine members={order.map((id) => byId.get(id)!).filter(Boolean)} />}
              </header>
              <ol>
                {order.map((id, slot) => {
                  const i = indexOf.get(id)!;
                  const p = byId.get(id) ?? { id, name: '?' };
                  const isSel = sel?.kind === 'team' && sel.i === i;
                  const isTarget = sel !== null && !(sel.kind === 'team' && r.assignment[sel.i] === t);
                  const gk = 'canGK' in p && p.canGK;
                  return (
                    <li key={id} style={{ '--i': slot + t * 2 } as React.CSSProperties}>
                      <button type="button" className={`member ${isSel ? 'sel' : ''} ${isTarget ? 'target' : ''}`} aria-pressed={isSel} onClick={() => tapMember(i)}>
                        {!rotate && (
                          <span className="slot" aria-label={slot === 0 && gk ? 'שוער' : undefined}>
                            {slot === 0 && gk ? '🧤' : ''}
                          </span>
                        )}
                        <Avatar player={p} size={24} />
                        <span className="name">{p.name}</span>
                        {'cards' in p && <CardBadges cards={p.cards} />}
                      </button>
                    </li>
                  );
                })}
              </ol>
            </article>
          );
        })}
      </div>
      {afterGrid}

      {r.subIds.length > 0 && (
        <div className="bench">
          <span className="label">מחליפים</span>
          {r.subIds.map((id) => (
            <button key={id} type="button" className={`member chip ${sel?.kind === 'sub' && sel.id === id ? 'sel' : ''}`} onClick={() => tapSub(id)}>
              {byId.get(id) && <Avatar player={byId.get(id)!} size={28} />}
              {nameOf(id)}
            </button>
          ))}
          {sel === null && <p className="hint small bench-hint">להכנסה: נוגעים במחליף ואז בשחקן שיוצא</p>}
          {sel?.kind === 'sub' && benchExtra}
        </div>
      )}
    </>
  );
}

/**
 * v39: the balance score + totals of teams on a player's phone, from split-teams' "evaluate" (it has
 * the levels; this phone never does). Asked 400 ms after the teams stop changing. While a new answer
 * is on its way the last score stays (no jump) and the totals are hidden; offline, an old function or
 * any error → null (nothing shown). Informative only: nothing waits for it.
 */
export function useServerScore(gid: string, r: GameResult | null): { score: number; totals: number[] | null } | null {
  const sync = useSync();
  const [got, setGot] = useState<{ key: string; reply: EvaluateReply } | null>(null);
  const key = r ? JSON.stringify([gid, r.playerIds, r.assignment, r.teamSize]) : '';
  useEffect(() => {
    if (!key || !r) return;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return setGot(null);
    let gone = false;
    const t = setTimeout(async () => {
      try {
        const reply = await splitApi(await sync.client()).evaluate({ groupId: gid, playerIds: r.playerIds, assignment: r.assignment, teamSize: r.teamSize });
        if (!gone) setGot({ key, reply });
      } catch {
        if (!gone) setGot(null);
      }
    }, 400);
    return () => {
      gone = true;
      clearTimeout(t);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  if (!got || !key) return null;
  return { score: got.reply.score, totals: got.key === key ? got.reply.totals : null };
}

/**
 * v39: a player who runs the evening, between matches (nothing started): the same swaps as the
 * organizer's teams screen, on the runner's evening (its dispatch publishes them like any change).
 */
export function RunnerTeamsSheet({ onClose }: { onClose(): void }) {
  const { state, dispatch } = useStore();
  const gid = useGroups().current.id;
  const [sel, setSel] = useState<Sel>(null);
  const r = state.result;
  const score = useServerScore(gid, r);
  const m = state.match;
  if (!r) return null;
  const place = (t: number) => (!m ? (t < 2 ? 'פותחים' : `בתור #${t - 1}`) : m.onPitch.includes(t) ? 'על המגרש' : m.queue.indexOf(t) >= 0 ? `בתור #${m.queue.indexOf(t) + 1}` : '');
  return (
    <Sheet title="עריכת קבוצות" onClose={onClose}>
      {score && <ScoreMeter score={score.score} />}
      <SwapTeams
        r={r}
        settings={state.settings}
        players={state.players}
        sel={sel}
        setSel={setSel}
        onSwap={(i, j) => dispatch({ type: 'swap', i, j })}
        onSwapSub={(subId, i) => dispatch({ type: 'swapSub', subId, i })}
        totals={score?.totals ?? null}
        place={place}
      />
      <button type="button" className="btn btn-primary btn-block" onClick={onClose}>
        סיום
      </button>
    </Sheet>
  );
}
