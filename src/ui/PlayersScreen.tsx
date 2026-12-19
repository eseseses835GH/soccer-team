import { useEffect, useRef, useState } from 'react';
import { keepGuest, makeRegular, pendingRegulars, splitRoster } from '../state/guests';
import { LateSheet } from './LateSheet';
import type { Attributes, Position } from '../engine';
import { playersCount } from '../i18n';
import { MAX_CARDS, applyCards, toggleCard, type CardId } from '../state/cards';
import { newId, withNoGK, type Player } from '../state/model';
import { withPositions } from '../state/positions';
import { SHARED_HASH } from '../state/whatsapp';
import { loadJSON, saveJSON } from '../state/storage';
import { useGroups, useStore } from '../state/store';
import { isTuned, votesLine } from '../state/votes';
import { effectiveLevel, formText } from '../state/form';
import { useVoterId } from '../sync/SyncProvider';
import { usePlayerVotes } from '../sync/OrganizerSync';
import { mergePlayerVotes, playerAtLevel } from '../sync/players';
import { useUi } from './App';
import { AttrSliders, CardBadges, CardPicker, LevelPicker, PositionBadges, PositionPicker, Sheet } from './components';
import { DeletePlayerSheet } from './DeletePlayerSheet';
import { ImportSheet } from './ImportSheet';
import { Icon } from './icons';
import { InviteFriends } from './InviteFriends';
import { SwipeRow, closeSwipeRows } from './SwipeRow';
import { usePlayerGate } from './useGate';
import { Avatar, PhotoButton } from '../photos/Avatar';
import { CardsButton } from '../card/CardsButton';
import { cardScore, withPhotoChange, type PhotoChange } from '../photos/style';
import { positionOf } from '../card/cardData';

const MAX_NAME = 24;
/** Per phone: the "swipe to delete" tip was dismissed (or the user already swiped). */
const SWIPE_TIP_KEY = 'kochot:swipe-tip-seen';
/** What "level" means, so everyone rates on the same scale. */
const LEVEL_HINT = '1 = רק התחיל לשחק · 5 = באמצע החבורה · 10 = הכי טוב אצלנו';

const POSITIONS_LABEL = (
  <span className="label">
    איפה הוא חזק? <small>לא חובה · אפשר כמה</small>
  </span>
);

/**
 * "More about the player", folded: the cards, and folded inside them the per-attribute sliders.
 * The open state is only the initial one (so removing the last card doesn't snap it shut).
 */
function MoreAboutPlayer({
  attrs,
  cards,
  open,
  detailedOpen,
  onCards,
  onAttrs,
}: {
  attrs: Attributes;
  cards: CardId[];
  open?: boolean;
  detailedOpen?: boolean;
  onCards: (c: CardId[]) => void;
  onAttrs: (a: Attributes) => void;
}) {
  const [initial] = useState({ open, detailedOpen });
  const tuned = isTuned(attrs, cards);
  return (
    <details className="fold more" open={initial.open}>
      <summary>
        עוד על השחקן
        {cards.length ? <CardBadges cards={cards} all /> : <small>לא חובה</small>}
      </summary>
      <span className="label first">
        איזה שחקן הוא? <small>עד {MAX_CARDS}</small>
      </span>
      <CardPicker value={cards} onToggle={(id) => onCards(toggleCard(cards, id))} />
      <details className="fold detailed" open={initial.detailedOpen}>
        <summary>
          דירוג מפורט מתקדם <small>{tuned ? 'כוונן ידנית' : 'לשחק עם המספרים'}</small>
        </summary>
        <p className="hint small">מתחיל מהרמה ומהכרטיסיות. שינוי רמה או כרטיסייה מחשב אותו מחדש.</p>
        <AttrSliders attrs={attrs} onChange={onAttrs} />
      </details>
    </details>
  );
}

