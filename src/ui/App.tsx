import { Suspense, createContext, lazy, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { startSession } from '../match/match';
import type { AppState } from '../state/model';
import { newGroupState } from '../state/groups';
import { reducer } from '../state/reducer';
import { playersCount } from '../i18n';
import { IMPORT_HASH, decodeBackup, mergePlayers, type Backup } from '../state/io';
import { DemoStore, isDemoGroup, useGroups, useStore } from '../state/store';
import { SHARED_HASH, dropShared } from '../state/whatsapp';
import { useRunner } from '../sync/RunnerProvider';
import { LIMIT_TEXT, gatePlayers } from '../sync/gate';
import { JOIN_HASH, STATUS_TEXT, useSync, type SyncStatus } from '../sync/SyncProvider';
import { AccountSheet } from './AccountSheet';
import { Sheet, Toast, type NotifyOpts, type ToastMsg } from './components';
import { EveningScreen, HistoryScreen } from './HistoryScreen';
import { GroupsSheet } from './GroupsSheet';
import { HelpScreen } from './HelpScreen';
import { HomeScreen } from './HomeScreen';
import { useRecordUse } from './InstallPrompt';
import { Icon } from './icons';
import { BallMark } from './art';
import { MatchScreen } from './MatchScreen';
import { ResultMomentHost } from './ResultMoment';
import { MeButtonAvatar, MeScreen } from './MeScreen';
import { PlayersScreen } from './PlayersScreen';
import { ClaimView, PlayerHome } from './PlayerHome';
import { PlayerSettings } from './PlayerSettings';
import { RateScreen } from './RateScreen';
import { isPlayerGroup } from '../sync/playerGroup';
import { pendingRegulars } from '../state/guests';
import { QuietSync, useLiveControl } from '../sync/OrganizerSync';
import { ViewerScreen } from './LiveControl';
import { SettingsScreen } from './SettingsScreen';
import { TeamsScreen } from './TeamsScreen';
import { CardViewer } from '../card/CardViewer';
import { SnapUpload } from '../photos/SnapUpload';
import { CardsButton } from '../card/CardsButton';
import { findTargets, markTourSeen, onTourStart, ORG_STEPS, PLAYER_STEPS, takePendingTour, type TourKind, type TourStep } from './onboarding';
import type { TourEnd } from './Tour';
import { StartSheet } from './StartSheet';
import { splitTeams } from './split';
import { UpdateGate } from './UpdateGate';

export type Route = 'home' | 'teams' | 'match' | 'players' | 'settings' | 'history' | 'evening' | 'help' | 'rate' | 'claim' | 'me';
const ROUTES: Route[] = ['home', 'teams', 'match', 'players', 'settings', 'history', 'evening', 'help', 'rate', 'claim', 'me'];
/** Organizer-only screens (a player group never shows them), and player-only ones. */
const ORGANIZER_ONLY: Route[] = ['teams', 'match', 'players'];
const PLAYER_ONLY: Route[] = ['rate', 'claim'];
const TITLES: Record<Route, string> = {
  home: '',
  teams: 'הקבוצות',
  match: 'משחק',
  players: 'השחקנים',
  settings: 'הגדרות',
  history: 'היסטוריית משחקים',
  evening: 'סיכום הערב',
  help: 'שאלות ותשובות',
  rate: 'דירוג',
  claim: 'מי אתה?',
  me: 'הדף שלי',
};
/** Where "back" goes from each screen. */
const PARENT: Record<Route, Route> = {
  home: 'home',
  teams: 'home',
  match: 'teams',
  players: 'home',
  settings: 'home',
  history: 'home',
  evening: 'history',
  help: 'home',
  rate: 'home',
  claim: 'home',
  me: 'home',
};
/** Help can be opened from several screens; "back" returns to the one it came from. */
const HELP_FROM: Route[] = ['home', 'teams', 'match', 'players', 'settings', 'me'];

/** Dev page for the player card (not linked from the app; its code loads only here). */
const CARD_LAB = '#card-lab';
const CardLab = lazy(() => import('../card/CardLab'));

const isRoute = (s: string): s is Route => (ROUTES as string[]).includes(s);

/** `#evening/<id>`: a route plus an optional parameter. */
function parseHash(): { route: Route | null; param: string } {
  // "#players?import=shared" (the Android share target, see public/sw.js) is the players screen.
  const [name, ...rest] = location.hash.slice(1).split('?')[0].split('/');
  return { route: isRoute(name) ? name : null, param: decodeURIComponent(rest.join('/')) };
}

interface Ui {
  go: (r: Route, param?: string) => void;
  notify: (msg: string, opts?: NotifyOpts) => void;
}
const UiCtx = createContext<Ui>({ go: () => {}, notify: () => {} });
export const useUi = () => useContext(UiCtx);

function initialRoute(hasResult: boolean, hasMatch: boolean): Route {
  const { route } = parseHash();
  if (route) return route;
  if (hasMatch) return 'match';
  return hasResult ? 'teams' : 'home';
}

/** The tour and its font load only when a tour starts. */
const Tour = lazy(() => import('./Tour'));

/**
 * The organizer tour's demo group: the sample squad, all 14 here tonight, 7 a side (a 93 on the balance
 * meter), fixed keepers (no keeper-order sheet of its own), this phone's look.
 */
function demoGroup(look: AppState['settings']): AppState {
  const app = newGroupState({ theme: look.theme, accent: look.accent });
  return reducer({ ...app, teamSize: 7, settings: { ...app.settings, gkMode: 'fixed' } }, { type: 'loadSample', now: Date.now() });
}

export function App() {
  const real = useStore().state;
  const [demo, setDemo] = useState<AppState | null>(null);
  const look = useRef(real.settings);
  look.current = real.settings;
  const startDemo = useCallback(() => setDemo(demoGroup(look.current)), []);
  const endDemo = useCallback(() => setDemo(null), []);
  return (
    <DemoStore demo={demo}>
      <QuietSync on={!!demo}>
        <Shell realPlayers={real.players.length} startDemo={startDemo} endDemo={endDemo} />
      </QuietSync>
    </DemoStore>
  );
}

interface TourRun {
  kind: TourKind;
  steps: TourStep[];
  /** Where he was: back there at the end. */
  from: { route: Route; param: string; y: number };
}

function Shell({ realPlayers, startDemo, endDemo }: { realPlayers: number; startDemo: () => void; endDemo: () => void }) {
  const { state, dispatch } = useStore();
  const groups = useGroups();
  const sync = useSync();
  const [groupsOpen, setGroupsOpen] = useState(false);
  // The open cloud group is gone from the server: ask once per group what to do with the copy here.
  const [goneSeen, setGoneSeen] = useState<string | null>(null);
  const [route, setRoute] = useState<Route>(() => initialRoute(!!state.result, !!state.match));
  const [param, setParam] = useState(() => parseHash().param);
  const [lab, setLab] = useState(() => location.hash === CARD_LAB);
  const [toast, setToast] = useState<ToastMsg | null>(null);
  const [incoming, setIncoming] = useState<Backup | null>(null);
  const timer = useRef<number>(undefined);
  useRecordUse(realPlayers > 0);

  const routeNow = useRef(route);
  routeNow.current = route;
  const helpFrom = useRef<Route>('home');
  /** Game history opens from "הדף שלי" (or, logged out, from home); "back" returns there. */
  const historyFrom = useRef<Route>('home');
  /** An evening opened right after ending it (not from the list): "back" goes home. */
  const eveningFrom = useRef<Route>('history');
  const go = useCallback((r: Route, p = '') => {
    if (r === 'help' && HELP_FROM.includes(routeNow.current)) helpFrom.current = routeNow.current;
    if (r === 'history' && (routeNow.current === 'me' || routeNow.current === 'home')) historyFrom.current = routeNow.current;
    if (r === 'evening') eveningFrom.current = routeNow.current === 'history' ? 'history' : 'home';
    setRoute(r);
    setParam(p);
    const hash = p ? `${r}/${encodeURIComponent(p)}` : r;
    if (location.hash.slice(1) !== hash) history.pushState(null, '', `#${hash}`);
    window.scrollTo({ top: 0 });
  }, []);

  const startJoin = useRef(sync.startJoin);
  startJoin.current = sync.startJoin;
  const notify = useCallback((msg: string, opts: NotifyOpts = {}) => {
    setToast((t) => ({ text: msg, action: opts.action, n: (t?.n ?? 0) + 1, at: Date.now() }));
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setToast(null), opts.ms ?? (opts.action ? 6000 : 2400));
  }, []);

  const { theme, accent } = state.settings;
  useLayoutEffect(() => {
    const root = document.documentElement;
    if (theme === 'auto') delete root.dataset.theme;
    else root.dataset.theme = theme;
    if (accent === 'green') delete root.dataset.accent;
    else root.dataset.accent = accent;
    // The phone's status bar colour follows the chosen theme too.
    document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]').forEach((m) => {
      const dark = theme === 'auto' ? m.media.includes('dark') : theme === 'dark';
      m.content = dark ? '#0f100e' : '#f5f4ef';
    });
  }, [theme, accent]);

  useEffect(() => {
    const onPop = () => {
      setLab(location.hash === CARD_LAB);
      const h = parseHash();
      setRoute(h.route ?? 'home');
      setParam(h.param);
    };
    window.addEventListener('popstate', onPop);
    // The address may have changed between the first render and now.
    if (parseHash().route) onPop();
    if (!location.hash.includes(SHARED_HASH)) dropShared();
    // An organizer invite was opened: join (after logging in if needed).
    if (location.hash.startsWith(JOIN_HASH)) {
      const token = decodeURIComponent(location.hash.slice(JOIN_HASH.length));
      history.replaceState(null, '', `${location.pathname}#home`);
      setRoute('home');
      if (token) startJoin.current(token);
    }
    // A backup link was opened: offer to import it.
    if (location.hash.startsWith(IMPORT_HASH)) {
      decodeBackup(location.hash.slice(IMPORT_HASH.length)).then((b) => {
        history.replaceState(null, '', '#home');
        setRoute('home');
        if (b) setIncoming(b);
        else notify('הקישור לא תקין');
      });
    }
    return () => window.removeEventListener('popstate', onPop);
  }, [notify]);

  // Messages from sync (joined a group, logged out, errors…).
  useEffect(() => {
    if (sync.message) notify(sync.message.text);
  }, [sync.message, notify]);

  // A player was running the match and someone else took it.
  const { lost } = useRunner();
  useEffect(() => {
    if (lost) notify(lost.name ? `הניהול עבר ל${lost.name}` : 'הניהול עבר לטלפון אחר');
  }, [lost, notify]);

  // Screens that need data fall back home. A player group is read-only: no organizer screens.
  const isPlayer = isPlayerGroup(groups.current);
  // Players added as "קבוע בקבוצה" by a player: a dot on the players button until an organizer decides.
  const waiting = pendingRegulars(state.players).length > 0;
  // Another phone runs tonight: the teams and match screens show it read-only (LiveControl.tsx).
  const control = useLiveControl();
  const viewing = !isPlayer && !!control.viewer;
  const evening = route === 'evening' ? state.history.find((e) => e.id === param) : undefined;
  const safeRoute: Route = (isPlayer ? ORGANIZER_ONLY : PLAYER_ONLY).includes(route)
    ? 'home'
    : !viewing && ((route === 'teams' && !state.result) || (route === 'match' && !state.match))
      ? state.result
        ? 'teams'
        : 'home'
      : route === 'evening' && !evening
        ? 'history'
        : route === 'me' && (sync.email === false || !sync.configured)
          ? 'home'
          : route;

  // A toast belongs to the screen it was said on: moving on clears it (one said just before the move stays).
  useEffect(() => {
    setToast((t) => (t && Date.now() - t.at > 600 ? null : t));
  }, [safeRoute, param]);

  // The tour (v39): its screens open without history entries; at the end, back where he was.
  const show = useCallback((r: Route, p = '') => {
    setRoute(r);
    setParam(p);
    const hash = p ? `${r}/${encodeURIComponent(p)}` : r;
    if (location.hash.slice(1) !== hash) history.replaceState(null, '', `#${hash}`);
    window.scrollTo({ top: 0 });
  }, []);
  const [tour, setTour] = useState<TourRun | null>(null);
  /** The tour ended on an empty roster: straight into the paste flow. */
  const [paste, setPaste] = useState(false);
  const here = useRef({ route, param, isPlayer, busy: false });
  here.current = { ...here.current, route, param, isPlayer };
  useEffect(() => {
    const begin = async () => {
      if (here.current.busy) return;
      here.current.busy = true;
      const { route, param, isPlayer } = here.current;
      const from = { route, param, y: window.scrollY };
      const kind: TourKind = isPlayer ? 'player' : 'org';
      markTourSeen(kind);
      if (kind === 'org') {
        startDemo();
        setTour({ kind, steps: ORG_STEPS, from });
        return;
      }
      // A player's tour is his home as it is: only the steps that are there.
      if (route !== 'home') show('home');
      await new Promise((r) => setTimeout(r, 350));
      const steps = PLAYER_STEPS.filter((s) => !s.sel || findTargets(s.sel));
      if (steps.length) return setTour({ kind, steps, from });
      here.current.busy = false;
      if (route !== 'home') show(route, param);
    };
    if (takePendingTour()) void begin();
    return onTourStart(() => {
      takePendingTour();
      void begin();
    });
  }, [show, startDemo]);
  const endTour = (how: TourEnd) => {
    const t = tour;
    if (!t) return;
    here.current.busy = false;
    setTour(null);
    if (t.kind === 'org') endDemo();
    if (how === 'away') return;
    if (how === 'done' && t.kind === 'org' && realPlayers === 0) {
      show('home');
      setPaste(true);
      return;
    }
    show(t.from.route, t.from.param);
    requestAnimationFrame(() => window.scrollTo({ top: t.from.y }));
  };
  /** The demo's steps on the teams and match screens: the tour makes the teams and starts the match itself. */
  const prepare = async (needs: 'teams' | 'match') => {
    if (!isDemoGroup(groups.latest().gid)) return;
    let app = groups.latest().app;
    if (!app.result) {
      await splitTeams(app, dispatch);
      app = groups.latest().app;
    }
    if (needs === 'match' && app.result && !app.match) dispatch({ type: 'setMatch', match: startSession(app.result.numTeams), now: Date.now() });
  };

  const backTo = safeRoute === 'help' ? helpFrom.current : safeRoute === 'history' ? historyFrom.current : safeRoute === 'evening' ? eveningFrom.current : viewing && safeRoute === 'match' ? 'home' : PARENT[safeRoute];

  const doImport = () => {
    if (!incoming) return;
    const fresh = mergePlayers(state.players, incoming.players).players.filter((p) => !state.players.some((x) => x.id === p.id));
    if (gatePlayers(state.players, fresh) === 'full') return notify(LIMIT_TEXT.players_limit);
    importNow(incoming);
  };
  const importNow = (incoming: Backup) => {
    // Also after a login: merge into the latest roster.
    const state = groups.latest().app;
    const m = mergePlayers(state.players, incoming.players);
    const mapPair = ([a, b]: [string, string]) => [m.idMap.get(a) ?? a, m.idMap.get(b) ?? b] as [string, string];
    const ids = new Set(m.players.map((p) => p.id));
    const merged = (list: [string, string][], extra: [string, string][]) =>
      [...list, ...extra.map(mapPair)].filter(([a, b], i, all) => ids.has(a) && ids.has(b) && all.findIndex(([x, y]) => (x === a && y === b) || (x === b && y === a)) === i);
    dispatch({
      type: 'importPlayers',
      players: m.players,
      constraints: {
        together: merged(state.constraints.together, incoming.constraints.together),
        apart: merged(state.constraints.apart, incoming.constraints.apart),
      },
    });
    setIncoming(null);
    notify(`נוספו ${m.added}, עודכנו ${m.updated}`);
  };

  if (lab)
    return (
      <Suspense fallback={null}>
        <CardLab />
      </Suspense>
    );

  return (
    <UiCtx.Provider value={{ go, notify }}>
      <CardViewer notify={notify}>
      <SnapUpload />
      <header className={`topbar ${safeRoute === 'home' ? 'is-home' : ''}`}>
        {safeRoute === 'home' ? (
          <>
            <button type="button" className="brand group-btn" data-tour="group" aria-label={`קבוצה: ${groups.current.name}. החלפת קבוצה`} onClick={() => setGroupsOpen(true)}>
              <span className="brand-mark" aria-hidden="true">
                <BallMark size={26} />
              </span>
              <span className="brand-text">
                <span className="brand-name">כוחות</span>
                <span className="group-name">
                  <span className="group-name-text">{groups.current.name}</span>
                  {groups.current.synced && <SyncDot status={sync.status} />}
                  <span className="chev" aria-hidden="true">
                    <Icon name="chevDown" size={14} />
                  </span>
                </span>
              </span>
            </button>
            <nav className="top-actions" aria-label="תפריט">
              {/* Game history lives in "הדף שלי" (the avatar); logged out there is no such page, so it stays here.
                  Not while a stored login is still being read (the first moments of every open): it would
                  flash here and give way to the avatar. */}
              {(sync.email === false || !sync.configured) && state.history.length > 0 && (
                <button type="button" className="icon-btn" aria-label="היסטוריית משחקים" onClick={() => go('history')}>
                  <Icon name="history" />
                </button>
              )}
              <button type="button" className="icon-btn help-btn" aria-label="שאלות ותשובות" onClick={() => go('help')}>
                <Icon name="help" size={20} />
              </button>
              {isPlayer && <CardsButton notify={notify} icon />}
              {!isPlayer && (
                <button
                  type="button"
                  className={`icon-btn ${waiting ? 'has-dot' : ''}`}
                  data-tour="players"
                  aria-label={waiting ? 'השחקנים · ממתין לאישור' : 'השחקנים'}
                  onClick={() => go('players')}
                >
                  <Icon name="users" />
                </button>
              )}
              <button type="button" className="icon-btn" aria-label="הגדרות" onClick={() => go('settings')}>
                <Icon name="gear" />
              </button>
              {sync.profile && (
                <button type="button" className="icon-btn avatar-btn" data-tour="me" aria-label="הדף שלי" onClick={() => go('me')}>
                  <MeButtonAvatar profile={sync.profile} />
                </button>
              )}
            </nav>
          </>
        ) : (
          <>
            <button type="button" className="back-btn" onClick={() => go(backTo)}>
              <Icon name="back" />
              <span>{backTo === 'teams' ? 'לקבוצות' : 'חזרה'}</span>
            </button>
            <h1 className="topbar-title">{TITLES[safeRoute]}</h1>
            <span className="topbar-spacer" />
          </>
        )}
      </header>
      <main key={safeRoute} className={`screen screen-${safeRoute}`}>
        {safeRoute === 'home' && (isPlayer ? <PlayerHome /> : <HomeScreen />)}
        {safeRoute === 'teams' && (viewing ? <ViewerScreen /> : <TeamsScreen />)}
        {safeRoute === 'match' && (viewing ? <ViewerScreen /> : <MatchScreen />)}
        {safeRoute === 'players' && <PlayersScreen />}
        {safeRoute === 'settings' && (isPlayer ? <PlayerSettings /> : <SettingsScreen focus={param} />)}
        {safeRoute === 'history' && <HistoryScreen readOnly={isPlayer} />}
        {safeRoute === 'evening' && evening && <EveningScreen record={evening} readOnly={isPlayer} />}
        {safeRoute === 'rate' && <RateScreen />}
        {safeRoute === 'claim' && <ClaimView onDone={() => go(param === 'rate' ? 'rate' : 'home')} />}
        {safeRoute === 'help' && <HelpScreen focus={param} />}
        {safeRoute === 'me' && <MeScreen />}
      </main>
      {incoming && (
        <Sheet title="ייבוא סגל" onClose={() => setIncoming(null)}>
          <p className="lead">
            בקישור יש {playersCount(incoming.players.length)} עם הדירוגים שלהם. שחקנים עם אותו שם יעודכנו, והשאר יתווספו.
          </p>
          <div className="stack">
            <button type="button" className="btn btn-primary btn-block" onClick={doImport}>
              ייבוא
            </button>
            <button type="button" className="btn btn-quiet btn-block" onClick={() => setIncoming(null)}>
              ביטול
            </button>
          </div>
        </Sheet>
      )}
      {sync.status === 'gone' && groups.current.synced && goneSeen !== groups.current.id && (
        <Sheet title="הקבוצה נמחקה" onClose={() => setGoneSeen(groups.current.id)}>
          <p className="lead">״{groups.current.name}״ נמחקה, או שכבר אינך חבר בה.</p>
          <div className="stack">
            <button type="button" className="btn btn-primary btn-block" onClick={() => sync.resolveGone(false)}>
              הסרה מהטלפון
            </button>
            <button type="button" className="btn btn-quiet btn-block" onClick={() => sync.resolveGone(true)}>
              להשאיר בטלפון
            </button>
          </div>
        </Sheet>
      )}
      {groupsOpen && <GroupsSheet onClose={() => setGroupsOpen(false)} />}
      {sync.loginReason && <AccountSheet reason={sync.loginReason} onClose={sync.closeLogin} />}
      {tour && (
        <Suspense fallback={null}>
          <Tour steps={tour.steps} show={show} prepare={prepare} onEnd={endTour} />
        </Suspense>
      )}
      {paste && !tour && <StartSheet onClose={() => setPaste(false)} />}
      {/* Players that waited for a login that reloaded the page (v39). */}
      <UpdateGate />
      <ResultMomentHost />
      <Toast toast={toast} onAction={() => setToast(null)} />
      </CardViewer>
    </UiCtx.Provider>
  );
}

const DOT_TONE: Record<SyncStatus, string> = {
  local: 'off',
  synced: 'ok',
  syncing: 'busy',
  pending: 'busy',
  offline: 'warn',
  signedOut: 'warn',
  error: 'bad',
  gone: 'bad',
};

/** A small dot next to the group name: synced / syncing / offline / error. */
function SyncDot({ status }: { status: SyncStatus }) {
  return <span className={`sync-dot tone-${DOT_TONE[status]}`} role="img" aria-label={STATUS_TEXT[status]} title={STATUS_TEXT[status]} />;
}
