// A player's main screen (read-only): tonight's evening live, a rating card when allowed, and
// "who are you?" the first time. DECISIONS → "Players and live evening — player side (v10)".
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { bibLook, verb, type TeamLook } from '../state/model';
import { LocalStore, localKV, useGroups, useStore } from '../state/store';
import { clearDraft, loadDraft, saveDraft } from '../sync/eveningDraft';
import { liveClockMs, someoneElseRuns, type LiveData } from '../sync/live';
import { claimChoices, cleanName, clockText, liveName, liveNow, MAX_PLAYER_NAME, rateCard, rateProgress, rateWords, sameName } from '../sync/playerGroup';
import { usePlayerGroup } from '../sync/PlayerGroupProvider';
import { useRunner } from '../sync/RunnerProvider';
import { useSync } from '../sync/SyncProvider';
import { loadJSON, saveJSON } from '../state/storage';
import { useUi } from './App';
import { Empty, PositionBadges, Sheet } from './components';
import { GkOrderButton, GkOrderSheet, useGkOrderSheet } from './GkOrder';
import { MatchScreen } from './MatchScreen';
import { NewEvening } from './PlayerEvening';
import { showResultMoment } from './ResultMoment';
import { liveResult, liveSeen } from './resultText';
import type { PublicPlayer } from '../sync/players';
import { splitApi } from '../sync/splitRemote';
import { SyncError } from '../sync/supabase';
import { currentTeams } from '../state/shuffle';
import { Avatar } from '../photos/Avatar';
import { eveningOf } from '../state/evening';
import { Nudges } from './Nudges';
import { shouldRunPlayerTour, startTour, tourSeen } from './onboarding';
import { ReviewCard } from './ReviewCard';
import { placeLabel } from './SwapTeams';
import { positionOf } from '../card/cardData';
import { withPhotoChange } from '../photos/style';

const laterKey = (gid: string) => `kochot:claim-later:${gid}`;

