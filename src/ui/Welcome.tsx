import { loadJSON, saveJSON } from '../state/storage';
import { hasPendingJoin } from '../sync/SyncProvider';
import { useEffect, useState } from 'react';
import { BallMark } from './art';

/** Per phone: the first-visit splash was seen. */
const SEEN_KEY = 'kochot:welcomed';

/** First visit only: an empty roster, never seen, and not arriving through an invite. */
export function shouldWelcome(players: number, hash = location.hash): boolean {
  if (players > 0 || loadJSON<boolean>(SEEN_KEY)) return false;
  // The pending token is stored raw (not JSON): read it as is.
  if (hash.startsWith('#join') || hasPendingJoin()) return false;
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

/** Counts 0 → 96 after the names land (plain JS: Safari won't animate a CSS counter). */
function useCountUp(to: number, delay: number, ms: number) {
  const still = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
  const [n, setN] = useState(still ? to : 0);
  useEffect(() => {
    if (still) return;
    let raf = 0;
    const t0 = performance.now() + delay;
    const tick = (now: number) => {
      const p = Math.min(1, Math.max(0, (now - t0) / ms));
      setN(Math.round(to * (1 - (1 - p) ** 3)));
      if (p < 1) raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [to, delay, ms, still]);
  return n;
}

export function Welcome({ onStart, onTour, onClose }: { onStart: () => void; onTour: () => void; onClose: () => void }) {
  const score = useCountUp(96, 2400, 1100);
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
          <b className="hello-num">{score}</b>
          <small>מאוזן מאוד</small>
        </div>
      </div>
      <div className="hello-copy">
        <h1>
          קבוצות שוות.
          <br />
          בלי ויכוחים.
        </h1>
        <button type="button" className="hello-go" onClick={done(onTour)}>
          בוא נתחיל
        </button>
        <button type="button" className="hello-tour" onClick={done(onStart)}>
          דילוג
        </button>
      </div>
    </div>
  );
}
