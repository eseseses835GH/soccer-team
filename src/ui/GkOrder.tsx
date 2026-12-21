import { useEffect, useRef, useState } from 'react';
import { goalsEvery } from '../i18n';
import { rotation } from '../match/match';
import type { TeamLook } from '../state/model';
import { loadJSON, saveJSON } from '../state/storage';
import { Avatar } from '../photos/Avatar';
import { Sheet } from './components';
import { useUi } from './App';

/** Remembered per phone: the order was opened once, so new teams stop offering it. */
const SEEN_KEY = 'kochot:gk-order-seen';
/** Splits already offered it while this page lives (one offer per split). */
const offered = new Set<string>();

export interface GkTeam {
  look: TeamLook;
  /** The team in keeper order (everyone, incl. players marked "לא בשער"). */
  ids: string[];
  /** In goal now (only while a match is on). */
  keeper?: string | null;
}

/**
 * The keeper order never opens by itself (it hid the teams): new teams get a small note at the top
 * with "כן", until the order has been opened once on this phone. `key` = this split.
 */
export function useGkOrderSheet(enabled: boolean, key = ''): [boolean, (open: boolean) => void] {
  const [open, setOpenState] = useState(false);
  const { notify } = useUi();
  const setOpen = (v: boolean) => {
    if (v) saveJSON(SEEN_KEY, true);
    setOpenState(v);
  };
  const openRef = useRef(setOpen);
  openRef.current = setOpen;
  useEffect(() => {
    if (!enabled || offered.has(key) || loadJSON<boolean>(SEEN_KEY)) return;
    // Never over another sheet (the login after "עושים כוחות"): wait until the teams are in view.
    const id = window.setInterval(() => {
      if (document.querySelector('.sheet') || offered.has(key) || loadJSON<boolean>(SEEN_KEY)) return;
      window.clearInterval(id);
      offered.add(key);
      notify('🧤 רוצים לראות סדר שוערים?', { action: { label: 'כן', run: () => openRef.current(true) } });
    }, 600);
    return () => window.clearInterval(id);
  }, [enabled, key, notify]);
  return [open, setOpen];
}

export function GkOrderButton({ onClick }: { onClick: () => void }) {
  return (
    <p className="gk-order-row">
      <button type="button" className="btn btn-small btn-quiet gk-order-btn" onClick={onClick}>
        🧤 סדר שוערים
      </button>
    </p>
  );
}

interface Drag {
  t: number;
  id: string;
  x0: number;
  y0: number;
  dx: number;
  dy: number;
  over: string | null;
}

/** The row (same team, not the dragged one) under the finger. */
function rowAt(x: number, y: number, t: number, self: string): string | null {
  for (const el of document.elementsFromPoint(x, y)) {
    const row = el.closest<HTMLElement>('[data-gk-row]');
    if (row && row.dataset.gkRow !== self) return row.dataset.team === String(t) ? row.dataset.gkRow! : null;
  }
  return null;
}

/**
 * "סדר שוערים", floating in the middle: each team's turns in goal, 1, 2, 3… With `onSwap`, a player
 * is dragged by his handle onto another one of his team (they swap places), or tapped and then the
 * other one tapped (keyboard too). With `onOut`, the tapped player can be taken out of goal, and
 * put back from the "לא בשער" line.
 */
