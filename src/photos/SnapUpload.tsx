// Sends the quick rating's snapshots once the open group is in the cloud (organizer, logged in,
// online). Retried on the next change, when back online, and when the app comes back on screen.
import { useEffect, useState } from 'react';
import { useGroups, useStore } from '../state/store';
import { runsOrganizerSync } from '../sync/playerGroup';
import { useSync } from '../sync/SyncProvider';
import { useLocalPhotos } from './Avatar';
import { pendingSnaps, uploadSnaps } from './photos';

export function SnapUpload() {
  const { current } = useGroups();
  const { state } = useStore();
  const sync = useSync();
  const tick = useLocalPhotos();
  const [wake, setWake] = useState(0);
  const on = runsOrganizerSync(current) && !!sync.userId && sync.status === 'synced';
  useEffect(() => {
    if (!on || !Object.keys(pendingSnaps(current.id)).length) return;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
    void sync
      .client()
      .then((c) => uploadSnaps(current.id, state.players, c))
      .catch(() => null);
  }, [on, current.id, state.players, tick, wake, sync]);
  useEffect(() => {
    const again = () => document.visibilityState === 'visible' && setWake((n) => n + 1);
    window.addEventListener('online', again);
    document.addEventListener('visibilitychange', again);
    return () => {
      window.removeEventListener('online', again);
      document.removeEventListener('visibilitychange', again);
    };
  }, []);
  return null;
}
