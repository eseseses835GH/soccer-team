import { loadJSON, saveJSON } from '../state/storage';
import { PENDING_JOIN } from '../sync/SyncProvider';
import { PENDING_ADD } from '../sync/pendingAdd';
import { useEffect } from 'react';
import { BallMark } from './art';

/** Per phone: the first-visit splash was seen. */
const SEEN_KEY = 'kochot:welcomed';

/** First visit only: an empty roster, never seen, and not arriving through an invite. */
export function shouldWelcome(players: number, hash = location.hash): boolean {
  if (players > 0 || loadJSON<boolean>(SEEN_KEY)) return false;
  // …nor coming back from a login with names waiting to be added (ResumeAdd).
  if (hash.startsWith('#join') || loadJSON<string>(PENDING_JOIN) || loadJSON(PENDING_ADD)) return false;
  return true;
}

export function markWelcomed() {
  saveJSON(SEEN_KEY, true);
}

// The first-visit splash (v40): a pitch, ten names that fly into two even teams, the score pops.
// Shows what the app does in two seconds, one big button. Same look in light and dark (brand).
const NAMES = ['אבי', 'בני', 'גל', 'דני', 'הדר', 'יוסי', 'כפיר', 'ליאור', 'מתן', 'נועם'];
// Scattered start (x, y, turn) → its seat: even index = team A (right), odd = team B (left).
const SCATTER: [number, number, number][] = [
  [20, 40, -8], [170, 0, 6], [90, 110, 4], [176, 150, -5], [0, 200, 7],
  [150, 236, -6], [40, 270, 5], [176, 76, 8], [110, 30, -4], [10, 120, -7],
];

export function Welcome({ onStart, onTour, onClose }: { onStart: () => void; onTour: () => void; onClose: () => void }) {
  const done = (fn: () => void) => () => {
    markWelcomed();
    fn();
  };
  useEffect(() => {
    const key = (e: KeyboardEvent) => e.key === 'Escape' && done(onClose)();
    addEventListener('keydown', key);
    return () => removeEventListener('keydown', key);
  });
  return (
    <div className="hello" role="dialog" aria-modal="true" aria-label="ברוכים הבאים לכוחות">
      <div className="hello-brand">
        <BallMark size={26} />
        כוחות
      </div>
      <div className="hello-stage" aria-hidden="true">
        <div className="hello-team a" />
        <div className="hello-team b" />
        {NAMES.map((n, i) => {
          const [sx, sy, r] = SCATTER[i];
          const seat = Math.floor(i / 2);
          const ex = i % 2 === 0 ? 168 : 8;
          const ey = 20 + seat * 44;
          return (
            <span
              key={n}
              className={`hello-chip ${i % 2 === 0 ? 'a' : 'b'}`}
              style={{ '--sx': `${sx}px`, '--sy': `${sy}px`, '--r': `${r}deg`, '--ex': `${ex}px`, '--ey': `${ey}px`, '--d': `${0.5 + i * 0.07}s` } as React.CSSProperties}
            >
              {n}
            </span>
          );
        })}
        <div className="hello-score">
          <b className="hello-num" />
          <small>מאוזן מאוד</small>
        </div>
      </div>
      <div className="hello-copy">
        <h1>
          קבוצות שוות.
          <br />
          בלי ויכוחים.
        </h1>
        <button type="button" className="hello-go" onClick={done(onStart)}>
          בוא נתחיל
        </button>
        <button type="button" className="hello-tour" onClick={done(onTour)}>
          סיור קצר
        </button>
      </div>
    </div>
  );
}
