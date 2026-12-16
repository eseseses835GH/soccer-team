import { useCallback } from 'react';
import { newId, type Player } from '../state/model';
import { localKV, useGroups } from '../state/store';
import { LIMIT_TEXT, gatePlayers } from '../sync/gate';
import { savePendingAdd, takePendingAdd, type PendingFlow } from '../sync/pendingAdd';
import { useSync } from '../sync/SyncProvider';
import { useUi } from './App';

/** This page load: its own pending add is finished by its in-memory continuation, not by ResumeAdd. */
export const PAGE = Math.random().toString(36).slice(2);

/**
 * Wrap an action that adds players: runs it now, or (logged out, past the free limit) opens the
 * login sheet and runs it once logged in. Returns true if it ran now.
 * `flow`: how the add goes on after a login that reloads the page (v39, sync/pendingAdd.ts) — the
 * players are kept on the phone and ResumeAdd finishes it. `false`: in memory only.
 */
export function usePlayerGate() {
  const sync = useSync();
  const groups = useGroups();
  const { notify } = useUi();
  return useCallback(
    (added: Player[], go: () => void, flow: PendingFlow | false = {}) => {
      const r = gatePlayers(sync.loggedOut, groups.latest().app.players, added);
      if (r === 'full') {
        notify(LIMIT_TEXT.players_limit);
        return false;
      }
      if (r === 'players') {
        const { gid, app } = groups.latest();
        const id = newId();
        const have = new Set(app.players.map((p) => p.id));
        const kept =
          flow !== false &&
          savePendingAdd(localKV, { ...flow, id, gid, page: PAGE, at: Date.now(), players: added.filter((p) => !have.has(p.id)) });
        // Only if it's still waiting: another tab (the email link) may have finished it already.
        sync.openLogin('players', kept ? () => void (takePendingAdd(localKV, id) && go()) : go);
        return false;
      }
      go();
      return true;
    },
    [sync, groups, notify],
  );
}
