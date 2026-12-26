import { useEffect, useRef } from 'react';
import type { ResultText } from './resultText';

export const RESULT_MS = 2000;

/**
 * The after-game moment (v46): the result for two seconds, over the next game's screen.
 * Tap anywhere to close it sooner. Reduced motion: it simply appears and goes.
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