export function PlayersScreen() {
  const { state, dispatch } = useStore();
  const { current } = useGroups();
  const { notify } = useUi();
  const [name, setName] = useState('');
  const [level, setLevel] = useState(5);
  const [cards, setCards] = useState<CardId[]>([]);
  const [canGK, setCanGK] = useState(false);
  const [positions, setPositions] = useState<Position[]>([]);
  const [attrs, setAttrs] = useState<Attributes>(() => applyCards(5, []));
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState<Player | null>(null);
  // A chat shared from WhatsApp to the installed app lands here (public/sw.js → #players?import=shared).
  const [importing, setImporting] = useState<false | 'open' | 'shared'>(() => (location.hash.includes(SHARED_HASH) ? 'shared' : false));
  const [deleting, setDeleting] = useState<Player[] | null>(null);
  const [arrived, setArrived] = useState<Player | null>(null);
  // Motion only: the row just added slides in.
  const [fresh, setFresh] = useState<string | null>(null);
  // Select mode: tap rows to pick several players, then delete them in one go.
  const [selecting, setSelecting] = useState(false);
  const [selected, setSelected] = useState<string[]>([]);
  const [tipSeen, setTipSeen] = useState(() => !!loadJSON<boolean>(SWIPE_TIP_KEY));
  const [nudge, setNudge] = useState(false);
  const nameRef = useRef<HTMLInputElement>(null);
  const voter = useVoterId();
  const gate = usePlayerGate();
  const showTip = !tipSeen && !selecting && state.players.length >= 2;

  const hideTip = () => {
    setTipSeen(true);
    saveJSON(SWIPE_TIP_KEY, true);
  };

  // With the tip, the first row peeks at its delete action once.
  useEffect(() => {
    if (!showTip) return;
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;
    const start = setTimeout(() => setNudge(true), 600);
    const stop = setTimeout(() => setNudge(false), 600 + 1400);
    return () => {
      clearTimeout(start);
      clearTimeout(stop);
      setNudge(false);
    };
  }, [showTip]);

  const stopSelecting = () => {
    setSelecting(false);
    setSelected([]);
  };
  const toggleSelected = (id: string) => setSelected((ids) => (ids.includes(id) ? ids.filter((x) => x !== id) : [...ids, id]));

  // Level/cards rebuild the attributes; the detailed sliders fine-tune after that.
  const setProfile = (l: number, c: CardId[]) => {
    setLevel(l);
    setCards(c);
    setAttrs(applyCards(l, c));
  };

  const nameTaken = (n: string, exceptId?: string) => state.players.some((p) => p.id !== exceptId && p.name.trim() === n.trim());

  const add = (e: React.FormEvent) => {
    e.preventDefault();
    const n = name.trim();
    if (!n) return setError('צריך שם');
    if (nameTaken(n)) return setError('כבר יש שחקן בשם הזה. אפשר להוסיף כינוי, למשל "דני ג׳"');
    const votes = voter ? { levelVotes: { [voter]: level } } : {};
    const player = withPositions<Player>({ id: newId(), name: n, attrs: { ...attrs, overall: level }, canGK, cards, ...votes }, positions);
    // Logged out past the free limit: log in first, then he's added (v13).
    gate([player], () => {
      dispatch({ type: 'addPlayer', player, present: true });
      setFresh(player.id);
      notify(`${n} נוסף ומסומן שהגיע`);
      setName('');
      setProfile(5, []);
      setCanGK(false);
      setPositions([]);
      setError(null);
      nameRef.current?.focus();
    }, { present: true });
  };

  const fixedKeepers = state.settings.gkMode === 'fixed';
  // Guests (v23) wait folded under "מזדמנים".
  const { regulars: sorted, guests } = splitRoster(state.players, state.history);
  // Added by a player as "קבוע בקבוצה": an organizer approves or keeps him a guest.
  const pending = pendingRegulars(guests);
  const settle = (p: Player, regular: boolean) => {
    dispatch({ type: 'updatePlayer', player: regular ? makeRegular(p) : keepGuest(p) });
    notify(regular ? `${p.name} קבוע בקבוצה` : `${p.name} נשאר אורח`);
  };
  const present = new Set(state.presentIds);
  const inTeams = new Set(state.result ? [...state.result.playerIds, ...state.result.subIds] : []);
  // One tap: he's here tonight (teams already made → in now or wait, as on the check-in list).
  const bringBack = (p: Player) => {
    if (state.result && !inTeams.has(p.id)) return setArrived(p);
    dispatch({ type: 'setPresent', ids: [...state.presentIds, p.id], now: Date.now() });
    notify(`${p.name} מסומן שהגיע`);
  };
  const picked = sorted.filter((p) => selected.includes(p.id));
  const allSelected = sorted.length > 0 && picked.length === sorted.length;

  return (
    <section className={`players ${selecting ? 'is-selecting' : ''}`} aria-label="השחקנים">
      {pending.length > 0 && !selecting && (
        <div className="pending" role="region" aria-label="ממתין לאישור">
          <h2 className="label">ממתין לאישור</h2>
          <ul>
            {pending.map((p) => (
              <li key={p.id}>
                <Avatar player={p} size={28} />
                <span className="name">{p.name}</span>
                <button type="button" className="btn btn-primary btn-small" onClick={() => settle(p, true)}>
                  לאשר כקבוע
                </button>
                <button type="button" className="btn btn-quiet btn-small" onClick={() => settle(p, false)}>
                  להשאיר אורח
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
      <form className="add" onSubmit={add} noValidate>
        <label className="label" htmlFor="add-name">
          שחקן חדש
        </label>
        <input
          id="add-name"
          ref={nameRef}
          className="input input-big"
          placeholder="איך קוראים לו?"
          value={name}
          maxLength={MAX_NAME}
          autoComplete="off"
          enterKeyHint="done"
          aria-invalid={!!error}
          onChange={(e) => {
            setName(e.target.value);
            setError(null);
          }}
        />
        {error && <p className="field-error">{error}</p>}
        <span className="label">רמה</span>
        <LevelPicker value={level} onChange={(l) => setProfile(l, cards)} />
        <p className="hint small level-hint">{LEVEL_HINT}</p>
        {POSITIONS_LABEL}
        <PositionPicker
          canGK={canGK}
          positions={positions}
          fixedKeepers={fixedKeepers}
          onChange={(gk, ps) => {
            setCanGK(gk);
            setPositions(ps);
          }}
        />
        <MoreAboutPlayer attrs={{ ...attrs, overall: level }} cards={cards} onCards={(c) => setProfile(level, c)} onAttrs={setAttrs} />
        <button type="submit" className={`btn btn-primary btn-block ${state.players.length === 0 ? 'btn-invite' : ''}`}>
          <Icon name="plus" size={20} /> הוספה
        </button>
      </form>

      <div className="section-title">
        <h2>{playersCount(sorted.length)}</h2>
        {selecting ? (
          <button type="button" className="text-btn" onClick={() => setSelected(allSelected ? [] : sorted.map((p) => p.id))}>
            {allSelected ? 'ביטול הבחירה' : 'בחירת הכול'}
          </button>
        ) : (
          <div className="title-actions">
            {sorted.length > 0 && (
              <button type="button" className="text-btn" onClick={() => setSelecting(true)}>
                בחירה
              </button>
            )}
            <button type="button" className="text-btn" onClick={() => setImporting('open')}>
              <Icon name="upload" size={18} /> ייבוא רשימה
            </button>
            <InviteFriends />
          </div>
        )}
      </div>

      {showTip && (
        <p className="swipe-tip">
          <span>טיפ: החליקו שחקן ימינה כדי למחוק, או ״בחירה״ כדי למחוק כמה בבת אחת.</span>
          <button type="button" className="icon-btn" aria-label="סגירת הטיפ" onClick={hideTip}>
            <Icon name="close" size={18} />
          </button>
        </p>
      )}

      {state.players.length === 0 ? (
        <div className="empty small">
          <p>יש לכם רשימה בוואטסאפ או באקסל? מדביקים אותה ב״ייבוא רשימה״, וכולם נכנסים בבת אחת.</p>
          <button type="button" className="btn btn-quiet" onClick={() => dispatch({ type: 'loadSample', now: Date.now() })}>
            סגל לדוגמה
          </button>
        </div>
      ) : (
        <ul className={`roster ${selecting ? 'selecting' : ''}`}>
          {sorted.map((p, i) => {
            const on = selected.includes(p.id);
            return (
              <SwipeRow
                key={p.id}
                actionLabel={`מחיקת ${p.name}`}
                disabled={selecting}
                nudge={nudge && i === 0}
                className={[on && 'selected', p.id === fresh && 'is-new'].filter(Boolean).join(' ') || undefined}
                onDelete={() => {
                  hideTip();
                  setDeleting([p]);
                }}
              >
                <button
                  type="button"
                  aria-pressed={selecting ? on : undefined}
                  onClick={() => (selecting ? toggleSelected(p.id) : setEditing(p))}
                >
                  {selecting && <span className="select-tick" aria-hidden="true" />}
                  <Avatar player={p} card />
                  <span className="name">{p.name}</span>
                  <PositionBadges player={p} />
                  <CardBadges cards={p.cards} all />
                  <span className="level" aria-label={`רמה ${p.attrs.overall}`}>
                    {p.attrs.overall}
                  </span>
                </button>
              </SwipeRow>
            );
          })}
        </ul>
      )}

      {guests.length > 0 && !selecting && (
        <details className="fold guests">
          <summary>מזדמנים ({guests.length})</summary>
          <ul className="roster">
            {guests.map((p) => (
              <SwipeRow key={p.id} actionLabel={`מחיקת ${p.name}`} className={p.id === fresh ? 'is-new' : undefined} onDelete={() => setDeleting([p])}>
                <div className="guest-row">
                  <button type="button" onClick={() => setEditing(p)}>
                    <Avatar player={p} card />
                    <span className="name">{p.name}</span>
                    <span className="level" aria-label={`רמה ${p.attrs.overall}`}>
                      {p.attrs.overall}
                    </span>
                  </button>
                  {present.has(p.id) ? (
                    <span className="here">הגיע ✓</span>
                  ) : (
                    <button type="button" className="here" onClick={() => bringBack(p)}>
                      הגיע
                    </button>
                  )}
                </div>
              </SwipeRow>
            ))}
          </ul>
        </details>
      )}

      {current.synced && sorted.length > 0 && !selecting && (
        <div className="row-links">
          <CardsButton notify={notify} />
        </div>
      )}

      {selecting && (
        <div className="select-bar" role="toolbar" aria-label="פעולות על השחקנים שנבחרו">
          <span className="select-count" aria-live="polite">
            {picked.length === 1 ? 'נבחר אחד' : picked.length ? `נבחרו ${picked.length}` : 'בחרו שחקנים'}
          </span>
          <button type="button" className="btn btn-danger btn-small" disabled={!picked.length} onClick={() => setDeleting(picked)}>
            מחיקה
          </button>
          <button type="button" className="btn btn-quiet btn-small" onClick={stopSelecting}>
            ביטול
          </button>
        </div>
      )}

      {editing && (
        <PlayerSheet
          player={editing}
          nameTaken={nameTaken}
          fixedKeepers={fixedKeepers}
          onClose={() => setEditing(null)}
          onPhoto={(id, change) => {
            const cur = state.players.find((x) => x.id === id);
            if (cur) dispatch({ type: 'updatePlayer', player: withPhotoChange(cur, change) });
          }}
          onSave={(p) => {
            dispatch({ type: 'updatePlayer', player: p });
            notify('נשמר');
            setEditing(null);
          }}
          onDelete={(p) => {
            setEditing(null);
            setDeleting([p]);
          }}
        />
      )}
      {deleting && (
        <DeletePlayerSheet
          players={deleting}
          onCancel={() => {
            setDeleting(null);
            closeSwipeRows();
          }}
          onConfirm={() => {
            dispatch({ type: 'deletePlayers', ids: deleting.map((p) => p.id) });
            notify(deleting.length > 1 ? `${deleting.length} שחקנים נמחקו` : `${deleting[0].name} נמחק`);
            setDeleting(null);
            stopSelecting();
          }}
        />
      )}
      {arrived && <LateSheet arrived={arrived} onClose={() => setArrived(null)} />}
      {importing && <ImportSheet shared={importing === 'shared'} onClose={() => setImporting(false)} />}
    </section>
  );
}

function PlayerSheet({
  player,
  nameTaken,
  fixedKeepers,
  onClose,
  onPhoto,
  onSave,
  onDelete,
}: {
  player: Player;
  nameTaken: (n: string, exceptId?: string) => boolean;
  fixedKeepers: boolean;
  onClose: () => void;
  onPhoto: (id: string, change: PhotoChange) => void;
  onSave: (p: Player) => void;
  onDelete: (p: Player) => void;
}) {
  const [draft, setDraft] = useState<Player>(player);
  const [error, setError] = useState<string | null>(null);
  const voter = useVoterId();
  const { current } = useGroups();
  const { notify } = useUi();
  const playerVotes = usePlayerVotes().rows;
  const myVote = voter ? draft.levelVotes?.[voter] : undefined;
  // In a synced group the organizer's tap is their vote; the level follows levelFromVotes (v18).
  const setLevel = (v: number) => setDraft((d) => playerAtLevel(d, v, voter, playerVotes));
  // Players allowed to rate count too (v10); their votes aren't in the doc.
  const allVotes = mergePlayerVotes(draft.levelVotes, playerVotes, draft.id);
  const line = voter ? votesLine(allVotes, draft.attrs.overall) : '';
  // Level/cards rebuild the attributes; the detailed sliders fine-tune after that.
  const setProfile = (level: number, cards: CardId[]) => setDraft((d) => ({ ...d, cards, attrs: applyCards(level, cards) }));

  const save = (e: React.FormEvent) => {
    e.preventDefault();
    const n = draft.name.trim();
    if (!n) return setError('צריך שם');
    if (nameTaken(n, draft.id)) return setError('כבר יש שחקן בשם הזה');
    onSave({ ...draft, name: n });
  };

  return (
    <Sheet title={player.name} onClose={onClose}>
      <form className="player-form" onSubmit={save} noValidate>
        {current.synced && (
          <PhotoButton
            player={draft}
            groupId={current.id}
            score={cardScore(effectiveLevel(draft))}
            position={positionOf(draft)}
            notify={notify}
            onDone={(change) => {
              setDraft((d) => withPhotoChange(d, change));
              onPhoto(draft.id, change);
            }}
          />
        )}
        <label className="label" htmlFor="pf-name">
          שם
        </label>
        <input
          id="pf-name"
          className="input"
          value={draft.name}
          maxLength={MAX_NAME}
          autoComplete="off"
          aria-invalid={!!error}
          onChange={(e) => {
            setDraft({ ...draft, name: e.target.value });
            setError(null);
          }}
        />
        {error && <p className="field-error">{error}</p>}
        <span className="label">{voter ? 'הדירוג שלך' : 'רמה'}</span>
        <LevelPicker value={voter ? myVote ?? 0 : draft.attrs.overall} start={draft.attrs.overall} onChange={setLevel} label={voter ? 'הדירוג שלך' : 'רמה'} />
        {line && <p className="hint small votes-line">{line}</p>}
        {formText(draft.form) && (
          <p className="hint small form-line">
            כושר אחרון: <bdi dir="ltr">{formText(draft.form)}</bdi>
          </p>
        )}
        {voter && <p className="hint small">הדירוג שלך הוא קול אחד. הוא לא מוחק את של אחרים.</p>}
        <p className="hint small level-hint">{LEVEL_HINT}</p>
        {POSITIONS_LABEL}
        <PositionPicker
          canGK={draft.canGK}
          positions={draft.positions ?? []}
          fixedKeepers={fixedKeepers}
          onChange={(gk, ps) => setDraft((d) => withPositions(gk ? withNoGK({ ...d, canGK: true }, false) : { ...d, canGK: false }, ps))}
        />
        <div className="card-chips nogk-row">
          <button type="button" className={`card-chip ${draft.noGK ? 'on' : ''}`} aria-pressed={!!draft.noGK} onClick={() => setDraft((d) => withNoGK(d, !d.noGK))}>
            <span className="card-emoji" aria-hidden="true">
              🚫
            </span>
            לא בשער
          </button>
        </div>
        <MoreAboutPlayer
          attrs={draft.attrs}
          cards={draft.cards}
          open={player.cards.length > 0 || isTuned(player.attrs, player.cards)}
          detailedOpen={isTuned(player.attrs, player.cards)}
          onCards={(c) => setProfile(draft.attrs.overall, c)}
          onAttrs={(a) => setDraft((d) => ({ ...d, attrs: a }))}
        />
        <div className="stack">
          <button type="submit" className="btn btn-primary btn-block">
            שמירה
          </button>
          {draft.occasional && (
            <button
              type="button"
              className="btn btn-quiet btn-block"
              onClick={() => {
                const n = draft.name.trim();
                if (!n) return setError('צריך שם');
                if (nameTaken(n, draft.id)) return setError('כבר יש שחקן בשם הזה');
                onSave(makeRegular({ ...draft, name: n }));
              }}
            >
              להפוך לקבוע
            </button>
          )}
          <button type="button" className="btn btn-quiet danger btn-block" onClick={() => onDelete(player)}>
            מחיקה
          </button>
        </div>
      </form>
    </Sheet>
  );
}
