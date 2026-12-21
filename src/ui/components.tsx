import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { ATTR_KEYS, type Attributes, type Position } from '../engine';
import { ATTR_LABELS, scoreLabel } from '../i18n';
import { STRENGTHS, WEAKNESSES, cardById, type Card, type CardId } from '../state/cards';
import { ALL_POSITIONS, positionEmojis, togglePosition } from '../state/positions';
import { Icon } from './icons';

/** Labelled slider with a visible value. */
export function RatingSlider({
  label,
  value,
  onChange,
  min = 1,
  max = 10,
  step = 1,
}: {
  label: string;
  value: number;
  onChange: (v: number) => void;
  min?: number;
  max?: number;
  step?: number;
}) {
  const id = useId();
  const pct = ((value - min) / (max - min)) * 100;
  return (
    <div className="slider">
      <label htmlFor={id}>{label}</label>
      <input
        id={id}
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        style={{ '--pct': `${pct}%` } as React.CSSProperties}
        onChange={(e) => onChange(Number(e.target.value))}
      />
      <output htmlFor={id}>{value}</output>
    </div>
  );
}

const LV_MIN = 1;
const LV_MAX = 10;
/** "8" / "8.5" (levels move in halves since v40). */
export const levelText = (v: number) => (Number.isInteger(v) ? String(v) : v.toFixed(1));
const reduced = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;

/**
 * The level wheel (v40): a snap-scrolling strip 1 … 10 in halves (`whole`: whole numbers only),
 * low on the left like a number line. The centered number is the value: swipe, drag, mouse wheel,
 * tap a number or the arrow keys. `value` 0 = none yet: it rests on `start`, dimmed, until touched.
 */
