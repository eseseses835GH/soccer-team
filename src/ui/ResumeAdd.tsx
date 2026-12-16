// Players that waited for a login which reloaded the page or opened in another tab (v39,
// sync/pendingAdd.ts): once logged in they're added here, and the add goes on as it would have
// (the quick rating, everyone ticked for tonight after the fast start).
import { useEffect, useRef, useState } from 'react';
import { restoreBackup } from '../state/io';
import { startRound, type Round } from '../state/quickRate';
import { localKV, useGroups, useStore } from '../state/store';
import { dropPendingAdd, freshPlayers, loadPendingAdd, takePendingAdd } from '../sync/pendingAdd';
import { useSync } from '../sync/SyncProvider';
import { useUi } from './App';
import { QuickRate, added } from './ImportSheet';
import { RATE_TITLE } from './StartSheet';
import { PAGE } from './useGate';

export function ResumeAdd() {
  const sync = useSync();
  const groups = useGroups();
  const { dispatch } = useStore();
  const { notify } = useUi();
  const [round, setRound] = useState<{ round: Round; title?: string } | null>(null);
  const tonight = useRef<string[] | null>(null);
  const loggedIn = !!sync.email;
  const gid = groups.current.id;

  const done = (ids: string[], tick: boolean) => {
    if (!ids.length) return;
    if (!tick) return notify(added(ids.length));
    const now = groups.latest().app;
    dispatch({ type: 'setPresent', ids: [...new Set([...now.presentIds, ...ids])], now: Date.now() });
    notify('כולם מסומנים להיום ✓');
    window.scrollTo({ top: 0 });
  };

  useEffect(() => {
    if (!loggedIn) return;
    const rec = loadPendingAdd(localKV);
    if (!rec || rec.page === PAGE) return;
    const meta = groups.latestIndex().groups.find((g) => g.id === rec.gid);
    if (!meta || meta.role === 'player') return dropPendingAdd(localKV, rec.id);
    if (groups.latest().gid !== rec.gid) return groups.switchTo(rec.gid); // back here once it's open
    if (!takePendingAdd(localKV, rec.id)) return;
    const now = groups.latest().app;
    let ids: string[];
    if (rec.backup) {
      const r = restoreBackup(now.players, now.constraints, rec.backup);
      const had = new Set(now.players.map((p) => p.id));
      dispatch({ type: 'importPlayers', players: r.players, constraints: r.constraints });
      if (rec.backup.history?.length) dispatch({ type: 'mergeHistory', records: rec.backup.history });
      ids = r.players.filter((p) => !had.has(p.id)).map((p) => p.id);
    } else {
      const fresh = freshPlayers(now.players, rec.players);
      for (const p of fresh) dispatch({ type: 'addPlayer', player: p, ...(rec.present ? { present: true } : {}) });
      ids = fresh.map((p) => p.id);
    }
    const toRate = (rec.rate ?? []).filter((id) => ids.includes(id));
    if (toRate.length) {
      tonight.current = rec.tonight ? ids : null;
      setRound({ round: startRound(toRate), title: rec.tonight ? RATE_TITLE : undefined });
    } else done(ids, !!rec.tonight);
  }, [loggedIn, gid]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!round) return null;
  const close = () => {
    const ids = tonight.current;
    tonight.current = null;
    setRound(null);
    if (ids) done(ids, true);
  };
  return <QuickRate title={round.title} round={round.round} onRound={(r) => setRound((x) => x && { ...x, round: r })} onClose={close} />;
}
