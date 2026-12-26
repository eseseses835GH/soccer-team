// The tour (v39), drawn over the real screens: each step opens its screen, the screen dims, the thing
// being explained stays lit inside a dashed outline, and a handwritten note with an arrow points at it.
// A step with no target is a note in the middle. Loaded only when a tour starts (with its font).
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { findTargets, holeBox, placeNote, type Box, type TourRoute, type TourStep } from './onboarding';

export type TourEnd = 'done' | 'skip' | 'away';

const reducedMotion = () => !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** In the sticky top bar or the fixed bottom dock: scrolling won't move it. */
function pinned(el: HTMLElement): boolean {
  for (let n: HTMLElement | null = el; n && n !== document.body; n = n.parentElement) {
    const p = getComputedStyle(n).position;
    if (p === 'fixed' || p === 'sticky') return true;
  }
  return false;
}

/** Bring the targets to the middle of the screen (a tall one: its top under the top bar). Returns: it scrolled. */
function bringIntoView(els: HTMLElement[]): boolean {
  const free = els.filter((e) => !pinned(e));
  if (!free.length) return false;
  const rs = free.map((e) => e.getBoundingClientRect());
  const top = Math.min(...rs.map((r) => r.top));
  const bottom = Math.max(...rs.map((r) => r.bottom));
  const vh = window.innerHeight;
  if (top >= 70 && bottom <= vh - 170) return false;
  const h = bottom - top;
  const to = window.scrollY + top - (h > vh * 0.45 ? 80 : (vh - h) / 2);
  window.scrollTo({ top: Math.max(0, to), behavior: reducedMotion() ? 'auto' : 'smooth' });
  return true;
}

