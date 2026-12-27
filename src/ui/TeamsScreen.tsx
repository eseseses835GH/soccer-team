import { useEffect, useMemo, useRef, useState } from 'react';
import { ATTR_KEYS, evaluate } from '../engine';
import { ATTR_LABELS } from '../i18n';
import { gkCount, keeperAt, kickOff, shiftOf, startClock } from '../match/match';
import { inProgress } from '../state/leave';
import { GameOnSheet } from './gameOn';
import { playWhistle } from './sounds';
import { teamMembers } from '../state/history';
import { engineOptions, noGKIds, teamLook, withNoGK, type AppState, type GameResult, type Player } from '../state/model';
import { isResultStale, useStore } from '../state/store';
import { buildShareText, copyText, downloadBlob, shareFile, TEAMS_TITLE, type ShareTeam } from '../share';
import { teamsImage, type ImageTeam } from '../shareImage';
import { useUi } from './App';
import { Empty, ScoreMeter, Sheet } from './components';
import { GkOrderButton, GkOrderSheet, useGkOrderSheet } from './GkOrder';
import { Icon } from './icons';
import { LateSheet } from './LateSheet';
import { LeaveSheet } from './LeaveSheet';
import { rerollTeams, splitTeams } from './split';
import { SwapTeams, type Sel } from './SwapTeams';

/** Live evaluation of a result against current ratings and settings. */
export function evaluateResult(state: AppState, r: GameResult, assignment = r.assignment) {
  const byId = new Map(state.players.map((p) => [p.id, p]));
  const players = r.playerIds.map((id) => byId.get(id)).filter((p): p is Player => !!p);
  if (players.length !== r.playerIds.length) return null;
  const counts = new Array<number>(r.numTeams).fill(0);
  assignment.forEach((t) => counts[t]++);
  return {
    players,
    ev: evaluate(players, assignment, r.numTeams, engineOptions(state.settings), state.constraints, [...counts].sort((a, b) => b - a)),
  };
}

/** Names only (fixed keeper first), for the picture and the short text. Rotating keepers: no keeper mark. */
export function shareData(state: AppState, r: GameResult): { teams: (ShareTeam & ImageTeam)[]; subs: string[] } {
  const byId = new Map(state.players.map((p) => [p.id, p]));
  const indexOf = new Map(r.playerIds.map((id, i) => [id, i]));
  const rotate = state.settings.gkMode === 'rotate';
  const name = (id: string) => byId.get(id)?.name ?? '?';
  return {
    teams: Array.from({ length: r.numTeams }, (_, t) => {
      const look = teamLook(state.settings, t);
      const order = rotate
        ? r.playerIds.filter((_, i) => r.assignment[i] === t)
        : (r.gkOrder[t]?.length ? r.gkOrder[t] : r.playerIds.filter((_, i) => r.assignment[i] === t)).filter((id) => r.assignment[indexOf.get(id) ?? -1] === t);
      return {
        name: look.name,
        emoji: look.emoji,
        color: look.color,
        sub: t < 2 ? undefined : r.numTeams === 3 ? 'בחוץ' : `בתור #${t - 1}`,
        names: order.map(name),
        keeper: !rotate && order.length > 0 && !!byId.get(order[0])?.canGK,
      };
    }),
    subs: r.subIds.map(name),
  };
}

const pngOf = (d: ReturnType<typeof shareData>) => teamsImage(d).then((b) => (b ? new File([b], 'kochot.png', { type: 'image/png' }) : null));