export function PlayerHome() {
  const pg = usePlayerGroup();
  const sync = useSync();
  const groups = useGroups();
  const { current } = groups;
  const { go, notify } = useUi();
  const [later, setLater] = useState(() => loadJSON<boolean>(laterKey(current.id)) === true);
  useEffect(() => setLater(loadJSON<boolean>(laterKey(current.id)) === true), [current.id]);
  const now = useNow(1000);
  const runner = useRunner();
  /** v20: making teams for a new evening (v39: kept on the phone, so a reload comes back to it). */
  const [starting, setStarting] = useState(() => !!loadDraft(localKV, current.id));
  useEffect(() => setStarting(!!loadDraft(localKV, current.id)), [current.id]);
  const startEvening = (on: boolean) => {
    if (on) saveDraft(localKV, current.id, { tonight: {}, teams: null });
    else clearDraft(localKV, current.id);
    setStarting(on);
  };
  // Someone's evening is live (or this phone runs one): the draft is over.
  const liveOn = !!liveNow(pg.live, now) || !!runner.app;
  useEffect(() => {
    if (liveOn && starting) startEvening(false);
  }, [liveOn, starting]); // eslint-disable-line react-hooks/exhaustive-deps

  if (pg.load === 'signedOut') {
    return (
      <Empty icon="🔒" title="צריך להתחבר">
        <div className="stack narrow">
          <button type="button" className="btn btn-primary btn-block" onClick={() => sync.openLogin('account')}>
            התחברות
          </button>
        </div>
      </Empty>
    );
  }
  if (pg.load === 'denied') return <Empty icon="🚪" title="כבר לא בקבוצה" />;
  if (!pg.pub) return <Empty icon="⏳" title={pg.load === 'offline' ? 'אין חיבור' : pg.load === 'error' ? 'משהו השתבש' : 'טוען…'} />;

  // A claim of someone the organizer deleted counts as none (v19). An empty roster shows the join form.
  const mine = !!pg.pub.me.playerId && pg.pub.players.some((p) => p.id === pg.pub!.me.playerId);
  if (!mine && !later) {
    return (
      <ClaimView
        onLater={() => {
          saveJSON(laterKey(current.id), true);
          setLater(true);
        }}
      />
    );
  }

  // This phone runs the match: the organizer's match controls on the local evening.
  if (runner.app?.match) {
    const release = async () => {
      const err = await runner.release();
      if (err) notify(err === 'offline' ? 'אין חיבור לאינטרנט' : 'משהו השתבש, נסו שוב');
    };
    const end = async () => {
      const res = await runner.end();
      if (res.error) return notify(res.error === 'offline' ? 'אין חיבור לאינטרנט' : res.error === 'conflict' ? 'מישהו אחר מנהל את הערב' : 'משהו השתבש, נסו שוב');
      if (res.record) go('evening', res.record.id);
    };
    // "שאפל": tonight's players split again on the server (never a level here), then the next part goes live.
    const shuffle = async () => {
      const a = runner.app;
      if (!a?.result) return false;
      const r = a.result;
      const fail = (c: SyncError['code']) => {
        notify(c === 'offline' ? 'אין חיבור לאינטרנט' : c === 'conflict' ? 'מישהו אחר מנהל את הערב' : 'משהו השתבש, נסו שוב');
        return false;
      };
      try {
        const reply = await splitApi(await sync.client()).split({
          groupId: current.id,
          present: [...r.playerIds, ...r.subIds],
          teamSize: r.teamSize,
          rules: eveningOf(a.settings),
          avoid: currentTeams(r),
        });
        const res = await runner.shuffle({
          type: 'shuffle',
          playerIds: reply.playerIds,
          subIds: reply.subIds,
          sizes: reply.sizes,
          teamSize: reply.teamSize,
          assignment: reply.assignment,
          pool: [],
          gkOrder: reply.gkOrder,
          now: Date.now(),
        });
        return res.error ? fail(res.error) : true;
      } catch (e) {
        return fail(e instanceof SyncError ? e.code : 'other');
      }
    };
    return (
      <LocalStore value={{ state: runner.app, dispatch: runner.dispatch }}>
        <MatchScreen runner={{ onRelease: () => void release(), onEnd: end, onShuffle: shuffle }} />
      </LocalStore>
    );
  }

  const live = liveNow(pg.live, now);
  if (starting && !live) return <NewEvening gid={current.id} onClose={() => startEvening(false)} />;

  const card = rateCard(pg.pub, pg.votes);
  const myId = mine ? pg.pub.me.playerId : null;
  const me = myId ? pg.pub.players.find((p) => p.id === myId) : undefined;
  const rate =
    card === 'none' ? null : (
      <RateCard
        progress={card === 'claim' ? { done: 0, total: 0 } : rateProgress(pg.pub, pg.votes)}
        big={!live}
        onRate={() => go(card === 'claim' ? 'claim' : 'rate', card === 'claim' ? 'rate' : '')}
      />
    );
  return (
    <section className="player-home" aria-label="הערב">
      <FirstVisitTour key={current.id} groupAge={Date.now() - current.createdAt} matchOn={!!live?.match} />
      <Nudges
        key={current.id}
        groupId={current.id}
        synced={current.synced}
        // Players' phones: only the public score, never a level.
        me={me ? { player: me, score: me.score, position: positionOf(me) } : null}
        matchOn={!!live?.match}
        notify={notify}
        onPhoto={(pid, change) =>
          groups.setGroupState(current.id, (st) => ({ ...st, players: st.players.map((p) => (p.id === pid ? withPhotoChange(p, change) : p)) }))
        }
      />
      {!live?.match && <ReviewCard groupId={current.id} history={pg.pub.history} me={myId} roster={pg.pub.players} />}
      {/* Tonight first while it's on (v46): nothing pushes the score and the clock down. */}
      {live ? (
        <>
          <div data-tour="tonight">
            <LiveView data={live} roster={pg.pub.players} me={pg.pub.me.playerId} now={now} control={<TakeControl />} />
          </div>
          {rate}
        </>
      ) : (
        <>
          {rate && <div className="rate-main">{rate}</div>}
          <div data-tour="tonight">
            <Empty icon="🌙" title="אין ערב עכשיו">
              <div className="stack narrow">
                {rate ? (
                  // Rating is the main thing to do here; an evening is usually the organizer's (v46).
                  <button type="button" className="text-btn new-evening" data-tour="new-evening" onClick={() => startEvening(true)}>
                    ערב חדש
                  </button>
                ) : (
                  <button type="button" className="btn btn-primary btn-block" data-tour="new-evening" onClick={() => startEvening(true)}>
                    ערב חדש
                  </button>
                )}
              </div>
            </Empty>
          </div>
        </>
      )}
    </section>
  );
}

/**
 * "רוצה לדרג את החברים?" / "דירגת 3 מתוך 14 · עוד 11…" (v46): how far I got, never anyone's level.
 * `big` = the home's main thing to do (no evening on); otherwise one quiet row under tonight.
 */