export function LevelPicker({
  value,
  onChange,
  label = 'רמה',
  whole = false,
  start = 5,
}: {
  value: number;
  onChange: (v: number) => void;
  label?: string;
  whole?: boolean;
  start?: number;
}) {
  const step = whole ? 1 : 0.5;
  const values = Array.from({ length: Math.round((LV_MAX - LV_MIN) / step) + 1 }, (_, i) => LV_MIN + i * step);
  const indexOf = (v: number) => Math.max(0, Math.min(values.length - 1, Math.round((v - LV_MIN) / step)));
  const shown = value >= LV_MIN ? value : start;
  const ref = useRef<HTMLDivElement>(null);
  const [cur, setCur] = useState(indexOf(shown));
  const [touched, setTouched] = useState(false);
  const live = useRef(cur);
  const synced = useRef(NaN);
  const emitted = useRef(value);
  const user = useRef(false);
  const target = useRef<number | null>(null);
  const settle = useRef(0);
  const change = useRef(onChange);
  change.current = onChange;

  const width = () => (ref.current?.querySelector<HTMLElement>('.lw-item')?.offsetWidth || 64);
  const emit = (i: number) => {
    const v = values[i];
    if (v === emitted.current) return;
    emitted.current = v;
    synced.current = v;
    change.current(v);
  };
  /** Size and fade by distance from the center; the centered one is the value. */
  const paint = () => {
    const el = ref.current;
    if (!el) return;
    const w = width();
    const pos = el.scrollLeft / w;
    el.querySelectorAll<HTMLElement>('.lw-item').forEach((item, i) => {
      const num = item.firstElementChild as HTMLElement;
      const d = Math.min(Math.abs(i - pos), 5);
      const half = item.classList.contains('half');
      const base = half ? 0.5 : 1;
      const s = d < 1 ? 2.1 - (2.1 - base) * d : base * (1 - 0.08 * (d - 1));
      num.style.transform = `scale(${s.toFixed(3)})`;
      num.style.opacity = (d < 1 ? 1 - 0.45 * d : Math.max(0.12, 0.55 - 0.13 * (d - 1))).toFixed(3);
    });
    const i = Math.max(0, Math.min(values.length - 1, Math.round(pos)));
    if (i !== live.current) {
      live.current = i;
      // On the way to a tapped / keyed number, that number is already the value.
      if (target.current === null) setCur(i);
      if (user.current) navigator.vibrate?.(4);
    }
    return i;
  };
  const go = (i: number, smooth = true) => {
    const el = ref.current;
    if (!el) return;
    i = Math.max(0, Math.min(values.length - 1, i));
    target.current = smooth ? i : null;
    setCur(i);
    el.scrollTo({ left: i * width(), behavior: smooth && !reduced() ? 'smooth' : 'auto' });
    if (user.current) {
      setTouched(true);
      emit(i);
    }
  };
  const onScroll = () => {
    const i = paint();
    if (i === undefined) return;
    if (user.current && target.current === null) {
      setTouched(true);
      emit(i);
    }
    clearTimeout(settle.current);
    settle.current = window.setTimeout(() => {
      target.current = null;
      setCur(live.current);
      if (user.current && !drag.current) emit(live.current);
    }, 140);
  };
  // A settle still pending must not reach the next player's sheet.
  useEffect(() => () => clearTimeout(settle.current), []);

  // Outside changes (another player, a vote coming in): jump there without animating.
  useLayoutEffect(() => {
    if (shown === synced.current) return;
    synced.current = shown;
    emitted.current = value;
    const el = ref.current;
    if (!el) return;
    const i = indexOf(shown);
    live.current = i;
    setCur(i);
    el.scrollLeft = i * width();
    paint();
  });

  // A mouse wheel turns the strip one notch at a time (vertical wheels too, not the page).
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    let acc = 0;
    const wheel = (e: WheelEvent) => {
      if (Math.abs(e.deltaX) > Math.abs(e.deltaY)) {
        user.current = true;
        return;
      }
      e.preventDefault();
      user.current = true;
      acc += e.deltaY;
      if (Math.abs(acc) < 30) return;
      const by = Math.sign(acc);
      acc = 0;
      go((target.current ?? live.current) + by);
    };
    el.addEventListener('wheel', wheel, { passive: false });
    return () => el.removeEventListener('wheel', wheel);
  });

  // Mouse drag (touch scrolls natively). A press without moving stays a tap on the number.
  const drag = useRef<{ x: number; left: number; moved: boolean } | null>(null);
  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    user.current = true;
    if (e.pointerType !== 'mouse' || e.button !== 0) return;
    drag.current = { x: e.clientX, left: e.currentTarget.scrollLeft, moved: false };
  };
  const onPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d) return;
    const dx = e.clientX - d.x;
    if (!d.moved && Math.abs(dx) < 5) return;
    if (!d.moved) {
      d.moved = true;
      e.currentTarget.setPointerCapture(e.pointerId);
      e.currentTarget.classList.add('dragging');
    }
    e.currentTarget.scrollLeft = d.left - dx;
  };
  const onPointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    drag.current = null;
    if (!d?.moved) return;
    e.currentTarget.classList.remove('dragging');
    go(Math.round(e.currentTarget.scrollLeft / width()));
    // The click that ends a drag is not a tap on a number.
    const stop = (c: Event) => c.stopPropagation();
    e.currentTarget.addEventListener('click', stop, { capture: true, once: true });
    setTimeout(() => ref.current?.removeEventListener('click', stop, { capture: true }), 0);
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    const by: Record<string, number> = { ArrowRight: 1, ArrowUp: 1, ArrowLeft: -1, ArrowDown: -1, PageUp: 1 / step, PageDown: -1 / step };
    let i: number | undefined;
    if (e.key in by) i = (target.current ?? live.current) + by[e.key];
    else if (e.key === 'Home') i = 0;
    else if (e.key === 'End') i = values.length - 1;
    if (i === undefined) return;
    e.preventDefault();
    user.current = true;
    go(i);
  };

  const v = values[cur];
  return (
    <div className={`lw ${value < LV_MIN && !touched ? 'unset' : ''}`}>
      <div
        ref={ref}
        className="lw-strip"
        dir="ltr"
        role="slider"
        tabIndex={0}
        aria-label={label}
        aria-orientation="horizontal"
        aria-valuemin={LV_MIN}
        aria-valuemax={LV_MAX}
        aria-valuenow={v}
        aria-valuetext={levelText(v)}
        onScroll={onScroll}
        onTouchStart={() => (user.current = true)}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        onKeyDown={onKeyDown}
      >
        <span className="lw-pad" aria-hidden="true" />
        {values.map((n, i) => (
          <span
            key={n}
            className={`lw-item ${Number.isInteger(n) ? '' : 'half'} ${i === cur ? 'on' : ''}`}
            data-v={n}
            aria-hidden="true"
            onClick={() => {
              user.current = true;
              go(i);
            }}
          >
            <b>{levelText(n)}</b>
          </span>
        ))}
        <span className="lw-pad" aria-hidden="true" />
      </div>
    </div>
  );
}