export function TeamsScreen() {
  const { state, dispatch } = useStore();
  const { go, notify } = useUi();
  const [sel, setSel] = useState<Sel>(null);
  const [busy, setBusy] = useState(false);
  const [late, setLate] = useState(false);
  const [leaving, setLeaving] = useState(false);
  /** "להוסיף לקבוצה…": the selected sub joins a team on request (nobody goes out). */
  const [adding, setAdding] = useState<string | null>(null);
  /** A re-split while an evening is on ends it (it's saved to the history): ask first, like the main screen. */
  const [confirmResplit, setConfirmResplit] = useState(false);
  /** Re-rolling once matches were played reshuffles who is "קבוצה 1" in tonight's table: ask first. */
  const [confirmReroll, setConfirmReroll] = useState(false);
  /** v46: a game is on (clock ran or a goal): no reshuffle until it is ended. */
  const [gameOn, setGameOn] = useState(false);
  const r = state.result;
  /** "סדר שוערים" (rotating keepers): offered once per split in a note at the top; never opens by itself. */
  const [gkOpen, setGkOpen] = useGkOrderSheet(!!r && state.settings.gkMode === 'rotate', String(r?.createdAt ?? ''));
  const data = useMemo(() => (r ? evaluateResult(state, r) : null), [state, r]);
  const shared = useMemo(() => (r ? shareData(state, r) : null), [state, r]);
  const sharedKey = JSON.stringify(shared);
  // Drawn ahead, so the tap opens the share sheet right away (iOS wants it inside the tap).
  const png = useRef<{ key: string; file: Promise<File | null> } | null>(null);
  useEffect(() => {
    if (!shared) return;
    const t = setTimeout(() => {
      png.current = { key: sharedKey, file: pngOf(shared) };
    }, 300);
    return () => clearTimeout(t);
  }, [sharedKey]);

  if (!r || !data) {
    return (
      <Empty icon="🎽" title="עוד לא חולקו קבוצות">
        <button type="button" className="btn btn-primary" onClick={() => go('home')}>
          למסך הראשי
        </button>
      </Empty>
    );
  }

  const { ev } = data;
  const byId = new Map(state.players.map((p) => [p.id, p]));
  const k = r.numTeams;
  const stale = isResultStale(state);
  const edited = r.assignment.some((t, i) => t !== r.generated[i]);
  const animKey = `${r.createdAt}-${r.shown.length}`;
  const nameOf = (id: string) => byId.get(id)?.name ?? '?';
  const rotate = state.settings.gkMode === 'rotate';
  const noGK = noGKIds(state.players, r);

  const eveningStarted = !!state.match && (state.match.history.length > 0 || state.match.goals.length > 0 || state.match.clock.elapsedMs > 0 || state.match.clock.running);
  const reroll = async () => {
    setConfirmReroll(false);
    setSel(null);
    setBusy(true);
    try {
      if ((await rerollTeams(state, dispatch)) === 'none') notify('אין חלוקה אחרת מאוזנת באותה מידה');
    } finally {
      setBusy(false);
    }
  };

  const resplit = async () => {
    setConfirmResplit(false);
    setBusy(true);
    try {
      if (!(await splitTeams(state, dispatch))) go('home');
      setSel(null);
    } finally {
      setBusy(false);
    }
  };

  const share = async () => {
    const d = shared!;
    if (png.current?.key !== sharedKey) png.current = { key: sharedKey, file: pngOf(d) };
    const file = await png.current.file;
    if (file && (await shareFile(file, TEAMS_TITLE)) === 'shared') return;
    // Desktop / no file sharing: save the picture and copy the short text.
    if (file) downloadBlob('kochot.png', file);
    const copied = await copyText(buildShareText(d));
    notify(file ? (copied ? 'התמונה נשמרה והטקסט הועתק' : 'התמונה נשמרה') : copied ? 'הטקסט הועתק' : 'השיתוף לא זמין כאן');
  };

  /**
   * v46: "יאללה, למשחק" starts the match's clock too (with the kick-off whistle, inside the tap).
   * v46: also when a session is already there but its match never started (the next match after one
   * ended, a session made by a shuffle, a reset clock, taken over from another phone): only a match
   * that is actually on (clock ran or a goal) gets "חזרה למשחק", which just goes back.
   */
  const live = inProgress(state.match);
  const startMatch = () => {
    if (!live) {
      const now = Date.now();
      dispatch({ type: 'setMatch', match: state.match ? startClock(state.match, now) : kickOff(k, now), now });
      playWhistle(state.settings.goalSound, 'start');
    }
    go('match');
  };

  const violations = [
    ...ev.violations.together.map(([a, b]) => `${nameOf(a)} ו${nameOf(b)} אמורים להיות באותה קבוצה`),
    ...ev.violations.apart.map(([a, b]) => `${nameOf(a)} ו${nameOf(b)} אמורים להיות בקבוצות שונות`),
    ...(ev.penalties.goalkeeper > 0 ? ['יש קבוצה בלי שחקן שטוב בשער, למרות שיש מספיק'] : []),
  ];

  return (
    <section className="teams" aria-label="הקבוצות">
      {stale && (
        <div className="notice">
          <span>הנוכחות או גודל הקבוצה השתנו מאז החלוקה.</span>
          <button type="button" className="btn btn-small" disabled={busy} onClick={() => (live ? setGameOn(true) : state.match ? setConfirmResplit(true) : resplit())}>
            חלוקה מחדש
          </button>
        </div>
      )}

      <ScoreMeter score={ev.score} animateKey={animKey} onHelp={() => go('help', 'score')} />

      {violations.length > 0 && (
        <ul className="notice list" role="status">
          {violations.map((v) => (
            <li key={v}>{v}</li>
          ))}
        </ul>
      )}

      <SwapTeams
        r={r}
        settings={state.settings}
        players={state.players}
        sel={sel}
        setSel={setSel}
        onSwap={(i, j) => dispatch({ type: 'swap', i, j })}
        onSwapSub={(subId, i) => dispatch({ type: 'swapSub', subId, i })}
        animKey={animKey}
        afterGrid={rotate && <GkOrderButton onClick={() => setGkOpen(true)} />}
        benchExtra={
          sel?.kind === 'sub' && (
            <p className="bench-hint">
              <button type="button" className="text-btn" onClick={() => setAdding(sel.id)}>
                להוסיף לקבוצה…
              </button>
            </p>
          )
        }
      />

      <div className="dock">
        <button type="button" className="btn btn-hero btn-block" onClick={startMatch}>
          <Icon name="timer" /> {live ? 'חזרה למשחק' : 'יאללה, למשחק'}
        </button>
        <div className="row-2">
          <button type="button" className="btn btn-quiet" onClick={share}>
            <Icon name="share" size={20} /> שיתוף
          </button>
          <button type="button" className="btn btn-quiet" onClick={() => (live ? setGameOn(true) : eveningStarted ? setConfirmReroll(true) : reroll())} disabled={busy}>
            <Icon name="dice" size={20} /> הגרלה מחדש
          </button>
        </div>
        <div className="row-links">
          <button type="button" className="text-btn" onClick={() => setLate(true)}>
            <Icon name="plus" size={18} /> מישהו הגיע?
          </button>
          <button type="button" className="text-btn" onClick={() => setLeaving(true)}>
            <Icon name="leave" size={18} /> מישהו עזב?
          </button>
          {edited && (
            <button type="button" className="text-btn" onClick={() => dispatch({ type: 'resetSwaps' })}>
              <Icon name="undo" size={18} /> ביטול החלפות
            </button>
          )}
        </div>
      </div>

      <details className="fold">
        <summary>פירוט האיזון</summary>
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th scope="col">ממוצע</th>
                {Array.from({ length: k }, (_, t) => (
                  <th scope="col" key={t}>
                    {teamLook(state.settings, t).name}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {ATTR_KEYS.map((a) => (
                <tr key={a}>
                  <th scope="row">{ATTR_LABELS[a]}</th>
                  {ev.teams.map((s, t) => (
                    <td key={t}>{s.size ? (s.totals[a] / s.size).toFixed(1) : '–'}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>

      {adding && r.subIds.includes(adding) && (
        <Sheet title={`להוסיף את ${nameOf(adding)} לקבוצה`} onClose={() => setAdding(null)}>
          <div className="leave-chips center" role="group" aria-label="לאיזו קבוצה">
            {Array.from({ length: k }, (_, t) => {
              const look = teamLook(state.settings, t);
              return (
                <button
                  key={t}
                  type="button"
                  className="member chip late-team"
                  style={{ '--team': look.color } as React.CSSProperties}
                  onClick={() => {
                    dispatch({ type: 'addFromBench', subId: adding, team: t });
                    notify(`${nameOf(adding)} הצטרף ${look.to}`);
                    setAdding(null);
                    setSel(null);
                  }}
                >
                  <span className="dot" aria-hidden="true" /> {look.name}
                </button>
              );
            })}
          </div>
        </Sheet>
      )}
      {gkOpen && rotate && (
        <GkOrderSheet
          teams={Array.from({ length: k }, (_, t) => ({
            look: teamLook(state.settings, t),
            ids: teamMembers(r, t),
            keeper: state.match ? keeperAt(teamMembers(r, t), gkCount(state.match, t, state.settings.gkSwitchGoals), state.settings.gkSwitchGoals, state.settings.gkMode === 'rotate', noGK, shiftOf(state.match, t)).now : null,
          }))}
          name={nameOf}
          photo={(id) => state.players.find((p) => p.id === id)?.photo}
          every={state.settings.gkSwitchGoals}
          noGK={noGK}
          onSwap={(team, a, b) => dispatch({ type: 'swapKeepers', team, a, b })}
          onOut={(id, out) => {
            // Out: this evening only. Back (↩): drops tonight's mark, else the player's own "לא בשער".
            const p = byId.get(id);
            if (out || r.outGK?.includes(id)) dispatch({ type: 'setOutGK', id, out });
            else if (p?.noGK) dispatch({ type: 'updatePlayer', player: withNoGK(p, false) });
          }}
          onClose={() => setGkOpen(false)}
        />
      )}
      {leaving && (
        <LeaveSheet
          onClose={() => {
            setLeaving(false);
            setSel(null);
          }}
        />
      )}
      {gameOn && live && <GameOnSheet onClose={() => setGameOn(false)} />}
      {confirmReroll && (
        <Sheet title="להגריל מחדש?" onClose={() => setConfirmReroll(false)}>
          <p className="hint">הערב כבר התחיל. הגרלה מחדש תערבב את כל הקבוצות, והטבלה תמשיך לפי מספרי הקבוצות.</p>
          <div className="stack">
            <button type="button" className="btn btn-primary btn-block" onClick={reroll}>
              הגרלה מחדש
            </button>
            <button type="button" className="btn btn-quiet btn-block" onClick={() => setConfirmReroll(false)}>
              ביטול
            </button>
          </div>
        </Sheet>
      )}
      {confirmResplit && state.match && (
        <Sheet title="לחלק מחדש?" onClose={() => setConfirmResplit(false)}>
          <p className="hint">
            {state.match.history.length
              ? `הערב הנוכחי (${state.match.history.length === 1 ? 'משחק אחד' : `${state.match.history.length} משחקים`}) יישמר בערבים הקודמים, והמשחקים יתחילו מהתחלה עם קבוצות חדשות.`
              : 'הקבוצות של עכשיו יוחלפו בקבוצות חדשות, והמשחק יתחיל מהתחלה.'}
          </p>
          <div className="stack">
            <button type="button" className="btn btn-primary btn-block" onClick={resplit}>
              חלוקה מחדש
            </button>
            <button type="button" className="btn btn-quiet btn-block" onClick={() => setConfirmResplit(false)}>
              ביטול
            </button>
          </div>
        </Sheet>
      )}
      {late && (
        <LateSheet
          onClose={() => {
            setLate(false);
            setSel(null);
          }}
        />
      )}
    </section>
  );
}
