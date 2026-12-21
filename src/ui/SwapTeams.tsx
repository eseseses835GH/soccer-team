// Tap a player, then one from another team, to swap them; a sub, then a player, to bring him in.
// The organizer's teams screen and (v39) a player's own teams — before "התחלת משחק" and, when he
// runs the evening, between matches — use this same grid. A player's phone has no levels: its
// score and totals come from the split-teams function (`useServerScore`).
import { useEffect, useState, type ReactNode } from 'react';
import { teamLook, type GameResult, type Player, type Settings } from '../state/model';
import { Avatar } from '../photos/Avatar';
import { splitApi, type EvaluateReply } from '../sync/splitRemote';
import { useSync } from '../sync/SyncProvider';
import { useUi } from './App';
import { CardBadges, ScoreMeter, Sheet } from './components';
import { useGroups, useStore } from '../state/store';
import { loadJSON, saveJSON } from '../state/storage';

export type Sel = { kind: 'team'; i: number } | { kind: 'sub'; id: string } | null;

/** v44: a tiny looping demo under the hint until the first real swap on this phone. */
const SWAP_SEEN_KEY = 'kochot:swap-seen';

function SwapDemo({ a, b }: { a: { name: string; color: string }; b: { name: string; color: string } }) {
  return (
    <div className="swap-demo" aria-hidden="true">
      <span className="sd-chip sd-a" style={{ '--team': a.color } as React.CSSProperties}>
        {a.name}
      </span>
      <span className="sd-swap">⇄</span>
      <span className="sd-chip sd-b" style={{ '--team': b.color } as React.CSSProperties}>
        {b.name}
      </span>
    </div>
  );
}

const ORDINAL = ['ראשונה', 'שנייה', 'שלישית', 'רביעית', 'חמישית', 'שישית'];
/**
 * v44: the line under a waiting team's name, in plain words. One team waiting: "מחכה"; more:
 * their order ("ראשונה בתור"). Teams on the pitch get no line.
 */
export function waitLabel(n: number, waiting: number): string {
  return waiting <= 1 ? 'מחכה' : `${ORDINAL[n] ?? n + 1} בתור`;
}

/** A short team takes the missing ones from the losing team (words only: "+1" flips in RTL). */
const borrowLabel = (n: number) => (n === 1 ? 'מקבלת שחקן מהמפסידה' : `מקבלת ${n} מהמפסידה`);

/** Before the evening: the first two play, the rest wait in order. During it: whoever is in the queue. */
export function placeLabel(t: number, k: number, m?: { onPitch: number[]; queue: number[] } | null): string {
  if (!m) return t < 2 ? '' : waitLabel(t - 2, k - 2);
  const q = m.queue.indexOf(t);
  return m.onPitch.includes(t) || q < 0 ? '' : waitLabel(q, m.queue.length);
}

export function SwapTeams({
  r,
  settings,
  players,
  sel,
  setSel,
  onSwap,
  onSwapSub,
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
  /** The line under a team's name (default: `placeLabel` before the evening). */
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
  const rotate = settings.gkMode === 'rotate';
  const [demo, setDemo] = useState(() => !loadJSON<boolean>(SWAP_SEEN_KEY));
  const swapped = () => {
    if (!demo) return;
    saveJSON(SWAP_SEEN_KEY, true);
    setDemo(false);
  };
  const firstOf = (t: number) => {
    const id = r.playerIds.find((_, i) => r.assignment[i] === t);
    return { name: (id ? nameOf(id) : '').split(' ')[0], color: teamLook(settings, t).color };
  };

  const tapMember = (i: number) => {
    if (sel?.kind === 'sub') {
      const a = nameOf(sel.id);
      onSwapSub(sel.id, i);
      setSel(null);
      swapped();
      return notify(`${a} נכנס במקום ${nameOf(r.playerIds[i])}`);
    }
    if (!sel) return setSel({ kind: 'team', i });
    if (sel.i === i) return setSel(null);
    if (r.assignment[sel.i] === r.assignment[i]) return setSel({ kind: 'team', i });
    onSwap(sel.i, i);
    swapped();
    notify(`${nameOf(r.playerIds[sel.i])} ⇄ ${nameOf(r.playerIds[i])}`);
    setSel(null);
  };
  const tapSub = (id: string) => {
    if (sel?.kind === 'team') {
      const out = nameOf(r.playerIds[sel.i]);
      onSwapSub(id, sel.i);
      setSel(null);
      swapped();
      return notify(`${nameOf(id)} נכנס במקום ${out}`);
    }
    setSel(sel?.kind === 'sub' && sel.id === id ? null : { kind: 'sub', id });
  };

  return (
    <>
      <p className="hint center" aria-live="polite">
        {sel === null
          ? r.subIds.length
            ? 'להחלפה: נוגעים בשחקן ואז במי שמתחלף איתו'
            : 'להחלפה: נוגעים בשחקן ואז בשחקן מקבוצה אחרת'
          : sel.kind === 'team'
            ? `${nameOf(r.playerIds[sel.i])} נבחר · עכשיו שחקן מקבוצה אחרת`
            : `${nameOf(sel.id)} נבחר · במקום מי הוא נכנס?`}
      </p>
      {demo && sel === null && k >= 2 && <SwapDemo a={firstOf(0)} b={firstOf(1)} />}

      <div className="team-grid" key={animKey}>
        {Array.from({ length: k }, (_, t) => {
          const look = teamLook(settings, t);
          // Rotating keepers: a plain list (the order is in "סדר שוערים"). Fixed: the keeper first, with 🧤.
          const order = rotate
            ? r.playerIds.filter((_, i) => r.assignment[i] === t)
            : (r.gkOrder[t]?.length ? r.gkOrder[t] : r.playerIds.filter((_, i) => r.assignment[i] === t)).filter((id) => r.assignment[indexOf.get(id) ?? -1] === t);
          // With a queue, any short team (the one outside, or one that lost a player) borrows from the loser.
          const short = counts[t] < r.teamSize && k > 2;
          const sub = [place ? place(t) : placeLabel(t, k), short ? borrowLabel(r.teamSize - counts[t]) : ''].filter(Boolean).join(' · ');
          return (
            <article key={t} className={`team ${t >= 2 ? 'waiting' : ''}`} style={{ '--team': look.color, '--t': t } as React.CSSProperties} aria-label={look.the}>
              <header>
                <h2>{look.name}</h2>
                {sub && <span className="team-sub">{sub}</span>}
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
          {sel?.kind === 'sub' && benchExtra}
        </div>
      )}
    </>
  );
}

/**
 * v39: the balance score of teams on a player's phone, from split-teams' "evaluate" (it has
 * the levels; this phone never does). Asked 400 ms after the teams stop changing. While a new answer
 * is on its way the last score stays (no jump); offline, an old function or
 * any error → null (nothing shown). Informative only: nothing waits for it.
 */
export function useServerScore(gid: string, r: GameResult | null): number | null {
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
  return got.reply.score;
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
  return (
    <Sheet title="עריכת קבוצות" onClose={onClose}>
      {score !== null && <ScoreMeter score={score} />}
      <SwapTeams
        r={r}
        settings={state.settings}
        players={state.players}
        sel={sel}
        setSel={setSel}
        onSwap={(i, j) => dispatch({ type: 'swap', i, j })}
        onSwapSub={(subId, i) => dispatch({ type: 'swapSub', subId, i })}
        place={(t) => placeLabel(t, r.numTeams, m)}
      />
      <button type="button" className="btn btn-primary btn-block" onClick={onClose}>
        סיום
      </button>
    </Sheet>
  );
}