function CardGroup({ title, cards, value, onToggle }: { title: string; cards: Card[]; value: CardId[]; onToggle: (id: CardId) => void }) {
  return (
    <div className="card-group" role="group" aria-label={title}>
      <span className="card-group-title">{title}</span>
      <div className="card-chips">
        {cards.map((c) => {
          const on = value.includes(c.id);
          return (
            <button key={c.id} type="button" className={`card-chip ${on ? 'on' : ''}`} aria-pressed={on} title={c.blurb} onClick={() => onToggle(c.id)}>
              <span className="card-emoji" aria-hidden="true">
                {c.emoji}
              </span>
              {c.name}
            </button>
          );
        })}
      </div>
    </div>
  );
}

/** Two labelled rows of card chips (strengths, then weaknesses) and the blurbs of the picked ones. */
export function CardPicker({ value, onToggle }: { value: CardId[]; onToggle: (id: CardId) => void }) {
  const picked = value.map(cardById).filter((c): c is Card => !!c);
  return (
    <div className="card-picker">
      <CardGroup title="חוזקות" cards={STRENGTHS} value={value} onToggle={onToggle} />
      <CardGroup title="חולשות" cards={WEAKNESSES} value={value} onToggle={onToggle} />
      {picked.length > 0 && (
        <ul className="card-notes" aria-live="polite">
          {picked.map((c) => (
            <li key={c.id}>
              <span aria-hidden="true">{c.emoji}</span> <strong>{c.name}:</strong> {c.blurb}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/**
 * Card emojis next to a name. Screens that people can see over the organizer's
 * shoulder show strengths only; the players screen passes `all`.
 */
export function CardBadges({ cards, all = false }: { cards: CardId[]; all?: boolean }) {
  const shown = cards.map(cardById).filter((c): c is Card => !!c && (all || c.kind === 'strength'));
  if (!shown.length) return null;
  return (
    <span className="badges" aria-label={shown.map((c) => c.name).join(', ')}>
      {shown.map((c) => (
        <span key={c.id} aria-hidden="true" title={c.name}>
          {c.emoji}
        </span>
      ))}
    </span>
  );
}

/**
 * Where he's strong: 🧤 טוב בשער (stored as `canGK`) and the three field positions, any number of them.
 * `fixedKeepers` only changes what the keeper hint says.
 */
export function PositionPicker({
  canGK,
  positions,
  fixedKeepers,
  onChange,
}: {
  canGK: boolean;
  positions: Position[];
  fixedKeepers: boolean;
  onChange: (canGK: boolean, positions: Position[]) => void;
}) {
  return (
    <div className="pos-picker">
      <div className="card-chips" role="group" aria-label="איפה הוא חזק">
        {ALL_POSITIONS.map((x) => {
          const on = x.id === 'gk' ? canGK : positions.includes(x.id);
          return (
            <button
              key={x.id}
              type="button"
              className={`card-chip ${on ? 'on' : ''}`}
              aria-pressed={on}
              onClick={() => (x.id === 'gk' ? onChange(!canGK, positions) : onChange(canGK, togglePosition(positions, x.id)))}
            >
              <span className="card-emoji" aria-hidden="true">
                {x.emoji}
              </span>
              {x.name}
            </button>
          );
        })}
      </div>
      {canGK && <p className="hint small pos-hint">{fixedKeepers ? '🧤 במצב שוער קבוע, האפליקציה תדאג שבכל קבוצה יהיה אחד כזה (אם יש מספיק)' : '🧤 לא חייב לעמוד בשער. כשהשוערים מתחלפים כולם נכנסים בתורם.'}</p>}
    </div>
  );
}

/** Tiny, quiet position emojis next to a name. */
export function PositionBadges({ player }: { player: { canGK: boolean; positions?: Position[] } }) {
  const shown = positionEmojis(player);
  if (!shown.length) return null;
  return (
    <span className="pos-badges" aria-label={shown.map((x) => x.name).join(', ')}>
      {shown.map((x) => (
        <span key={x.id} aria-hidden="true" title={x.name}>
          {x.emoji}
        </span>
      ))}
    </span>
  );
}

/** One slider per attribute except the level. */
export function AttrSliders({ attrs, onChange }: { attrs: Attributes; onChange: (a: Attributes) => void }) {
  return (
    <div className="sliders">
      {ATTR_KEYS.filter((k) => k !== 'overall').map((k) => (
        <RatingSlider key={k} label={ATTR_LABELS[k]} value={attrs[k]} onChange={(v) => onChange({ ...attrs, [k]: v })} />
      ))}
    </div>
  );
}

export function Segmented<T extends string | number>({
  value,
  options,
  onChange,
  label,
}: {
  value: T;
  options: { value: T; label: ReactNode }[];
  onChange: (v: T) => void;
  label: string;
}) {
  return (
    <div className="segmented" role="radiogroup" aria-label={label}>
      {options.map((o) => (
        <button key={String(o.value)} type="button" role="radio" aria-checked={o.value === value} className={o.value === value ? 'on' : ''} onClick={() => onChange(o.value)}>
          {o.label}
        </button>
      ))}
    </div>
  );
}

export function Stepper({ value, min, max, onChange, label, suffix }: { value: number; min: number; max: number; onChange: (v: number) => void; label: string; suffix?: string }) {
  return (
    <div className="stepper" role="group" aria-label={label}>
      <button type="button" aria-label="יותר" disabled={value >= max} onClick={() => onChange(value + 1)}>
        +
      </button>
      <span aria-live="polite">
        {value}
        {suffix && <small> {suffix}</small>}
      </span>
      <button type="button" aria-label="פחות" disabled={value <= min} onClick={() => onChange(value - 1)}>
        −
      </button>
    </div>
  );
}

export function Toggle({ checked, onChange, label, hint }: { checked: boolean; onChange: (v: boolean) => void; label: string; hint?: string }) {
  return (
    <label className="toggle">
      <span className="toggle-text">
        {label}
        {hint && <small>{hint}</small>}
      </span>
      <input type="checkbox" role="switch" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      <span className="toggle-track" aria-hidden="true" />
    </label>
  );
}

/** Bottom sheet dialog. Escape and backdrop close it; focus moves inside on open. */
/** `center`: floats in the middle of the screen (a welcome or a question) instead of rising from the bottom. */
export function Sheet({ title, onClose, children, center = false }: { title: string; onClose: () => void; children: ReactNode; center?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    const prev = document.activeElement as HTMLElement | null;
    ref.current?.focus();
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && close.current();
    document.addEventListener('keydown', onKey);
    document.body.classList.add('no-scroll');
    return () => {
      document.removeEventListener('keydown', onKey);
      // Another sheet may still be open underneath (the login sheet over the import sheet).
      if (!document.querySelector('.sheet')) document.body.classList.remove('no-scroll');
      prev?.focus?.();
    };
  }, []);
  return (
    <div className={`sheet-backdrop${center ? ' center' : ''}`} onClick={onClose}>
      <div className={`sheet${center ? ' sheet-center' : ''}`} role="dialog" aria-modal="true" aria-labelledby={titleId} tabIndex={-1} ref={ref} onClick={(e) => e.stopPropagation()}>
        {!center && <div className="sheet-grip" aria-hidden="true" />}
        <div className="sheet-head">
          <h2 id={titleId}>{title}</h2>
          <button type="button" className="icon-btn" aria-label="סגירה" onClick={onClose}>
            <Icon name="close" size={20} />
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}

export function Empty({ icon, title, children }: { icon: ReactNode; title: string; children?: ReactNode }) {
  return (
    <div className="empty">
      <div className="empty-icon" aria-hidden="true">
        {icon}
      </div>
      <h2>{title}</h2>
      {children}
    </div>
  );
}

function usePrefersReducedMotion() {
  return typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
}

/** Big 0–100 balance score; counts up when `animateKey` changes. */
export function ScoreMeter({ score, animateKey, onHelp }: { score: number; animateKey?: string | number; onHelp?: () => void }) {
  const reduced = usePrefersReducedMotion();
  const [shown, setShown] = useState(score);
  const lastKey = useRef(animateKey);
  useEffect(() => {
    if (reduced || animateKey === undefined || lastKey.current === animateKey) {
      setShown(score);
      return;
    }
    lastKey.current = animateKey;
    let raf = 0;
    const t0 = performance.now();
    const from = 0;
    const tick = (t: number) => {
      const p = Math.min(1, (t - t0) / 800);
      setShown(Math.round(from + (score - from) * (1 - (1 - p) ** 3)));
      if (p < 1) raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [score, animateKey, reduced]);
  const tone = score >= 85 ? 'great' : score >= 70 ? 'good' : score >= 50 ? 'ok' : 'bad';
  return (
    <div className={`score tone-${tone}`} role="status" aria-label={`מדד איזון ${score} מתוך 100, ${scoreLabel(score)}`}>
      <div className="score-num" aria-hidden="true">
        {shown}
      </div>
      <div className="score-side" aria-hidden="true">
        <span className="score-label">{scoreLabel(score)}</span>
        <span className="score-of">מדד איזון · מתוך 100</span>
        <span className="score-bar">
          <span style={{ inlineSize: `${shown}%` }} />
        </span>
      </div>
      {onHelp && (
        <button type="button" className="score-help" aria-label="מה זה מדד האיזון?" onClick={onHelp}>
          <span aria-hidden="true">?</span>
        </button>
      )}
    </div>
  );
}

export interface NotifyOpts {
  /** One tap on the toast's button (an undo, an offer). */
  action?: { label: string; run: () => void };
  ms?: number;
}
export interface ToastMsg {
  text: string;
  action?: NotifyOpts['action'];
  n: number;
  at: number;
}

/** A small light note at the top, under the bar: never over the main buttons, never looks like one. */
export function Toast({ toast, onAction }: { toast: ToastMsg | null; onAction: () => void }) {
  // The last one stays rendered while it fades out, then the box is empty again.
  const [fading, setFading] = useState<ToastMsg | null>(null);
  useEffect(() => {
    if (toast) return setFading(toast);
    const id = window.setTimeout(() => setFading(null), 260);
    return () => window.clearTimeout(id);
  }, [toast]);
  const t = toast ?? fading;
  return (
    <div className={`toast ${toast ? 'show' : ''} ${t?.action ? 'has-action' : ''}`} role="status" aria-live="polite">
      {t && (
        <>
          <span className="toast-text">{t.text}</span>
          {t.action && (
            <button
              type="button"
              className="toast-action"
              tabIndex={toast ? 0 : -1}
              onClick={() => {
                onAction();
                t.action?.run();
              }}
            >
              {t.action.label}
            </button>
          )}
        </>
      )}
    </div>
  );
}

/** What a paste will add: one small chip per name, ✕ drops it. Nothing when the list is empty. */
export function NameChips<T extends { id: string; name: string }>({ players, onRemove, detail }: { players: T[]; onRemove: (p: T) => void; detail?: (p: T) => ReactNode }) {
  if (!players.length) return null;
  return (
    <ul className="name-chips" aria-label="מי ייכנס">
      {players.map((p) => (
        <li key={p.id} className="name-chip">
          <span className="name-chip-name">{p.name}</span>
          {detail?.(p)}
          <button type="button" className="name-chip-x" aria-label={`בלי ${p.name}`} onClick={() => onRemove(p)}>
            <Icon name="close" size={14} />
          </button>
        </li>
      ))}
    </ul>
  );
}