function RateCard({ progress, big, onRate }: { progress: { done: number; total: number }; big: boolean; onRate: () => void }) {
  const w = rateWords(progress);
  const part = progress.done > 0 && progress.done < progress.total;
  return (
    <div className={`rate-card ${big ? 'big' : ''}`} data-tour="rate">
      <p>
        <strong>{w.title}</strong>
        {big && part && (
          <span className="rate-bar" role="progressbar" aria-label="כמה דירגת" aria-valuemin={0} aria-valuemax={progress.total} aria-valuenow={progress.done}>
            <span style={{ inlineSize: `${Math.round((progress.done / progress.total) * 100)}%` }} />
          </span>
        )}
        <span className="hint small">{w.line}</span>
      </p>
      <button type="button" className={`btn ${progress.total > 0 && progress.done >= progress.total ? 'btn-quiet' : 'btn-primary'} ${big ? 'btn-block' : 'btn-small'}`} onClick={onRate}>
        {w.button}
      </button>
    </div>
  );
}

/** A player's first visit to a group he just got: the short tour of his home, once per phone (v39). */
function FirstVisitTour({ groupAge, matchOn }: { groupAge: number; matchOn: boolean }) {
  const go = shouldRunPlayerTour({ seen: tourSeen('player'), matchOn, groupAge });
  useEffect(() => {
    if (go) startTour();
  }, [go]);
  return null;
}

/** "Run it from my phone" under the live match, with who runs it now. */
function TakeControl() {
  const pg = usePlayerGroup();
  const sync = useSync();
  const runner = useRunner();
  const { notify } = useUi();
  const [ask, setAsk] = useState(false);
  const [busy, setBusy] = useState(false);
  const row = pg.live;
  if (!row) return null;
  const take = async () => {
    setAsk(false);
    if (busy) return;
    setBusy(true);
    const err = await runner.take();
    setBusy(false);
    if (err) notify(err === 'offline' ? 'אין חיבור לאינטרנט' : err === 'invalid' ? 'אין ערב עכשיו' : 'משהו השתבש, נסו שוב');
  };
  const other = someoneElseRuns(row, sync.userId);
  return (
    <div className="run-ctl">
      {other && <p className="hint small center">מנוהל מהטלפון של {row.runnerName || 'מישהו אחר'}</p>}
      <button type="button" className="text-btn" disabled={busy} onClick={() => (other ? setAsk(true) : void take())}>
        לנהל מהטלפון שלי
      </button>
      {ask && (
        <Sheet title="לקחת את ניהול המשחק?" onClose={() => setAsk(false)}>
          <p className="lead">מי שמנהל עכשיו יעבור לצפייה.</p>
          <div className="stack">
            <button type="button" className="btn btn-primary btn-block" onClick={() => void take()}>
              לנהל מהטלפון שלי
            </button>
            <button type="button" className="btn btn-quiet btn-block" onClick={() => setAsk(false)}>
              ביטול
            </button>
          </div>
        </Sheet>
      )}
    </div>
  );
}

/** Re-render every `ms` (the live clock). */
function useNow(ms: number) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = window.setInterval(() => setNow(Date.now()), ms);
    return () => window.clearInterval(t);
  }, [ms]);
  return now;
}

/**
 * "Who are you?": one tap on your name. Used on first entry and before rating. Not in the list (or
 * the list is still empty): "אני לא ברשימה" adds you to the roster under your name (v19).
 */
