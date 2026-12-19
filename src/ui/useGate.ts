import { useCallback } from 'react';
import type { Player } from '../state/model';
import { useGroups } from '../state/store';
import { LIMIT_TEXT, gatePlayers } from '../sync/gate';
import { useUi } from './App';

/**
 * Wrap an action that adds players: runs it now, unless the group is full. Adding never needs a
 * login (v40: the login comes on "עושים כוחות"). Returns true if it ran.
 */
export function usePlayerGate() {
  const groups = useGroups();
  const { notify } = useUi();
  return useCallback(
    (added: Player[], go: () => void) => {
      if (gatePlayers(groups.latest().app.players, added) === 'full') {
        notify(LIMIT_TEXT.players_limit);
        return false;
      }
      go();
      return true;
    },
    [groups, notify],
  );
}
