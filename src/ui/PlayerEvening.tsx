// A player starts an evening (DECISIONS → "Players start an evening (v20)"): who's here, players per
// team, teams from the server (split-teams; this phone never gets a level), one total per team, then
// he runs it like any runner. Same look as the organizer's main screen.
import { Avatar } from '../photos/Avatar';
import { useEffect, useState } from 'react';
import { keyOf, planFormat } from '../engine';
import { usePlayerGroup } from '../sync/PlayerGroupProvider';
import { useRunner } from '../sync/RunnerProvider';
import { resultFromSplit, splitApi, withRules, type SplitReply } from '../sync/splitRemote';
import { useSync } from '../sync/SyncProvider';
import { loadJSON, saveJSON } from '../state/storage';
import { localKV, useStore } from '../state/store';
import { clearDraft, loadDraft, saveDraft, type EveningDraft } from '../sync/eveningDraft';
import { useUi } from './App';
import { planSentence, SIZES } from './HomeScreen';
import { SwapTeams, useServerScore, type Sel } from './SwapTeams';
import { ScoreMeter } from './components';
import { GkOrderButton, GkOrderSheet, useGkOrderSheet } from './GkOrder';
import { reducer, type Action } from '../state/reducer';
import { teamMembers } from '../state/history';
import { noGKIds, teamLook, type GameResult } from '../state/model';
import { SyncError } from '../sync/supabase';
import { checkInList } from '../state/guests';
import { GuestSheet } from './GuestSheet';
import { GUEST_ERROR } from './LateSheet';
import { withEvening, type EveningRules } from '../state/evening';
import { EveningSheet } from './EveningSheet';
import { kickOff } from '../match/match';
import { playWhistle } from './sounds';

const pickKey = (gid: string) => `kochot:pick:${gid}`;

/** The server's teams, then his swaps on them (v39). */
type Teams = { reply: SplitReply; shown: number[][]; result: GameResult };
type DraftTeams = NonNullable<EveningDraft['teams']>;

/** A stored draft's teams: the server's split with his swaps (already checked by parseDraft) on top. */
function fromDraft(d: DraftTeams | null): Teams | null {
  if (!d) return null;
  const result = resultFromSplit(d.reply, Date.now());
  return { reply: d.reply, shown: d.shown, result: d.edited ? { ...result, ...d.edited } : result };
}

/** What the draft keeps: the edit only when it differs from the server's split (a re-roll replaces it). */
function toDraft(t: Teams | null): DraftTeams | null {
  if (!t) return null;
  const { playerIds, subIds, assignment, gkOrder } = t.result;
  const edited = { playerIds, subIds, assignment, gkOrder };
  const same = JSON.stringify(edited) === JSON.stringify({ playerIds: t.reply.playerIds, subIds: t.reply.subIds, assignment: t.reply.assignment, gkOrder: t.reply.gkOrder });
  return { reply: t.reply, shown: t.shown, ...(same ? {} : { edited }) };
}