export function ClaimView({ onLater, onDone }: { onLater?: () => void; onDone?: () => void }) {
  const pg = usePlayerGroup();
  const sync = useSync();
  const { notify } = useUi();
  const [busy, setBusy] = useState(false);
  const [adding, setAdding] = useState(false);
  const [name, setName] = useState(() => cleanName(sync.profile?.name ?? '').slice(0, MAX_PLAYER_NAME));
  if (!pg.pub) return null;
  const choices = claimChoices(pg.pub);
  const form = adding || choices.length === 0;
  const dup = sameName(choices, name);
  const fail = (err: string) =>
    notify(err === 'taken' ? 'השם הזה כבר תפוס' : err === 'name' ? 'השם כבר ברשימה' : err === 'limit' ? 'עד 200 שחקנים בקבוצה' : err === 'offline' ? 'אין חיבור לאינטרנט' : 'משהו השתבש, נסו שוב');
  const pick = async (id: string) => {
    if (busy) return;
    setBusy(true);
    const err = await pg.claim(id);
    setBusy(false);
    if (!err) return onDone?.();
    fail(err);
  };
  const join = async (e: React.FormEvent) => {
    e.preventDefault();
    const n = cleanName(name);
    if (busy || !n || dup) return;
    setBusy(true);
    const err = await pg.joinNew(n);
    setBusy(false);
    if (!err) return onDone?.();
    fail(err);
  };
  return (
    <section className="claim" aria-label="מי אתה?">
      {onLater && (
        <h1 id="claim-h" className="claim-title">
          מי אתה?
        </h1>
      )}
      {form ? (
        <form className="stack" onSubmit={(e) => void join(e)}>
          <input
            className="input input-big"
            aria-label="השם שלך"
            placeholder="השם שלך"
            maxLength={MAX_PLAYER_NAME}
            autoFocus
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
          {dup && (
            <p className="hint center">
              השם כבר ברשימה
              {!dup.taken && (
                <>
                  {' · '}
                  <button type="button" className="text-btn" disabled={busy} onClick={() => void pick(dup.id)}>
                    זה אני
                  </button>
                </>
              )}
            </p>
          )}
          <button type="submit" className="btn btn-primary btn-block" disabled={busy || !cleanName(name) || !!dup}>
            הצטרפות
          </button>
          {choices.length > 0 && (
            <button type="button" className="btn btn-quiet btn-block" onClick={() => setAdding(false)}>
              חזרה לרשימה
            </button>
          )}
        </form>
      ) : (
        <>
          <div className="claim-grid">
            {choices.map((p) => (
              <button key={p.id} type="button" className="member chip" disabled={p.taken || busy} onClick={() => void pick(p.id)}>
                <Avatar player={p} size={32} />
                {p.name}
              </button>
            ))}
          </div>
          <p className="hint small center">השם שלך תפוס? בקשו מהמארגן לשחרר</p>
          <div className="row-links">
            <button type="button" className="text-btn" onClick={() => setAdding(true)}>
              אני לא ברשימה
            </button>
            {onLater && (
              <button type="button" className="text-btn" onClick={onLater}>
                אחר כך
              </button>
            )}
          </div>
        </>
      )}
      {onLater && form && (
        <div className="row-links">
          <button type="button" className="text-btn" onClick={onLater}>
            אחר כך
          </button>
        </div>
      )}
    </section>
  );
}

