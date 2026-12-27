import { useState } from 'react';
import { Avatar } from '../photos/Avatar';
import { MIN_TEAM_SIZE, planFormat, type FormatPlan } from '../engine';
import { newId, type Player } from '../state/model';
import { checkInList, newGuest, withoutGuests } from '../state/guests';
import { isDemoGroup, presentPlayers, useGroups, useStore } from '../state/store';
import { reducer, teamsPlayed, type Action } from '../state/reducer';
import { CardsButton } from '../card/CardsButton';
import { useUi } from './App';
import { shouldOfferInstall } from '../state/install';
import { CardBadges, Empty, Sheet } from './components';
import { InstallCard, useInstall } from './InstallPrompt';
import { LateSheet } from './LateSheet';
import { GuestSheet } from './GuestSheet';
import { usePlayerGate } from './useGate';
import { hasPendingJoin, useSync, useVoterId } from '../sync/SyncProvider';
import { gateTeams } from '../sync/gate';
import { Welcome, shouldWelcome } from './Welcome';
import { StartSheet } from './StartSheet';
import { splitTeams } from './split';
import { useLiveControl } from '../sync/OrganizerSync';
import { runnerLine } from './LiveControl';
import { BallMark, KickArt } from './art';
import { Nudges, useMyOrgPlayer } from './Nudges';
import { cardInviteAnswered, startTour } from './onboarding';
import { cardScore, withPhotoChange } from '../photos/style';
import { positionOf } from '../card/cardData';
import { effectiveLevel } from '../state/form';
import { ReviewCard } from './ReviewCard';
import { usePlayerVotes } from '../sync/OrganizerSync';
import { fewRatings, fewRatingsAsked, markFewRatingsAsked } from '../state/fewRatings';
import { startRound, type Round } from '../state/quickRate';
import { QuickRate } from './ImportSheet';
import { REVIEW_WINDOW_MS } from '../sync/reviews';
import { inProgress } from '../state/leave';
import { GameOnSheet } from './gameOn';

export const SIZES = Array.from({ length: 7 - MIN_TEAM_SIZE + 1 }, (_, i) => i + MIN_TEAM_SIZE); // 3..7 on the main screen

export function planSentence(n: number, plan: FormatPlan | null, size: number): string {
  if (!plan) return n === 0 ? 'סמנו מי הגיע' : `צריך לפחות 4 שחקנים (יש ${n})`;
  const [a, b, ...rest] = plan.sizes;
  if (plan.reduced) return `אין מספיק ל-${size} בקבוצה, אז ${a} נגד ${b}`;
  let s = `${a} נגד ${b}`;
  if (rest.length === 1) s += rest[0] === size ? ' · עוד קבוצה בחוץ' : ` · ${rest[0]} בחוץ, משלימים ${size - rest[0]} מהמפסידה`;
  if (rest.length > 1) {
    const short = rest.filter((x) => x < size);
    s += ` · ${rest.length} קבוצות בחוץ`;
    if (short.length) s += `, אחת של ${short[0]}`;
  }
  if (plan.subs === 1) s += ' · מחליף אחד';
  if (plan.subs > 1) s += ` · ${plan.subs} מחליפים`;
  return s;
}