export function NewEvening({ gid, onClose }: { gid: string; onClose(): void }) {
  const { state } = useStore();
  const pg = usePlayerGroup();
  const sync = useSync();
  const runner = useRunner();
  const { notify } = useUi();
  const saved = loadJSON<{ ids?: string[]; size?: number }>(pickKey(gid));
  const [present, setPresent] = useState<string[]>(() => (Array.isArray(saved?.ids) ? saved.ids.filter((id) => state.players.some((p) => p.id === id)) : []));
  const [size, setSize] = useState<number>(() => (SIZES.includes(saved?.size ?? 0) ? saved!.size! : 5));
  const [filter, setFilter] = useState('');
  const [busy, setBusy] = useState(false);
  // v39: teams (with his swaps) and tonight's rules survive a reload until "התחלת משחק" (PlayerHome opened the draft).
  const [draft] = useState(() => loadDraft(localKV, gid));
  const [teams, setTeams] = useState<Teams | null>(() => fromDraft(draft?.teams ?? null));
  const [guest, setGuest] = useState(false);
  // Tonight's match rules he changed (only those go to the server, on top of the group's).
  const [tonight, setTonight] = useState<Partial<EveningRules>>(draft?.tonight ?? {});
  useEffect(() => saveDraft(localKV, gid, { tonight, teams: toDraft(teams) }), [gid, tonight, teams]);
  const [rulesOpen, setRulesOpen] = useState(false);
  /** v39: tap-to-swap on the teams before "התחלת משחק"; the score comes from the server. */
  const [sel, setSel] = useState<Sel>(null);
  const score = useServerScore(gid, teams?.result ?? null);
  const [gkOpen, setGkOpen] = useGkOrderSheet(!!teams && withEvening(withRules(state.settings, teams.reply), tonight).gkMode === 'rotate', `e${gid}-${teams?.shown.length ?? 0}`);
  const keep = (ids: string[], s: number) => saveJSON(pickKey(gid), { ids, size: s });

  const set = new Set(present);
  const plan = planFormat(present.length, size);
  // Guests (v23) only when here tonight.
  const listed = checkInList(state.players, present);
  const sorted = [...listed].filter((p) => !filter.trim() || p.name.includes(filter.trim())).sort((a, b) => a.name.localeCompare(b.name, 'he'));
  const pick = (ids: string[]) => {
    setPresent(ids);
    keep(ids, size);
  };
  const addGuest = async (name: string, level: number, regular: boolean) => {
    const res = await pg.addGuest(name, level, regular);
    if ('error' in res) return GUEST_ERROR[res.error] ?? 'משהו השתבש, נסו שוב';
    pick([...present, res.id]);
    return null;
  };

  const split = async (again?: Teams) => {
    if (busy) return;
    setBusy(true);
    try {
      const reply = await splitApi(await sync.client()).split({
        groupId: gid,
        present,
        teamSize: size,
        ...(Object.keys(tonight).length ? { rules: tonight } : {}),
        ...(again ? { seed: again.reply.seed, shown: again.shown } : {}),
      });
      if (again && keyOf(reply.assignment) === keyOf(again.reply.assignment)) notify('אין חלוקה אחרת מאוזנת באותה מידה');
      else {
        setTeams({ reply, shown: [...(again?.shown ?? []), reply.assignment], result: resultFromSplit(reply, Date.now()) });
        setSel(null);
      }
    } catch (e) {
      const c = e instanceof SyncError ? e.code : 'other';
      notify(c === 'offline' ? 'אין חיבור לאינטרנט' : c === 'denied' ? 'כבר לא בקבוצה' : 'משהו השתבש, נסו שוב');
    } finally {
      setBusy(false);
    }
  };

  if (teams) {
    // His choices again on top of the reply's rules (the same values from an up-to-date function).
    const settings = withEvening(withRules(state.settings, teams.reply), tonight);
    const result = teams.result;
    const edit = (a: Action) => setTeams((t) => (t ? { ...t, result: reducer({ ...state, settings, result: t.result }, a).result ?? t.result } : t));
    const start = () => {
      const now = Date.now();
      // v46: the first match's clock starts with the tap (and the kick-off whistle).
      runner.startNew({ ...state, settings, presentIds: [...result.playerIds, ...result.subIds], result: { ...result, createdAt: now }, match: kickOff(result.numTeams, now), dayAt: now });
      playWhistle(settings.goalSound, 'start');
      clearDraft(localKV, gid);
      onClose();
    };
    return (
      <section className="player-home" aria-label="הקבוצות">
        {score !== null && <ScoreMeter score={score} />}
        <SwapTeams
          r={result}
          settings={settings}
          players={state.players}
          sel={sel}
          setSel={setSel}
          onSwap={(i, j) => edit({ type: 'swap', i, j })}
          onSwapSub={(subId, i) => edit({ type: 'swapSub', subId, i })}
          afterGrid={settings.gkMode === 'rotate' && <GkOrderButton onClick={() => setGkOpen(true)} />}
        />
        {gkOpen && settings.gkMode === 'rotate' && (
          <GkOrderSheet
            teams={Array.from({ length: result.numTeams }, (_, t) => ({ look: teamLook(settings, t), ids: teamMembers(result, t), keeper: null }))}
            name={(id) => state.players.find((p) => p.id === id)?.name ?? '?'}
            photo={(id) => state.players.find((p) => p.id === id)?.photo}
            every={settings.gkSwitchGoals}
            noGK={noGKIds(state.players, result)}
            onSwap={(team, a, b) => edit({ type: 'swapKeepers', team, a, b })}
            onClose={() => setGkOpen(false)}
          />
        )}
        <div className="dock">
          <button type="button" className="btn btn-hero btn-block" onClick={start}>
            יאללה, למשחק
          </button>
          <div className="row-2">
            <button type="button" className="btn btn-quiet" disabled={busy} onClick={() => void split(teams)}>
              הגרלה מחדש
            </button>
            <button type="button" className="btn btn-quiet" onClick={() => setTeams(null)}>
              חזרה
            </button>
          </div>
        </div>
      </section>
    );
  }

  return (
    <section className="home" aria-labelledby="new-h">
      <div className="hero">
        <h1 id="new-h">מי הגיע היום?</h1>
        <p className="hero-count" aria-live="polite">
          <strong>{present.length}</strong> מתוך {listed.length}
        </p>
      </div>

      <div className="size-row">
        <span className="label">כמה בקבוצה</span>
        <div className="size-pills" role="radiogroup" aria-label="כמה בקבוצה">
          {SIZES.map((s) => (
            <button
              key={s}
              type="button"
              role="radio"
              aria-checked={size === s}
              className={size === s ? 'on' : ''}
              onClick={() => {
                setSize(s);
                keep(present, s);
              }}
            >
              {s}
            </button>
          ))}
        </div>
      </div>

      <p className="list-foot">
        <button type="button" className="text-btn inline" onClick={() => setRulesOpen(true)}>
          הגדרות הערב
        </button>
      </p>
      {rulesOpen && <EveningSheet value={withEvening(state.settings, tonight)} onChange={(p) => setTonight((t) => ({ ...t, ...p }))} onClose={() => setRulesOpen(false)} />}

      <div className="quick-row">
        <button type="button" className="text-btn" onClick={() => pick(listed.map((p) => p.id))}>
          כולם
        </button>
        {present.length > 0 && (
          <button type="button" className="text-btn" onClick={() => pick([])}>
            ניקוי
          </button>
        )}
        {state.players.length > 12 && (
          <input className="search" placeholder="חיפוש" aria-label="חיפוש שחקן" value={filter} onChange={(e) => setFilter(e.target.value)} />
        )}
      </div>

      <ul className="attend">
        {sorted.map((p) => {
          const on = set.has(p.id);
          return (
            <li key={p.id}>
              <label className={on ? 'on' : ''}>
                <input type="checkbox" checked={on} onChange={() => pick(on ? present.filter((id) => id !== p.id) : [...present, p.id])} />
                <span className="tick" aria-hidden="true" />
                <Avatar player={p} size={32} />
                <span className="name">{p.name}</span>
              </label>
            </li>
          );
        })}
      </ul>
      <p className="list-foot">
        <button type="button" className="text-btn inline" onClick={() => setGuest(true)}>
          מישהו חדש
        </button>
      </p>
      {guest && <GuestSheet players={state.players} withLevel withKind onAdd={addGuest} onClose={() => setGuest(false)} />}

      <div className="cta-dock">
        <p className={`plan ${plan ? '' : 'warn'}`} aria-live="polite">
          {planSentence(present.length, plan, size)}
        </p>
        <button type="button" className="text-btn dock-secondary" onClick={onClose}>
          ביטול
        </button>
        <button type="button" className="btn btn-hero btn-block" disabled={!plan || busy} onClick={() => void split()}>
          {busy ? 'מערבבים…' : 'עושים כוחות'}
        </button>
      </div>
    </section>
  );
}
