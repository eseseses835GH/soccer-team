// The fast start (v39): paste the names → rate them one tap each → everyone ticked for tonight, home
// with "עושים כוחות" ready. From the welcome's "בואו נתחיל" and the empty roster's home screen.
import { useRef, useState } from 'react';
import { applyCards } from '../state/cards';
import { parseRoster } from '../state/io';
import { newId, type Player } from '../state/model';
import { startRound, type Round } from '../state/quickRate';
import { useGroups, useStore } from '../state/store';
import { nameKey, pickNames } from '../state/whatsapp';
import { useUi } from './App';
import { Sheet } from './components';
import { ImportSheet, QuickRate } from './ImportSheet';
import { usePlayerGate } from './useGate';

export const RATE_TITLE = 'בוא נדרג אותם';

/** Names from the box: a pasted WhatsApp chat / participants CSV, else one per line (levels kept). */
export function pastedPlayers(text: string, roster: string[]): { players: Player[]; leveled: string[] } {
  const picked = pickNames(text);
  if (!picked) {
    const r = parseRoster(text, roster);
    return { players: r.players, leveled: r.leveled };
  }
  const have = new Set(roster.map(nameKey));
  const players = picked.names
    .filter((n) => !have.has(nameKey(n.name)))
    .map(({ name }): Player => ({ id: newId(), name, attrs: applyCards(5, []), canGK: false, cards: [] }));
  return { players, leveled: [] };
}

/** What was typed, per group, while this page lives: closing the login sheet (or this one) keeps it. */
const drafts = new Map<string, string>();

export function StartSheet({ onClose }: { onClose: () => void }) {
  const { state, dispatch } = useStore();
  const { notify } = useUi();
  const groups = useGroups();
  const gate = usePlayerGate();
  const gid = groups.current.id;
  const [text, setTextState] = useState(() => drafts.get(gid) ?? '');
  const setText = (t: string) => {
    drafts.set(gid, t);
    setTextState(t);
  };
  const [step, setStep] = useState<'paste' | 'file' | Round>('paste');
  const before = useRef(new Set(state.players.map((p) => p.id)));
  const { players, leveled } = pastedPlayers(text, state.players.map((p) => p.name));
  const n = players.length;

  // However it ends (the last level, "סיום", ✕): everyone added is here tonight.
  const ended = useRef(false);
  const finish = () => {
    if (ended.current) return;
    ended.current = true;
    const now = groups.latest().app;
    const ids = now.players.filter((p) => !before.current.has(p.id)).map((p) => p.id);
    if (ids.length) {
      dispatch({ type: 'setPresent', ids: [...new Set([...now.presentIds, ...ids])], now: Date.now() });
      notify('כולם מסומנים להיום ✓');
      window.scrollTo({ top: 0 });
    }
    onClose();
  };

  const add = () => {
    const rate = players.filter((p) => !leveled.includes(p.id)).map((p) => p.id);
    gate(
      players,
      () => {
        drafts.delete(gid);
        // After a login the roster may have changed meanwhile.
        const taken = new Set(groups.latest().app.players.map((p) => nameKey(p.name)));
        const fresh = players.filter((p) => !taken.has(nameKey(p.name)));
        for (const p of fresh) dispatch({ type: 'addPlayer', player: p });
        const toRate = fresh.filter((p) => rate.includes(p.id)).map((p) => p.id);
        if (toRate.length) setStep(startRound(toRate));
        else finish();
      },
      // A login that reloads the page: ResumeAdd adds them, rates them and ticks them for tonight.
      { rate, tonight: true },
    );
  };

  if (step === 'file') return <ImportSheet onClose={finish} tonight />;
  if (step !== 'paste') return <QuickRate title={RATE_TITLE} round={step} onRound={setStep} onClose={finish} />;

  return (
    <Sheet title="מי משחק אצלכם?" onClose={onClose}>
      <div className="stack">
        <textarea
          className="input textarea"
          rows={8}
          placeholder="הדביקו את השמות — אחד בכל שורה, או רשימה מהווטסאפ"
          aria-label="השמות"
          value={text}
          onChange={(e) => setText(e.target.value)}
        />
        <button type="button" className="btn btn-primary btn-block" disabled={!n} onClick={add}>
          {n ? `הוספה (${n})` : 'הוספה'}
        </button>
      </div>
      <div className="row-links">
        <button
          type="button"
          className="text-btn"
          onClick={() => setStep('file')}
        >
          מקובץ וואטסאפ או מאנשי הקשר
        </button>
      </div>
    </Sheet>
  );
}