export function HomeScreen() {
  const { state, dispatch } = useStore();
  const { go, notify } = useUi();
  const groups = useGroups();
  const { current } = groups;
  const { viewer } = useLiveControl();
  // Who I am in the roster: for the card invite, and for the after-game review (v37) after a recent evening.
  const recent = state.history.some((h) => h.endedAt > Date.now() - REVIEW_WINDOW_MS);
  const myId = useMyOrgPlayer(current.id, current.synced && (!cardInviteAnswered(current.id) || recent));
  const [welcome, setWelcome] = useState(() => shouldWelcome(state.players.length));
  // Paste → rate → ticked (v39). First child of both returns below, so it lives on when the roster fills.
  const [starting, setStarting] = useState(false);
  const start = starting ? <StartSheet onClose={() => setStarting(false)} /> : null;
  const [busy, setBusy] = useState(false);
  const [filter, setFilter] = useState('');
  const [confirmResplit, setConfirmResplit] = useState(false);
  /** v46: a game is on: no re-split until it is ended (GameOnSheet). */
  const [gameOn, setGameOn] = useState(false);
  const [arrived, setArrived] = useState<Player | null>(null);
  const [guest, setGuest] = useState(false);
  // Few of tonight's players rated (v44): asked once per session, then the quick rating for them.
  const [fewAsk, setFewAsk] = useState<string[] | null>(null);
  const [rateRound, setRateRound] = useState<Round | null>(null);
  const playerVotes = usePlayerVotes().rows;
  const gate = usePlayerGate();
  const sync = useSync();
  const voter = useVoterId();
  // Teams are already made: someone ticked now arrived late. Don't reshuffle: the late sheet with him picked.
  const inTeams = new Set(state.result ? [...state.result.playerIds, ...state.result.subIds] : []);
  // A change of attendance / size that drops unplayed teams (v46) says so, with an undo that puts
  // back the teams and what they were made for (an untick by mistake shouldn't cost shared teams).
  const change = (a: Action) => {
    const { result, match, presentIds, teamSize } = state;
    dispatch(a);
    if (result && !reducer(state, a).result)
      notify('החלוקה בוטלה', { action: { label: 'החזרה', run: () => dispatch({ type: 'restoreResult', result, match, presentIds, teamSize }) } });
  };
  const tick = (p: Player, on: boolean) => {
    if (!on && state.result && !inTeams.has(p.id)) return setArrived(p);
    change({ type: 'togglePresent', id: p.id, now: now() });
  };
  const install = useInstall();

  const present = presentPlayers(state);
  const plan = planFormat(present.length, state.teamSize);
  const presentSet = new Set(state.presentIds);
  const now = () => Date.now();
  const sizes = SIZES.includes(state.teamSize) ? SIZES : [...SIZES, state.teamSize].sort((a, b) => a - b);

  // Guests (v23) only while they're here tonight; the rest of them wait under "מזדמנים".
  const listed = checkInList(state.players, state.presentIds);
  const sorted = [...listed]
    .filter((p) => !filter.trim() || p.name.includes(filter.trim()))
    .sort((a, b) => a.name.localeCompare(b.name, 'he'));

  const lastIds = withoutGuests(state.lastPresentIds, state.players);
  const lastAvailable = lastIds.length > 0 && state.presentIds.length === 0;

  const addGuest = (name: string, level: number) => {
    const p = newGuest(newId(), name, level, voter);
    gate([p], () => {
      // Teams already made: he arrived late (in now or wait), like a tick on the list.
      dispatch({ type: 'addPlayer', player: p, present: !state.result });
      if (state.result) setArrived(p);
    });
    return null;
  };

  // An evening is on: the main action is getting back to it, and a new split asks first
  // (it ends the evening; what was played is kept in the history).
  const live = state.match;
  const played = live ? live.history.length : 0;
  // Teams made, nothing played with them (v46): a quiet way to drop them, with an undo.
  const cancellable = !!state.result && !viewer && !teamsPlayed(state);
  const cancelSplit = () => {
    const { result, match } = state;
    if (!result) return;
    dispatch({ type: 'clearResult' });
    notify('החלוקה בוטלה', { action: { label: 'החזרה', run: () => dispatch({ type: 'restoreResult', result, match }) } });
  };
  const cancelBtn = cancellable && (
    <button type="button" className="text-btn" onClick={cancelSplit}>
      ביטול החלוקה
    </button>
  );

  const go2 = () => {
    if (!plan || busy) return;
    setConfirmResplit(false);
    setFewAsk(null);
    if (!live && current.role !== 'player' && !isDemoGroup(current.id) && !fewRatingsAsked()) {
      const ids = fewRatings(present, playerVotes);
      if (ids) {
        markFewRatingsAsked();
        return setFewAsk(ids);
      }
    }
    // A logged-out organizer pasted and rated freely: the login comes here (v40), never mid-evening.
    // Logged in on this page (the email code): the teams are made right away; Google reloads the
    // page, back here with everyone still ticked.
    if (!live && current.role !== 'player' && gateTeams(sync.loggedOut, state.players, isDemoGroup(current.id)) === 'teams')
      return sync.openLogin('teams', () => void split());
    void split();
  };
  const split = async () => {
    setBusy(true);
    try {
      if (await splitTeams(groups.latest().app, dispatch)) go('teams');
    } catch {
      notify('משהו השתבש, נסו שוב');
    } finally {
      setBusy(false);
    }
  };

  // Joining through an invite (its login is open, or the join is on its way): not the organizer's empty home.
  if (state.players.length === 0 && !welcome && !current.synced && (sync.loginReason === 'join' || hasPendingJoin()))
    return <Empty icon={<BallMark size={56} />} title="מצטרפים לקבוצה" />;

  if (state.players.length === 0) {
    return (
      <>
      {start}
      {welcome && (
        <Welcome
          onStart={() => {
            setWelcome(false);
            setStarting(true);
          }}
          onTour={() => {
            setWelcome(false);
            startTour();
          }}
          onClose={() => setWelcome(false)}
        />
      )}
      <Empty icon={<KickArt />} title="בואו נכיר את החבר׳ה">
        <p>מדביקים את השמות, נותנים לכל אחד רמה, ועושים כוחות.</p>
        <div className="stack narrow">
          <button type="button" className="btn btn-primary btn-block btn-invite" onClick={() => setStarting(true)}>
            הוספת שחקנים
          </button>
          <button type="button" className="btn btn-quiet btn-block" onClick={() => dispatch({ type: 'loadSample', now: now() })}>
            לנסות עם סגל לדוגמה
          </button>
        </div>
      </Empty>
      </>
    );
  }

  // Add to home screen (v6): from the second use on, never while a match clock runs.
  const offerInstall = shouldOfferInstall(install.flags, {
    now: Date.now(),
    standalone: install.standalone,
    canOffer: install.canOffer,
    onHome: true,
    clockRunning: !!state.match?.clock.running,
  });

  const mine = myId ? state.players.find((p) => p.id === myId) : undefined;

  return (
    <>
    {start}
    <section className="home" aria-labelledby="home-h">
      {offerInstall ? (
        <InstallCard install={install} />
      ) : (
        <Nudges
          key={current.id}
          groupId={current.id}
          synced={current.synced}
          me={mine ? { player: mine, score: cardScore(effectiveLevel(mine)), position: positionOf(mine) } : null}
          matchOn={!!live || !!viewer}
          notify={notify}
          onPhoto={(pid, change) =>
            groups.setGroupState(current.id, (st) => ({ ...st, players: st.players.map((p) => (p.id === pid ? withPhotoChange(p, change) : p)) }))
          }
        />
      )}
      {current.synced && !live && !viewer && <ReviewCard groupId={current.id} history={state.history} me={myId} roster={state.players} />}
      <div className="hero">
        <h1 id="home-h">מי הגיע היום?</h1>
        {current.synced && <CardsButton notify={notify} icon />}
        <p className="hero-count" aria-live="polite">
          <strong>{present.length}</strong> מתוך {listed.length}
        </p>
      </div>

      <div className="size-row" data-tour="size">
        <span className="label">כמה בקבוצה</span>
        <div className="size-pills" role="radiogroup" aria-label="כמה בקבוצה">
          {sizes.map((s) => (
            <button
              key={s}
              type="button"
              role="radio"
              aria-checked={state.teamSize === s}
              className={state.teamSize === s ? 'on' : ''}
              onClick={() => change({ type: 'setTeamSize', size: s })}
            >
              {s}
            </button>
          ))}
        </div>
      </div>

      <div className="quick-row">
        {lastAvailable && (
          <button type="button" className="text-btn" onClick={() => change({ type: 'setPresent', ids: lastIds, now: now() })}>
            כמו בפעם הקודמת ({lastIds.length})
          </button>
        )}
        <button type="button" className="text-btn" onClick={() => change({ type: 'setPresent', ids: listed.map((p) => p.id), now: now() })}>
          כולם
        </button>
        {state.presentIds.length > 0 && (
          <button type="button" className="text-btn" onClick={() => change({ type: 'setPresent', ids: [], now: now() })}>
            ניקוי
          </button>
        )}
        {state.players.length > 12 && (
          <input className="search" placeholder="חיפוש" aria-label="חיפוש שחקן" value={filter} onChange={(e) => setFilter(e.target.value)} />
        )}
      </div>

      <ul className="attend" data-tour="attend">
        {sorted.map((p) => {
          const on = presentSet.has(p.id);
          return (
            <li key={p.id}>
              <label className={on ? 'on' : ''}>
                <input type="checkbox" checked={on} onChange={() => tick(p, on)} />
                <span className="tick" aria-hidden="true" />
                <Avatar player={p} size={32} />
                <span className="name">{p.name}</span>
                <CardBadges cards={p.cards} />
              </label>
            </li>
          );
        })}
      </ul>
      <p className="list-foot">
        מישהו חסר?{' '}
        <button type="button" className="text-btn inline" onClick={() => go('players')}>
          הוספת שחקן
        </button>
        {' · '}
        <button type="button" className="text-btn inline" onClick={() => setGuest(true)}>
          אורח
        </button>
      </p>

      <div className="cta-dock">
        <p className={`plan ${plan || viewer ? '' : 'warn'}`} aria-live="polite">
          {viewer ? runnerLine(viewer.runnerName) : planSentence(present.length, plan, state.teamSize)}
        </p>
        {viewer ? (
          // Another phone runs tonight: watch it (and take it back) from the match screen.
          <button type="button" className="btn btn-hero btn-block" data-tour="split" onClick={() => go('match')}>
            {viewer.data.match ? `לערב · משחק ${viewer.data.match.n}` : 'לערב'}
          </button>
        ) : live ? (
          <>
            <button type="button" className="btn btn-hero btn-block" data-tour="split" onClick={() => go('match')}>
              חזרה למשחק · משחק {played + 1}
            </button>
            <div className="dock-links dock-secondary">
              <button type="button" className="text-btn" disabled={!plan || busy} onClick={() => (inProgress(state.match) ? setGameOn(true) : setConfirmResplit(true))}>
                {busy ? 'מערבבים…' : 'חלוקה מחדש'}
              </button>
              {cancelBtn}
            </div>
          </>
        ) : (
          <>
            {state.result && (
              <div className="dock-links dock-secondary">
                <button type="button" className="text-btn" onClick={() => go('teams')}>
                  חזרה לקבוצות
                </button>
                {cancelBtn}
              </div>
            )}
            <button type="button" className="btn btn-hero btn-block" data-tour="split" disabled={!plan || busy} onClick={go2}>
              {busy ? 'מערבבים…' : 'עושים כוחות'}
            </button>
          </>
        )}
      </div>

      {fewAsk && (
        <Sheet title="מעט דירוגים" onClose={() => setFewAsk(null)}>
          <p className="lead">המערכת קלטה שיש מעט דירוגים. רוצה לדרג לפני שמחלקים?</p>
          <div className="stack">
            <button
              type="button"
              className="btn btn-primary btn-block"
              onClick={() => {
                setRateRound(startRound(fewAsk));
                setFewAsk(null);
              }}
            >
              לדרג
            </button>
            <button type="button" className="btn btn-quiet btn-block" onClick={go2}>
              לחלק בכל זאת
            </button>
          </div>
        </Sheet>
      )}
      {rateRound && <QuickRate round={rateRound} onRound={setRateRound} onClose={() => setRateRound(null)} />}
      {guest && <GuestSheet players={state.players} withLevel onAdd={addGuest} onClose={() => setGuest(false)} />}
      {arrived && <LateSheet arrived={arrived} onClose={() => setArrived(null)} />}
      {gameOn && inProgress(state.match) && <GameOnSheet onClose={() => setGameOn(false)} />}
      {confirmResplit && (
        <Sheet title="לחלק מחדש?" onClose={() => setConfirmResplit(false)}>
          <p className="hint">
            {played
              ? `הערב הנוכחי (${played === 1 ? 'משחק אחד' : `${played} משחקים`}) יישמר בערבים הקודמים, והמשחקים יתחילו מהתחלה עם קבוצות חדשות.`
              : 'הקבוצות של עכשיו יוחלפו בקבוצות חדשות, והמשחק יתחיל מהתחלה.'}
          </p>
          <div className="stack">
            <button type="button" className="btn btn-primary btn-block" onClick={go2}>
              חלוקה מחדש
            </button>
            <button
              type="button"
              className="btn btn-quiet btn-block"
              onClick={() => {
                setConfirmResplit(false);
                go('match');
              }}
            >
              ביטול, חוזרים למשחק
            </button>
          </div>
        </Sheet>
      )}
    </section>
    </>
  );
}
