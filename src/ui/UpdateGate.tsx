// A new version took over (main.tsx → 'kochot:update-ready'): one screen in the middle that nothing
// gets past until "רענון" (v39). Everything of tonight is on the phone and comes back after the reload
// (organizer state, the runner's evening, a player's teams before the start: sync/eveningDraft.ts).
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { flushBeforeReload } from '../sync/beforeReload';
import { KickArt } from './art';

export function UpdateGate() {
  const [ready, setReady] = useState(false);
  const [busy, setBusy] = useState(false);
  const btn = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const on = () => setReady(true);
    window.addEventListener('kochot:update-ready', on);
    return () => window.removeEventListener('kochot:update-ready', on);
  }, []);

  useEffect(() => {
    if (!ready) return;
    const root = document.getElementById('root');
    root?.setAttribute('inert', '');
    document.body.classList.add('no-scroll');
    btn.current?.focus();
    // No Escape, no shortcuts of the screens behind it, Tab stays on the button.
    const onKey = (e: KeyboardEvent) => {
      if (e.target === btn.current && (e.key === 'Enter' || e.key === ' ')) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      btn.current?.focus();
    };
    // Back doesn't leave it (the app's own route may change underneath; the gate stays).
    const onPop = () => history.pushState(null, '', location.href);
    history.pushState(null, '', location.href);
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('popstate', onPop);
    return () => {
      root?.removeAttribute('inert');
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('popstate', onPop);
    };
  }, [ready]);

  if (!ready) return null;
  const reload = async () => {
    if (busy) return;
    setBusy(true);
    await flushBeforeReload();
    location.reload();
  };
  return createPortal(
    <div className="update-gate">
      <div className="update-card" role="alertdialog" aria-modal="true" aria-labelledby="update-h">
        <KickArt />
        <h2 id="update-h">יש גרסה חדשה</h2>
        <button type="button" ref={btn} className="btn btn-hero btn-block" disabled={busy} onClick={() => void reload()}>
          רענון
        </button>
      </div>
    </div>,
    document.body,
  );
}