export function GkOrderSheet({
  teams,
  name,
  photo,
  every,
  noGK,
  onSwap,
  onOut,
  onClose,
}: {
  teams: GkTeam[];
  name: (id: string) => string;
  /** His photo version (round photos in cloud groups). */
  photo?: (id: string) => string | undefined;
  every: number;
  noGK: ReadonlySet<string>;
  onSwap?: (team: number, a: string, b: string) => void;
  /** "לא בשער" on (out of the rotation) or off. */
  onOut?: (id: string, out: boolean) => void;
  onClose: () => void;
}) {
  const [sel, setSel] = useState<{ t: number; id: string } | null>(null);
  const [drag, setDrag] = useState<Drag | null>(null);
  const edit = !!(onSwap || onOut);
  const tap = (t: number, id: string) => {
    if (!sel || sel.t !== t || sel.id === id || !onSwap) return setSel(sel?.id === id ? null : { t, id });
    onSwap(t, sel.id, id);
    setSel(null);
  };

  const grip = (t: number, id: string) =>
    onSwap && (
      <span
        className="gk-grip"
        aria-hidden="true"
        onPointerDown={(e) => {
          e.preventDefault();
          e.currentTarget.setPointerCapture?.(e.pointerId);
          setSel(null);
          setDrag({ t, id, x0: e.clientX, y0: e.clientY, dx: 0, dy: 0, over: null });
        }}
        onPointerMove={(e) => {
          if (drag?.id !== id) return;
          setDrag({ ...drag, dx: e.clientX - drag.x0, dy: e.clientY - drag.y0, over: rowAt(e.clientX, e.clientY, t, id) });
        }}
        onPointerUp={() => {
          if (drag?.id === id && drag.over) onSwap(t, id, drag.over);
          setDrag(null);
        }}
        onPointerCancel={() => setDrag(null)}
      >
        <svg width="12" height="18" viewBox="0 0 12 18" fill="currentColor">
          {[3, 9, 15].flatMap((y) => [3, 9].map((x) => <circle key={`${x}-${y}`} cx={x} cy={y} r="1.7" />))}
        </svg>
      </span>
    );

  return (
    <Sheet title="סדר שוערים" onClose={onClose} center>
      <p className="hint gk-every">מתחלפים {goalsEvery(every)}</p>
      <div className={`gk-teams ${teams.length > 2 ? 'many' : ''}`}>
        {teams.map((team, t) => {
          const order = rotation(team.ids, noGK);
          const out = team.ids.filter((id) => !order.includes(id));
          const picked = sel?.t === t ? sel.id : null;
          return (
            <section key={t} className="gk-team" style={{ '--team': team.look.color } as React.CSSProperties} aria-label={team.look.the}>
              <h3>
                <span className="dot" aria-hidden="true" /> {team.look.name}
              </h3>
              <ol>
                {order.map((id, i) => {
                  const on = picked === id;
                  const dragging = drag?.id === id;
                  const label = (
                    <>
                      <span className="slot">{i + 1}</span>
                      <Avatar player={{ id, name: name(id), photo: photo?.(id) }} size={24} />
                      <span className="name">{name(id)}</span>
                      {team.keeper === id && <span aria-label="בשער עכשיו">🧤</span>}
                    </>
                  );
                  return (
                    <li
                      key={id}
                      data-gk-row={id}
                      data-team={t}
                      className={dragging ? 'dragging' : drag?.over === id ? 'drop' : undefined}
                      style={dragging ? { transform: `translate(${drag.dx}px, ${drag.dy}px)` } : undefined}
                    >
                      {edit ? (
                        <button type="button" className={`member ${on ? 'sel' : ''}`} aria-pressed={on} onClick={() => tap(t, id)}>
                          {label}
                        </button>
                      ) : (
                        <span className="member">{label}</span>
                      )}
                      {grip(t, id)}
                    </li>
                  );
                })}
              </ol>
              {picked && onOut && order.length > 1 && (
                <button
                  type="button"
                  className="gk-out-btn"
                  aria-label={`להוציא את ${name(picked)} מהשער`}
                  onClick={() => {
                    onOut(picked, true);
                    setSel(null);
                  }}
                >
                  להוציא מהשער
                </button>
              )}
              {out.length > 0 && (
                <div className="gk-out">
                  <span className="label-out">לא בשער</span>
                  {out.map((id) =>
                    onOut ? (
                      <button key={id} type="button" className="gk-back" aria-label={`להחזיר את ${name(id)} לשער`} onClick={() => onOut(id, false)}>
                        {name(id)}
                        <span aria-hidden="true">↩</span>
                      </button>
                    ) : (
                      <span key={id} className="gk-back">
                        {name(id)}
                      </span>
                    ),
                  )}
                </div>
              )}
            </section>
          );
        })}
      </div>
      {onSwap && <p className="hint small center gk-help">{sel ? 'עם מי להחליף?' : 'להחלפה: גוררים או נוגעים בשניים'}</p>}
    </Sheet>
  );
}