/** Tonight, as the organizer's phone publishes it. */
export function LiveView({
  data,
  roster,
  me,
  now,
  control,
}: {
  data: LiveData;
  roster: PublicPlayer[];
  me: string | null;
  now: number;
  control?: ReactNode;
}) {
  const name = (id: string) => liveName(data, roster, id);
  const badges = (id: string) => {
    const p = roster.find((x) => x.id === id);
    // Field positions only: the 🧤 in these lists already means "in goal now".
    return p ? <PositionBadges player={{ canGK: false, positions: p.positions }} /> : null;
  };
  const look = (t: number): TeamLook => bibLook(data.teams[t]?.bib, t);
  const m = data.match;
  const elapsed = m ? liveClockMs(m.clock, now) : 0;
  const left = m && m.clock.lengthMs !== null ? m.clock.lengthMs - elapsed : null;
  const over = left !== null && left < 0;
  const onPitch = new Set(m?.onPitch ?? []);
  const borrowed = new Set(m?.borrow?.ids ?? []);
  const next = m?.queue[0];
  // Rotating keepers: no 🧤 in the lists before a match (it would read as "he's the keeper"); the order is in "סדר שוערים".
  const rotate = data.rules?.gkRotate !== false;
  const [gkOpen, setGkOpen] = useGkOrderSheet(rotate, `p${data.createdAt}`);
  const showKeeper = !!m || !rotate;
  // v46: a match that ends on the running phone shows its result here too.
  const seen = useRef(liveSeen(data));
  useEffect(() => {
    const res = liveResult(seen.current, data);
    seen.current = liveSeen(data);
    if (res) showResultMoment(res.text, res.colors);
  }, [data]);

  return (
    <div className="live">
      {m && (
        <>
          <div className="match-no">משחק {m.n}</div>
          <div className={`clock ${over ? 'over' : ''}`} role="timer" aria-live="off">
            {left === null ? clockText(elapsed) : over ? `+${clockText(left)}` : clockText(left)}
          </div>
          {m.extra && <p className="hint center">תיקו · תוספת זמן</p>}
          <div className="pitch">
            {m.onPitch.map((t, side) => {
              const l = look(t);
              const keeper = data.teams[t]?.keeper;
              const scorers = m.goals.filter((g) => g.team === t && g.by).map((g) => name(g.by!));
              return (
                <div key={t} className="side" style={{ '--team': l.color } as React.CSSProperties}>
                  <h2>{l.name}</h2>
                  <div className="goals" aria-label={`${l.name}: ${m.score[side]}`}>
                    <span key={m.score[side]}>{m.score[side]}</span>
                  </div>
                  <div className="keeper">{keeper ? `🧤 ${name(keeper)}` : ''}</div>
                  {scorers.length > 0 && <div className="keeper">⚽ {scorers.join(', ')}</div>}
                </div>
              );
            })}
          </div>
          {m.borrow && m.borrow.ids.length > 0 && (
            <p className="hint center">
              {m.borrow.ids.map(name).join(', ')} {m.borrow.ids.length > 1 ? 'משחקים' : 'משחק'} {look(m.borrow.team).in}
            </p>
          )}
          {next !== undefined && (
            <p className="hint center">
              {verb(look(next), 'הבאים', 'הבאה')}: {look(next).the}
            </p>
          )}
        </>
      )}
      {control}

      <div className="team-grid">
        {data.teams.map((team, t) => {
          const l = look(t);
          const waiting = m ? !onPitch.has(t) : t >= 2;
          const place = placeLabel(t, data.teams.length, m);
          return (
            <article key={t} className={`team ${waiting ? 'waiting' : ''}`} style={{ '--team': l.color, '--t': t } as React.CSSProperties} aria-label={l.the}>
              <header>
                <h2>{l.name}</h2>
                {place && <span className="team-sub">{place}</span>}
              </header>
              <ol>
                {team.ids.map((id) => (
                  <li key={id}>
                    <span className={`member ${id === me ? 'me' : ''} ${borrowed.has(id) ? 'away' : ''}`} aria-current={id === me ? 'true' : undefined}>
                      <span className="slot">{showKeeper && id === team.keeper ? '🧤' : ''}</span>
                      <Avatar player={{ id, name: name(id), photo: roster.find((x) => x.id === id)?.photo }} size={24} card />
                      <span className="name">{name(id)}</span>
                      {badges(id)}
                    </span>
                  </li>
                ))}
              </ol>
            </article>
          );
        })}
      </div>

      {rotate && <GkOrderButton onClick={() => setGkOpen(true)} />}
      {gkOpen && rotate && (
        <GkOrderSheet
          teams={data.teams.map((team, t) => ({ look: look(t), ids: team.ids, keeper: m ? team.keeper : null }))}
          name={name}
          photo={(id) => roster.find((x) => x.id === id)?.photo}
          every={data.rules?.gkEvery ?? 1}
          noGK={new Set([...roster.filter((p) => p.noGK).map((p) => p.id), ...(data.outGK ?? [])])}
          onClose={() => setGkOpen(false)}
        />
      )}

      {data.subs.length > 0 && (
        <div className="bench">
          <span className="label">מחליפים</span>
          {data.subs.map((id) => (
            <span key={id} className={`member chip ${id === me ? 'me' : ''}`}>
              <Avatar player={{ id, name: name(id), photo: roster.find((x) => x.id === id)?.photo }} size={28} card />
              {name(id)} {badges(id)}
            </span>
          ))}
        </div>
      )}

      {m && m.played.length > 0 && (
        <details className="fold">
          <summary>משחקים הערב ({m.played.length})</summary>
          <ol className="ev-matches">
            {m.played.map((h, i) => (
              <li key={i}>
                <span className="ev-no">{i + 1}</span>
                <span className="ev-match-body">
                  <span className="ev-score">
                    <span className="ev-team">
                      <span className="dot" style={{ background: look(h.a).color }} /> {look(h.a).name}
                    </span>
                    <span className="ev-goals">
                      <b>{h.goalsA}</b>
                      <span aria-hidden="true">–</span>
                      <b>{h.goalsB}</b>
                    </span>
                    <span className="ev-team">
                      {look(h.b).name} <span className="dot" style={{ background: look(h.b).color }} />
                    </span>
                  </span>
                  {h.pens && (
                    <small className="muted">
                      🥅 {verb(look(h.pens.winner), 'ניצחו', 'ניצחה')} בפנדלים {look(h.pens.winner).the}
                    </small>
                  )}
                </span>
              </li>
            ))}
          </ol>
        </details>
      )}
    </div>
  );
}

/** The open group's roster (for the settings line "אני: …"). */
export function useMyName(): string | null {
  const pg = usePlayerGroup();
  const { state } = useStore();
  const id = pg.pub?.me.playerId;
  return id ? (pg.pub?.players.find((p) => p.id === id)?.name ?? state.players.find((p) => p.id === id)?.name ?? null) : null;
}