export default function Tour({
  steps,
  show,
  prepare,
  onEnd,
}: {
  steps: TourStep[];
  /** Open a screen (no history entry). */
  show: (r: TourRoute) => void;
  /** Make what the step needs exist first (the demo's teams / match). */
  prepare?: (needs: NonNullable<TourStep['needs']>) => Promise<void>;
  onEnd: (how: TourEnd) => void;
}) {
  const [i, setI] = useState(0);
  const [box, setBox] = useState<Box | null>(null);
  const [placed, setPlaced] = useState(false);
  const [size, setSize] = useState(() => ({ w: window.innerWidth, h: window.innerHeight }));
  const [ready, setReady] = useState(false);
  const card = useRef<HTMLDivElement>(null);
  const nextRef = useRef<HTMLButtonElement>(null);
  const [cardH, setCardH] = useState(0);
  const dir = useRef(1);
  const targets = useRef<HTMLElement[] | null>(null);
  const live = useRef({ show, prepare, onEnd });
  live.current = { show, prepare, onEnd };
  const st = steps[i];
  const last = i === steps.length - 1;

  const measure = () => {
    setSize({ w: window.innerWidth, h: window.innerHeight });
    const els = targets.current;
    setBox(els ? holeBox(els.map((e) => e.getBoundingClientRect()), window.innerWidth, window.innerHeight) : null);
  };

  // Open the step's screen, find and bring in its target, then measure it.
  useLayoutEffect(() => {
    let off = false;
    setPlaced(false);
    setReady(false);
    targets.current = null;
    const t0 = Date.now();
    let t = 0;
    void (async () => {
      if (st.needs) await live.current.prepare?.(st.needs);
      if (off) return;
      live.current.show(st.route);
      let els: HTMLElement[] | null = null;
      if (st.sel) {
        for (let k = 0; k < 15 && !off; k++) {
          await wait(k ? 100 : 60);
          els = findTargets(st.sel);
          if (els) break;
        }
        if (off) return;
        if (!els) {
          // Not on this screen after all: on to the next one (or back).
          const n = i + dir.current;
          if (n >= 0 && n < steps.length) setI(n);
          else live.current.onEnd(n < 0 ? 'skip' : 'done');
          return;
        }
        if (bringIntoView(els)) await wait(reducedMotion() ? 30 : 450);
        if (off) return;
      }
      targets.current = els;
      measure();
      setPlaced(true);
      // A double tap on "הבנתי" mustn't skip this note too: taps in the first 250 ms after the last
      // one are ignored. Nothing shows it: the button always looks ready.
      t = window.setTimeout(() => setReady(true), Math.max(0, 250 - (Date.now() - t0)));
    })();
    return () => {
      off = true;
      clearTimeout(t);
    };
  }, [i]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    let raf = 0;
    const on = () => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(measure);
    };
    window.addEventListener('resize', on);
    window.addEventListener('scroll', on, true);
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener('resize', on);
      window.removeEventListener('scroll', on, true);
    };
  }, []);

  // The note's real height, so it fits any screen (small phones included).
  useLayoutEffect(() => {
    const h = card.current?.offsetHeight ?? 0;
    if (h !== cardH) setCardH(h);
  });

  useEffect(() => {
    if (placed) nextRef.current?.focus({ preventScroll: true });
  }, [placed, i]);

  // Escape skips; Tab stays in the note; the phone's back button leaves the tour where it lands.
  useEffect(() => {
    const prev = document.activeElement as HTMLElement | null;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') live.current.onEnd('skip');
      if (e.key === 'Tab') {
        const bs = Array.from(card.current?.querySelectorAll<HTMLButtonElement>('button') ?? []);
        if (!bs.length) return;
        e.preventDefault();
        const at = bs.indexOf(document.activeElement as HTMLButtonElement);
        bs[(at + (e.shiftKey ? -1 : 1) + bs.length) % bs.length].focus();
      }
    };
    const onPop = () => live.current.onEnd('away');
    document.addEventListener('keydown', onKey);
    window.addEventListener('popstate', onPop);
    return () => {
      document.removeEventListener('keydown', onKey);
      window.removeEventListener('popstate', onPop);
      prev?.focus?.({ preventScroll: true });
    };
  }, []);

  const go = (d: number) => {
    dir.current = d;
    setI(i + d);
  };
  const next = () => {
    if (!ready) return;
    if (last) onEnd('done');
    else go(1);
  };

  const hole = placed ? box : null;
  const note = placeNote(hole, size.w, size.h, cardH);
  const radius = hole ? Math.min(16, hole.h / 2) : 0;

  return (
    <div className="coach" role="dialog" aria-modal="true" aria-label={`סיור · ${i + 1} מתוך ${steps.length}`} aria-describedby="coach-note">
      <svg className="coach-dim" width={size.w} height={size.h} aria-hidden="true">
        <defs>
          <mask id="coach-hole">
            <rect width="100%" height="100%" fill="white" />
            {hole && <rect x={hole.x} y={hole.y} width={hole.w} height={hole.h} rx={radius} fill="black" />}
          </mask>
          <marker id="coach-head" viewBox="0 0 10 10" refX="6" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
            <path d="M1 1 L7 5 L1 9" fill="none" style={{ stroke: 'var(--coach)' }} strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
          </marker>
        </defs>
        <rect width="100%" height="100%" mask="url(#coach-hole)" className="coach-shade" />
        {hole && <rect key={i} className="coach-ring" x={hole.x} y={hole.y} width={hole.w} height={hole.h} rx={radius} />}
        {hole && note.arrow && <path key={`a${i}`} className="coach-arrow" d={note.arrow} markerEnd="url(#coach-head)" />}
      </svg>
      <div key={`n${i}`} ref={card} className="coach-box" style={{ top: note.top, visibility: placed && cardH ? undefined : 'hidden' }}>
        {i > 0 && (
          <div className="coach-top">
            <button type="button" className="coach-skip" onClick={() => onEnd('skip')}>
              דלג על הסיור
            </button>
          </div>
        )}
        <p id="coach-note" className="coach-note">
          {st.text}
        </p>
        <div className="coach-bar">
          {/* First step: skip sits here; after that this spot goes back a step, and skip moves to the top. */}
          {i === 0 ? (
            <button type="button" className="coach-skip" onClick={() => onEnd('skip')}>
              דלג
            </button>
          ) : (
            <button type="button" className="coach-back" onClick={() => go(-1)}>
              חזרה
            </button>
          )}
          <span className="coach-dots" aria-hidden="true">
            {steps.map((_, k) => (
              <i key={k} className={k === i ? 'on' : ''} />
            ))}
          </span>
          <button ref={nextRef} type="button" className="coach-next" data-ready={ready || undefined} onClick={next}>
            {last ? 'יאללה, מתחילים' : 'הבנתי'}
          </button>
        </div>
      </div>
    </div>
  );
}
