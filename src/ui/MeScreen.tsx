// "הדף שלי" (DECISIONS → "My page (v17)"): who is logged in, my groups and who I am in each,
// my numbers from the history already on this phone, my last evenings, and logging out.
import { useEffect, useMemo, useState } from 'react';
import { loadGroupState, meKey, type GroupMeta } from '../state/groups';
import type { EveningRecord } from '../state/history';
import { addStats, EMPTY_STATS, initialOf, myPct, myStats, recentEvenings, type MyStats, type Profile } from '../state/me';
import { bibLook } from '../state/model';
import { effectiveLevel } from '../state/form';
import { isDemoGroup, localKV, useGroups, useStore } from '../state/store';
import { usePlayerGroup } from '../sync/PlayerGroupProvider';
import { cleanName, isPlayerGroup, loadPublic, MAX_PLAYER_NAME, publicKey } from '../sync/playerGroup';
import { playersApi } from '../sync/players';
import { SyncError } from '../sync/supabase';
import { useSync } from '../sync/SyncProvider';
import { useUi } from './App';
import { Sheet } from './components';
import { dateLabel } from './HistoryScreen';
import { Icon } from './icons';
import { Avatar as PlayerAvatar, PhotoButton, usePlayerPhoto } from '../photos/Avatar';
import { cardScore, withPhotoChange, type CardStyle, type PhotoChange } from '../photos/style';
import type { Position } from '../engine';
import { positionOf } from '../card/cardData';

/** The round picture (Google) or the first letter. */
export function Avatar({ profile, size = 30 }: { profile: Profile; size?: number }) {
  const [broken, setBroken] = useState(false);
  useEffect(() => setBroken(false), [profile.avatar]);
  const style = { inlineSize: size, blockSize: size, fontSize: size * 0.45 };
  return profile.avatar && !broken ? (
    <img className="avatar" src={profile.avatar} alt="" width={size} height={size} style={style} referrerPolicy="no-referrer" loading="lazy" decoding="async" onError={() => setBroken(true)} />
  ) : (
    <span className="avatar avatar-letter" style={style} aria-hidden="true">
      {initialOf(profile.name)}
    </span>
  );
}

/** My claimed player's photo; without one the Google picture, then the claimed name's first letter. */
function HeadAvatar({ profile, who, size = 64 }: { profile: Profile; who: { player: { id: string; name: string; photo?: string }; groupId: string } | null; size?: number }) {
  const url = usePlayerPhoto(who?.player ?? { id: '' }, who?.groupId);
  if (who && url) return <PlayerAvatar player={who.player} groupId={who.groupId} size={size} always />;
  return <Avatar profile={who ? { ...profile, name: who.player.name } : profile} size={size} />;
}

/** The top bar's "הדף שלי" button (v46): me as the open group knows me, like the page's top. */
export function MeButtonAvatar({ profile }: { profile: Profile }) {
  const groups = useGroups();
  const { state } = useStore();
  const pg = usePlayerGroup();
  const sync = useSync();
  const g = groups.current;
  let player: { id: string; name: string; photo?: string } | undefined;
  if (g.synced && isPlayerGroup(g)) {
    const id = pg.pub?.me.playerId;
    const p = id ? (pg.pub?.players.find((x) => x.id === id) ?? state.players.find((x) => x.id === id)) : undefined;
    if (p) player = { id: p.id, name: p.name, photo: p.photo };
  } else if (g.synced) {
    const id = loadOrgMe(g.id, sync.userId ?? '')?.playerId;
    const p = id ? state.players.find((x) => x.id === id) : undefined;
    if (p) player = { id: p.id, name: p.name, photo: p.photo };
  }
  return <HeadAvatar profile={profile} who={player ? { player, groupId: g.id } : null} size={30} />;
}

/** Who I am in an organizer group, as the server said last time (cached per login). */
interface OrgMe {
  user: string;
  playerId: string | null;
  taken: string[];
}
const loadOrgMe = (gid: string, user: string): OrgMe | null => {
  const v = localKV.get(meKey(gid)) as OrgMe | null;
  return v && v.user === user ? v : null;
};

interface Row {
  meta: GroupMeta;
  player: boolean;
  history: EveningRecord[];
  roster: { id: string; name: string; photo?: string; card?: CardStyle; positions?: Position[]; canGK?: boolean; score?: number }[];
  /** undefined = don't know yet (organizer group, not fetched). */
  playerId: string | null | undefined;
  taken: string[];
}

