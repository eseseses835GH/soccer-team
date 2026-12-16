// A player running the match from his phone: React side of sync/runner.ts.
// DECISIONS → "Match runner handoff — player side (v12)".
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { addEvening, type EveningRecord } from '../state/history';
import type { AppState } from '../state/model';
import type { Action } from '../state/reducer';
import { localKV, useGroups } from '../state/store';
import { liveApi } from './live';
import { usePlayerGroup } from './PlayerGroupProvider';
import { createRunner, type Runner } from './runner';
import type { SyncError } from './supabase';
import { useSync } from './SyncProvider';
import { onBeforeReload } from './beforeReload';

interface RunnerCtx {
  /** The evening this phone runs (null = it only watches). */
  app: AppState | null;
  dispatch(action: Action): void;
  take(): Promise<SyncError['code'] | null>;
  release(): Promise<SyncError['code'] | null>;
  /** v20: run a new evening (teams from the split-teams function) from this phone. */
  startNew(app: AppState): void;
  /** v20: end the evening; its record goes into the group's history (null = nothing played). */
  end(): Promise<{ error: SyncError['code'] | null; record: EveningRecord | null }>;
  /** "שאפל": save what was played and run tonight's next teams (from the split-teams function). */
  shuffle(action: Extract<Action, { type: 'shuffle' }>): Promise<{ error: SyncError['code'] | null; record: EveningRecord | null }>;
  /** The last time control went to someone else (for the toast). */
  lost: { name: string; at: number } | null;
}

const none = async () => 'other' as const;
const noEnd = async () => ({ error: 'other' as const, record: null });
const Ctx = createContext<RunnerCtx>({ app: null, dispatch: () => {}, take: none, release: none, startNew: () => {}, end: noEnd, shuffle: noEnd, lost: null });

export function RunnerProvider({ children }: { children: ReactNode }) {
  const groups = useGroups();
  const sync = useSync();
  const pg = usePlayerGroup();
  const groupsRef = useRef(groups);
  groupsRef.current = groups;
  const gid = groups.current.id;
  const me = sync.userId;
  const [app, setApp] = useState<AppState | null>(null);
  const [lost, setLost] = useState<RunnerCtx['lost']>(null);
  const runner = useRef<Runner | null>(null);
  const liveRef = useRef(pg.live);
  liveRef.current = pg.live;

  useEffect(() => {
    if (!pg.active || !me) return;
    const lapi = async () => liveApi(await sync.client());
    const r = createRunner({
      gid,
      me,
      kv: localKV,
      api: {
        get: async (g) => (await lapi()).get(g),
        set: async (g, live, rev) => (await lapi()).set(g, live, rev),
        takeControl: async (g) => (await lapi()).takeControl(g),
        releaseControl: async (g) => (await lapi()).releaseControl(g),
        end: async (g, record, rev) => (await lapi()).endEvening(g, record, rev),
      },
      base: () => groupsRef.current.latest().app,
      onChange: setApp,
      onLost: (name) => setLost({ name, at: Date.now() }),
    });
    runner.current = r;
    setApp(r.state());
    r.seen(liveRef.current);
    const online = () => void r.flush();
    window.addEventListener('online', online);
    const offReload = onBeforeReload(() => r.flush());
    return () => {
      offReload();
      window.removeEventListener('online', online);
      r.dispose();
      runner.current = null;
      setApp(null);
    };
  }, [pg.active, gid, me, sync.client]);

  useEffect(() => {
    runner.current?.seen(pg.live);
  }, [pg.live]);

  const dispatch = useCallback(
    (a: Action) => {
      const r = runner.current;
      const cur = r?.state();
      // The sound switch on the match screen is his own setting: keep it after he stops running.
      if (cur && a.type === 'setSettings' && a.settings.goalSound !== cur.settings.goalSound) {
        const goalSound = a.settings.goalSound;
        groupsRef.current.setGroupState(gid, (s) => ({ ...s, settings: { ...s.settings, goalSound } }));
      }
      r?.dispatch(a);
    },
    [gid],
  );
  const take = useCallback(() => runner.current?.take() ?? none(), []);
  const release = useCallback(() => runner.current?.release() ?? none(), []);
  const startNew = useCallback((a: AppState) => runner.current?.startNew(a), []);
  const end = useCallback(async () => {
    const res = await (runner.current?.end() ?? noEnd());
    // Show it at once in the history (the public copy brings the server's version right after).
    const rec = res.record;
    if (!res.error && rec) groupsRef.current.setGroupState(gid, (s) => ({ ...s, history: addEvening(s.history, rec) }));
    if (!res.error) pg.refresh();
    return res;
  }, [gid, pg]);

  const shuffle = useCallback(
    async (a: Extract<Action, { type: 'shuffle' }>) => {
      const res = await (runner.current?.shuffle(a) ?? noEnd());
      const rec = res.record;
      if (!res.error && rec) groupsRef.current.setGroupState(gid, (s) => ({ ...s, history: addEvening(s.history, rec) }));
      return res;
    },
    [gid],
  );

  const value = useMemo(() => ({ app, dispatch, take, release, startNew, end, shuffle, lost }), [app, dispatch, take, release, startNew, end, shuffle, lost]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export const useRunner = () => useContext(Ctx);
