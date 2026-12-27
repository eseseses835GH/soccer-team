import { useEffect, useRef, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import type { ResultText } from './resultText';

export const RESULT_MS = 3000;

interface Moment {
  id: number;
  text: ResultText;
  colors: string[];
}

// One moment at a time, held outside the match screen (v46): the screen that ended the match may
// unmount or turn into something else right after (a route change, control moving to another
// phone, a provider reloading) and the result must still show. `ResultMomentHost` lives in App.
let current: Moment | null = null;
let seq = 0;
const subs = new Set<() => void>();
const emit = () => subs.forEach((f) => f());

/** Show the after-game moment for this result (replaces one still on screen). */
export function showResultMoment(text: ResultText, colors: string[]): void {
  current = { id: ++seq, text, colors };
  emit();
}

function closeMoment(id: number) {
  if (current?.id !== id) return;
  current = null;
  emit();
}

const subscribe = (f: () => void) => {
  subs.add(f);
  return () => {
    subs.delete(f);
  };
};

/** Renders the current moment (once, in App), on top of every screen. */
export function ResultMomentHost() {
  const m = useSyncExternalStore(subscribe, () => current);
  if (!m) return null;
  return createPortal(<ResultMoment key={m.id} text={m.text} colors={m.colors} onDone={() => closeMoment(m.id)} />, document.body);
}

/**
 * The after-game moment (v46): the result for three seconds (was two), over the next game's
 * screen. Tap anywhere to close it sooner. Reduced motion: it simply appears and goes.
 */
export function ResultMoment({ text, colors, onDone }: { text: ResultText; colors: string[]; onDone: () => void }) {
  const done = useRef(onDone);
  done.current = onDone;
  useEffect(() => {
    const id = window.setTimeout(() => done.current(), RESULT_MS);
    return () => window.clearTimeout(id);
  }, []);
  return (
    <div className="result-moment" role="status" style={{ '--team': colors[0] } as React.CSSProperties} onClick={() => done.current()}>
      <div className="result-card">
        <div className="result-dots" aria-hidden="true">
          {colors.map((c, i) => (
            <span key={i} style={{ background: c }} />
          ))}
        </div>
        <p className="result-title">{text.title}</p>
        <p className="result-score" dir="ltr">
          {text.score}
        </p>
        {text.sub && <p className="result-sub">{text.sub}</p>}
      </div>
    </div>
  );
}