const plural = (n: number, one: string, many: string) => (n === 1 ? one : `${n} ${many}`);

export function MeScreen() {
  const sync = useSync();
  const groups = useGroups();
  const { state } = useStore();
  const pg = usePlayerGroup();
  const { go, notify } = useUi();
  const [orgMe, setOrgMe] = useState<Record<string, OrgMe | null>>({});
  const [claimFor, setClaimFor] = useState<Row | null>(null);
  const [nameFor, setNameFor] = useState<Row | null>(null);
  /** "היסטוריית משחקים" with more than one group: which group's history. */
  const [historyPick, setHistoryPick] = useState(false);
  /** Re-read the caches after a rename / switch here. */
  const [tick, setTick] = useState(0);
  const user = sync.userId ?? '';
  const synced = groups.index.groups.filter((g) => g.synced);

  // Organizer groups: who am I there (group_members_list → my row). Cached for offline.
  const orgIds = synced.filter((g) => !isPlayerGroup(g)).map((g) => g.id).join(',');
  useEffect(() => {
    if (!user || !orgIds) return;
    let off = false;
    void (async () => {
      const c = await sync.client().catch(() => null);
      if (!c || off) return;
      for (const gid of orgIds.split(',')) {
        const members = await playersApi(c).listMembers(gid).catch(() => null);
        if (!members || off) continue;
        const v: OrgMe = { user, playerId: members.find((m) => m.isMe)?.playerId ?? null, taken: members.filter((m) => !m.isMe && m.playerId).map((m) => m.playerId!) };
        localKV.set(meKey(gid), v);
        setOrgMe((x) => ({ ...x, [gid]: v }));
      }
    })();
    return () => {
      off = true;
    };
  }, [user, orgIds, sync.client, sync.selfClaims]);

  const rows = useMemo<Row[]>(
    () =>
      synced.map((meta) => {
        const open = meta.id === groups.current.id;
        const app = open ? state : loadGroupState(localKV, meta.id);
        const player = isPlayerGroup(meta);
        const pub = player ? (open && pg.pub ? pg.pub : loadPublic(localKV, meta.id)) : null;
        // The card score: players' phones only from the public copy, organizer phones from the level.
        const roster = app.players.map((p) => {
          const score = player ? pub?.players.find((x) => x.id === p.id)?.score : cardScore(effectiveLevel(p));
          return { id: p.id, name: p.name, photo: p.photo, card: p.card, positions: p.positions, canGK: p.canGK, ...(score !== undefined ? { score } : {}) };
        });
        if (player) return { meta, player, history: app.history, roster, playerId: pub?.me.playerId ?? null, taken: pub?.claimed ?? [] };
        const o = orgMe[meta.id] ?? loadOrgMe(meta.id, user);
        return { meta, player, history: app.history, roster, playerId: o ? o.playerId : undefined, taken: o?.taken ?? [] };
      }),
    [groups.index, groups.current.id, state, pg.pub, orgMe, user, tick], // eslint-disable-line react-hooks/exhaustive-deps
  );

  const profile = sync.profile;
  if (!profile) return null;

  const mine = rows.filter((r): r is Row & { playerId: string } => !!r.playerId);
  const stats = mine.map((r) => ({ r, s: myStats(r.history, r.playerId) })).filter((x) => x.s.evenings > 0);
  const total = stats.reduce((t, x) => addStats(t, x.s), EMPTY_STATS);
  const recent = recentEvenings(mine.map((r) => ({ groupId: r.meta.id, history: r.history, playerId: r.playerId })));
  const nameOf = (r: Row) => r.roster.find((p) => p.id === r.playerId)?.name;
  // The top shows me as the group knows me (v46): the open group's claimed player, else my first claim.
  const whoRow = mine.find((r) => r.meta.id === groups.current.id) ?? mine[0];
  const whoPlayer = whoRow?.roster.find((p) => p.id === whoRow.playerId);
  const who = whoRow && whoPlayer ? { player: whoPlayer, groupId: whoRow.meta.id } : null;

  const open = (gid: string, route: 'home' | 'evening' | 'claim' | 'history' = 'home', param = '') => {
    groups.switchTo(gid);
    go(route, param);
  };
  // Game history moved here from the home top bar: every group on this phone, the one open on home first.
  const all = groups.index.groups.filter((g) => !isDemoGroup(g.id));
  const historyGroups = [...all.filter((g) => g.id === groups.current.id), ...all.filter((g) => g.id !== groups.current.id)];
  const openHistory = () => (historyGroups.length > 1 ? setHistoryPick(true) : go('history'));

  return (
    <section className="me" aria-label="הדף שלי">
      <header className="me-head">
        <HeadAvatar profile={profile} who={who} />
        <div className="me-who">
          <h1 className="me-name">{who ? who.player.name : profile.name}</h1>
          {profile.email && (
            <p className="muted me-email">
              <bdi dir="ltr">{profile.email}</bdi>
            </p>
          )}
          <p className="muted small">מחובר עם {profile.google ? 'Google' : 'מייל'}</p>
        </div>
      </header>

      <ul className="ev-list me-links">
        <li>
          <button type="button" onClick={openHistory}>
            <span className="me-link-icon" aria-hidden="true">
              <Icon name="history" size={20} />
            </span>
            <span className="ev-row-text">
              <span className="name">היסטוריית משחקים</span>
            </span>
            <span className="ev-chev" aria-hidden="true">
              <Icon name="back" size={18} />
            </span>
          </button>
        </li>
      </ul>

      {rows.length > 0 && (
        <>
          <h2 className="ev-h2">הקבוצות שלי</h2>
          <ul className="ev-list me-groups">
            {rows.map((r) => {
              const me = nameOf(r);
              return (
                <li key={r.meta.id}>
                  <button type="button" onClick={() => open(r.meta.id)}>
                    <span className="ev-row-text">
                      <span className="name">{r.meta.name}</span>
                      <small className="muted">
                        {r.player ? 'שחקן' : 'מארגן'}
                      </small>
                    </span>
                    <span className="ev-chev" aria-hidden="true">
                      <Icon name="back" size={18} />
                    </span>
                  </button>
                  {me && (
                    <button type="button" className="text-btn me-claim" aria-label={`השם שלי בקבוצה: ${me}`} onClick={() => setNameFor(r)}>
                      אני: {me}
                    </button>
                  )}
                  {!me && r.playerId !== undefined && r.roster.length > 0 && (
                    <button type="button" className="text-btn me-claim" onClick={() => (r.player ? open(r.meta.id, 'claim') : setClaimFor(r))}>
                      עוד לא בחרת מי אתה
                    </button>
                  )}
                </li>
              );
            })}
          </ul>
        </>
      )}

      {stats.length > 0 && (
        <>
          <h2 className="ev-h2">הסטטיסטיקה שלי</h2>
          <table className="me-table">
            <thead>
              <tr>
                <th scope="col" />
                <th scope="col">ערבים</th>
                <th scope="col">משחקים</th>
                <th scope="col">ניצחונות</th>
                <th scope="col">שערים</th>
              </tr>
            </thead>
            <tbody>
              {stats.map(({ r, s }) => (
                <StatRow key={r.meta.id} label={r.meta.name} s={s} />
              ))}
              {stats.length > 1 && <StatRow label="סה״כ" s={total} total />}
            </tbody>
          </table>
        </>
      )}

      {recent.length > 0 && (
        <>
          <h2 className="ev-h2">ערבים אחרונים</h2>
          <ul className="ev-list">
            {recent.map(({ groupId, rec, stats: s }) => {
              const r = rows.find((x) => x.meta.id === groupId)!;
              const t = rec.teams.findIndex((x) => x.ids.includes(r.playerId!));
              return (
                <li key={`${groupId}:${rec.id}`}>
                  <button type="button" onClick={() => open(groupId, 'evening', rec.id)}>
                    <span className="ev-row-dot" style={{ background: t >= 0 ? bibLook(rec.teams[t].bib, t).color : 'var(--sunk)' }} aria-hidden="true" />
                    <span className="ev-row-text">
                      <span className="name">{dateLabel(rec.startedAt)}</span>
                      <small className="muted">
                        {rows.length > 1 && `${r.meta.name} · `}
                        {plural(s.played, 'משחק אחד', 'משחקים')} · {plural(s.won, 'ניצחון אחד', 'ניצחונות')}
                        {s.goals > 0 && ` · ${plural(s.goals, 'שער אחד', 'שערים')}`}
                      </small>
                    </span>
                    <span className="ev-chev" aria-hidden="true">
                      <Icon name="back" size={18} />
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        </>
      )}

      <div className="stack me-out">
        <button type="button" className="btn btn-quiet btn-block" onClick={() => void sync.signOut().then(() => go('home'))}>
          יציאה מהחשבון
        </button>
      </div>

      {nameFor && (
        <Sheet title="השם שלי בקבוצה" onClose={() => setNameFor(null)}>
          <MyName
            row={nameFor}
            notify={notify}
            onPhoto={(change) => {
              const pid = nameFor.playerId!;
              groups.setGroupState(nameFor.meta.id, (st) => ({
                ...st,
                players: st.players.map((p) => (p.id === pid ? withPhotoChange(p, change) : p)),
              }));
            }}
            onDone={(change) => {
              const gid = nameFor.meta.id;
              const old = nameFor.playerId!;
              const pid = change.kind === 'switch' ? change.playerId : old;
              // This phone's copies follow at once; the next sync / fetch brings the server's.
              groups.setGroupState(gid, (st) => ({
                ...st,
                players: st.players
                  .filter((p) => !(change.kind === 'switch' && change.removed && p.id === old))
                  .map((p) => (change.kind === 'rename' && p.id === old ? { ...p, name: change.name } : p)),
              }));
              if (nameFor.player) {
                const pub = loadPublic(localKV, gid);
                if (pub)
                  localKV.set(publicKey(gid), {
                    ...pub,
                    players: pub.players
                      .filter((p) => !(change.kind === 'switch' && change.removed && p.id === old))
                      .map((p) => (change.kind === 'rename' && p.id === old ? { ...p, name: change.name } : p)),
                    claimed: [...pub.claimed.filter((x) => x !== old), pid],
                    me: { ...pub.me, playerId: pid },
                  });
                if (gid === groups.current.id) pg.refresh();
              } else {
                const v: OrgMe = { user, playerId: pid, taken: nameFor.taken };
                localKV.set(meKey(gid), v);
                setOrgMe((x) => ({ ...x, [gid]: v }));
                if (gid === groups.current.id) sync.syncNow();
              }
              setTick((t) => t + 1);
              setNameFor(null);
            }}
          />
        </Sheet>
      )}

      {historyPick && (
        <Sheet title="היסטוריה של איזו קבוצה?" onClose={() => setHistoryPick(false)}>
          <ul className="ev-list history-pick" aria-label="קבוצות">
            {historyGroups.map((g) => {
              const n = (g.id === groups.current.id ? state : loadGroupState(localKV, g.id)).history.length;
              const here = g.id === groups.current.id;
              return (
                <li key={g.id}>
                  <button type="button" aria-current={here || undefined} className={here ? 'is-current' : undefined} onClick={() => open(g.id, 'history')}>
                    <span className="ev-row-text">
                      <span className="name">{g.name}</span>
                      <small className="muted">{n ? plural(n, 'ערב אחד', 'ערבים') : 'עוד אין ערבים'}</small>
                    </span>
                    {here && (
                      <span className="history-pick-tick" aria-hidden="true">
                        <Icon name="check" size={18} />
                      </span>
                    )}
                  </button>
                </li>
              );
            })}
          </ul>
        </Sheet>
      )}

      {claimFor && (
        <Sheet title="מי אתה?" onClose={() => setClaimFor(null)}>
          <OrgClaim
            row={claimFor}
            onDone={(playerId) => {
              const v: OrgMe = { user, playerId, taken: claimFor.taken };
              localKV.set(meKey(claimFor.meta.id), v);
              setOrgMe((x) => ({ ...x, [claimFor.meta.id]: v }));
              setClaimFor(null);
            }}
            notify={notify}
          />
        </Sheet>
      )}
    </section>
  );
}

function StatRow({ label, s, total = false }: { label: string; s: MyStats; total?: boolean }) {
  const pct = myPct(s);
  return (
    <tr className={total ? 'me-total' : undefined}>
      <th scope="row">{label}</th>
      <td>{s.evenings}</td>
      <td>{s.played}</td>
      <td>
        {s.won}
        {pct !== null && <small className="muted"> ({pct}%)</small>}
      </td>
      <td>{s.goals}</td>
    </tr>
  );
}

/** An organizer says which roster name is him (claim_player; organizers may claim too). */
function OrgClaim({ row, onDone, notify }: { row: Row; onDone: (playerId: string) => void; notify: (m: string) => void }) {
  const sync = useSync();
  const [busy, setBusy] = useState(false);
  const taken = new Set(row.taken);
  const list = [...row.roster].sort((a, b) => Number(taken.has(a.id)) - Number(taken.has(b.id)) || a.name.localeCompare(b.name, 'he'));
  const pick = async (id: string) => {
    if (busy) return;
    setBusy(true);
    try {
      await playersApi(await sync.client()).claimPlayer(row.meta.id, id);
      onDone(id);
    } catch (e) {
      const code = e instanceof SyncError ? e.code : 'other';
      notify(code === 'taken' ? 'השם הזה כבר תפוס' : code === 'offline' ? 'אין חיבור לאינטרנט' : 'משהו השתבש, נסו שוב');
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="claim-grid">
      {list.map((p) => (
        <button key={p.id} type="button" className="member chip" disabled={taken.has(p.id) || busy} onClick={() => void pick(p.id)}>
          <PlayerAvatar player={p} groupId={row.meta.id} size={32} always />
          {p.name}
        </button>
      ))}
    </div>
  );
}

type NameChange = { kind: 'rename'; name: string } | { kind: 'switch'; playerId: string; removed: boolean };

/** "השם שלי בקבוצה" (v21): rename my roster player, or say I'm another (unclaimed) name in the list. */
function MyName({ row, onDone, onPhoto, notify }: { row: Row; onDone: (c: NameChange) => void; onPhoto: (change: PhotoChange) => void; notify: (m: string) => void }) {
  const sync = useSync();
  const current = row.roster.find((p) => p.id === row.playerId)?.name ?? '';
  const [name, setName] = useState(current);
  const [others, setOthers] = useState(false);
  const [busy, setBusy] = useState(false);
  const taken = new Set(row.taken);
  const free = row.roster.filter((p) => p.id !== row.playerId && !taken.has(p.id)).sort((a, b) => a.name.localeCompare(b.name, 'he'));
  const run = async (f: (api: ReturnType<typeof playersApi>) => Promise<NameChange>) => {
    if (busy) return;
    setBusy(true);
    try {
      onDone(await f(playersApi(await sync.client())));
    } catch (e) {
      const code = e instanceof SyncError ? e.code : 'other';
      notify(code === 'name' ? 'השם כבר ברשימה' : code === 'taken' ? 'השם הזה כבר תפוס' : code === 'offline' ? 'אין חיבור לאינטרנט' : 'משהו השתבש, נסו שוב');
    } finally {
      setBusy(false);
    }
  };
  const save = (e: React.FormEvent) => {
    e.preventDefault();
    const n = cleanName(name);
    if (!n || n === current) return;
    void run(async (api) => {
      await api.renameMyPlayer(row.meta.id, n);
      return { kind: 'rename', name: n };
    });
  };
  const me = row.roster.find((p) => p.id === row.playerId);
  return (
    <div className="stack">
      {me && <PhotoButton player={me} groupId={row.meta.id} score={me.score} position={positionOf(me)} notify={notify} onDone={onPhoto} />}
      <form className="stack" onSubmit={save}>
        <input className="input input-big" aria-label="השם שלי" maxLength={MAX_PLAYER_NAME} value={name} onChange={(e) => setName(e.target.value)} />
        <button type="submit" className="btn btn-primary btn-block" disabled={busy || !cleanName(name) || cleanName(name) === current}>
          שמירה
        </button>
      </form>
      {free.length > 0 &&
        (others ? (
          <div className="claim-grid">
            {free.map((p) => (
              <button
                key={p.id}
                type="button"
                className="member chip"
                disabled={busy}
                onClick={() =>
                  void run(async (api) => ({ kind: 'switch', playerId: p.id, removed: await api.switchMyPlayer(row.meta.id, p.id) }))
                }
              >
                <PlayerAvatar player={p} groupId={row.meta.id} size={32} always />
                {p.name}
              </button>
            ))}
          </div>
        ) : (
          <button type="button" className="text-btn" onClick={() => setOthers(true)}>
            אני ברשימה בשם אחר
          </button>
        ))}
    </div>
  );
}
