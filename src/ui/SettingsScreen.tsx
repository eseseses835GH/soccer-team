import { useEffect, useState } from 'react';
import { ATTR_KEYS, type Constraints } from '../engine';
import { ATTR_LABELS, GK_EVERY_OPTIONS, goalsEvery } from '../i18n';
import { ACCENTS, BIBS, teamLook, type BibId } from '../state/model';
import { useGroups, useStore } from '../state/store';
import { STATUS_TEXT, useSync } from '../sync/SyncProvider';
import { useUi } from './App';
import { RatingSlider, Segmented, Stepper, Toggle } from './components';
import { Icon } from './icons';
import { HelpLink } from './HelpScreen';
import { OrganizersSheet } from './OrganizersSheet';
import { SettingsFold } from './SettingsFold';

const RULE_LABEL = { apart: 'בקבוצות שונות', together: 'באותה קבוצה' } as const;

const THEME_NAMES = { light: 'בהיר', dark: 'כהה', auto: 'לפי הטלפון' } as const;

export function SettingsScreen({ focus }: { focus?: string }) {
  const { state, dispatch } = useStore();
  const { notify, go } = useUi();
  const [organizers, setOrganizers] = useState(false);
  // Opened from a help answer (#settings/<section>): scroll to that section.
  useEffect(() => {
    if (focus) document.getElementById(`set-${focus}`)?.scrollIntoView({ block: 'start' });
  }, [focus]);
  const { settings, constraints, players } = state;
  const [a, setA] = useState('');
  const [b, setB] = useState('');
  const sync = useSync();
  const { current } = useGroups();
  const set = (patch: Partial<typeof settings>) => dispatch({ type: 'setSettings', settings: { ...settings, ...patch } });

  const ruleCount = constraints.together.length + constraints.apart.length;
  const nameOf = (id: string) => players.find((p) => p.id === id)?.name ?? '?';
  const sorted = [...players].sort((x, y) => x.name.localeCompare(y.name, 'he'));

  const toggleBib = (id: BibId) => {
    const has = settings.bibs.includes(id);
    if (has && settings.bibs.length <= 2) return notify('צריך לפחות שני צבעים');
    set({ bibs: has ? settings.bibs.filter((x) => x !== id) : [...settings.bibs, id] });
  };

  const addPair = (kind: keyof Constraints) => {
    if (!a || !b || a === b) return;
    dispatch({ type: 'addConstraint', kind, pair: [a, b] });
    setA('');
    setB('');
  };

  return (
    <section className="settings" aria-label="הגדרות">
      <HelpLink />
      <div className="group" id="set-game">
        <h2>משחק</h2>
        {!settings.matchNoLimit && (
          <div className="field-row">
            <span>אורך משחק</span>
            <Stepper label="אורך משחק בדקות" value={settings.matchMinutes} min={1} max={60} onChange={(matchMinutes) => set({ matchMinutes })} suffix="דק׳" />
          </div>
        )}
        <Toggle label="בלי טיימר" checked={settings.matchNoLimit} onChange={(matchNoLimit) => set({ matchNoLimit })} />
        {!settings.matchNoLimit && (
          <>
            <div className="field-row">
              <span>תוספת זמן בתיקו</span>
              <Segmented
                label="תוספת זמן בתיקו"
                value={settings.drawExtraMinutes}
                onChange={(drawExtraMinutes) => set({ drawExtraMinutes })}
                options={[
                  { value: 0, label: 'בלי' },
                  { value: 1, label: '1' },
                  { value: 2, label: '2' },
                  { value: 3, label: '3' },
                  { value: 5, label: '5' },
                ]}
              />
            </div>
            <p className="hint">כשהזמן נגמר בתיקו: שריקה, והמשחק ממשיך בתוספת זמן (פעם אחת). אחרי זה, אם עדיין תיקו, מחליטים בפנדלים.</p>
          </>
        )}
        <p className="hint">צלילים:</p>
        <Segmented
          label="צלילים"
          value={settings.goalSound}
          onChange={(goalSound) => set({ goalSound })}
          options={[
            { value: 'on', label: 'פועל' },
            { value: 'off', label: 'כבוי' },
          ]}
        />
        <p className="hint small">שריקת שופט בפתיחה ובסיום, וצופר כשמבקיעים גול. אפשר להשתיק גם ממסך המשחק.</p>
      </div>


      <SettingsFold id="gk" title="שוערים" value={settings.gkMode === 'fixed' ? 'שוער קבוע' : `מתחלפים ${goalsEvery(settings.gkSwitchGoals)}`}>
        <Segmented
          label="שוערים"
          value={settings.gkMode}
          onChange={(gkMode) => set({ gkMode })}
          options={[
            { value: 'rotate', label: 'מתחלפים' },
            { value: 'fixed', label: 'שוער קבוע' },
          ]}
        />
        {settings.gkMode === 'rotate' ? (
          <Segmented label="מתחלפים כל" value={settings.gkSwitchGoals} onChange={(gkSwitchGoals) => set({ gkSwitchGoals })} options={GK_EVERY_OPTIONS} />
        ) : (
          <p className="hint">מסמנים בכרטיס השחקן 🧤 ״טוב בשער״, ואם יש מספיק, כל קבוצה מקבלת אחד כזה שעומד בשער כל המשחק.</p>
        )}
      </SettingsFold>

      <SettingsFold id="bibs" title="גופיות" value={settings.hasBibs ? `${settings.bibs.length} צבעים` : 'אין'}>
        <Toggle
          label="יש לכם גופיות?"
          hint={settings.hasBibs ? 'הקבוצות נקראות לפי צבע הגופיות.' : 'בלי גופיות הקבוצות נקראות לפי מספר, וכל אחת מקבלת צבע משלה במסך:'}
          checked={settings.hasBibs}
          onChange={(hasBibs) => set({ hasBibs })}
        />
        {settings.hasBibs ? (
          <>
            <p className="hint">מסמנים את הצבעים שיש לכם. הקבוצות מקבלות אותם לפי הסדר שסימנתם.</p>
            <div className="bibs">
              {BIBS.map((bib) => {
                const idx = settings.bibs.indexOf(bib.id);
                return (
                  <button
                    key={bib.id}
                    type="button"
                    className={`bib ${idx >= 0 ? 'on' : ''}`}
                    aria-pressed={idx >= 0}
                    onClick={() => toggleBib(bib.id)}
                    style={{ '--team': bib.color } as React.CSSProperties}
                  >
                    <span className="swatch" aria-hidden="true" />
                    {bib.name}
                    {idx >= 0 && <span className="order">{idx + 1}</span>}
                  </button>
                );
              })}
            </div>
          </>
        ) : (
          <p className="team-preview" aria-hidden="true">
            {[0, 1, 2].map((t) => (
              <span key={t} style={{ '--team': teamLook(settings, t).color } as React.CSSProperties}>
                <span className="dot" /> {teamLook(settings, t).name}
              </span>
            ))}
          </p>
        )}
      </SettingsFold>

      <SettingsFold id="rules" title="מי עם מי" value={ruleCount ? String(ruleCount) : 'אין'}>
        {players.length < 2 ? (
          <p className="muted">צריך לפחות שני שחקנים.</p>
        ) : (
          <div className="pair-form">
            <div className="row-2">
              <select className="input" aria-label="שחקן ראשון" value={a} onChange={(e) => setA(e.target.value)}>
                <option value="">שחקן…</option>
                {sorted.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
              <select className="input" aria-label="שחקן שני" value={b} onChange={(e) => setB(e.target.value)}>
                <option value="">שחקן…</option>
                {sorted
                  .filter((p) => p.id !== a)
                  .map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
              </select>
            </div>
            <div className="row-2">
              {(['apart', 'together'] as const).map((k) => (
                <button key={k} type="button" className="btn btn-quiet" disabled={!a || !b || a === b} onClick={() => addPair(k)}>
                  {RULE_LABEL[k]}
                </button>
              ))}
            </div>
          </div>
        )}
        {ruleCount > 0 && (
          <ul className="pairs">
            {(['apart', 'together'] as const).flatMap((k) =>
              constraints[k].map(([x, y], i) => (
                <li key={`${k}-${x}-${y}`}>
                  <span>
                    {nameOf(x)} ו{nameOf(y)} <span className={`rule-tag ${k}`}>{RULE_LABEL[k]}</span>
                  </span>
                  <button type="button" className="icon-btn" aria-label={`הסרת הכלל: ${nameOf(x)} ו${nameOf(y)}`} onClick={() => dispatch({ type: 'removeConstraint', kind: k, index: i })}>
                    <Icon name="close" size={18} />
                  </button>
                </li>
              )),
            )}
          </ul>
        )}
      </SettingsFold>


      <SettingsFold id="advanced" title="הנוסחה לחלוקה" value="כמה כל תכונה שוקלת">
        <p className="hint">כמה כל תכונה חשובה כשמשווים בין הקבוצות. 0 = להתעלם.</p>
        <div className="sliders">
          {ATTR_KEYS.map((k) => (
            <RatingSlider
              key={k}
              label={ATTR_LABELS[k]}
              min={0}
              max={5}
              step={0.5}
              value={settings.weights[k]}
              onChange={(v) => set({ weights: { ...settings.weights, [k]: v } })}
            />
          ))}
        </div>
        <RatingSlider label="סף ״מנהיג״" value={settings.leadershipThreshold} onChange={(leadershipThreshold) => set({ leadershipThreshold })} />
        <p className="hint small">כל קבוצה תקבל מנהיג (מנהיגות מהרמה הזו ומעלה), אם יש מספיק.</p>
        <button type="button" className="btn btn-quiet btn-block" onClick={() => dispatch({ type: 'resetWeights' })}>
          חזרה לברירת המחדל
        </button>
      </SettingsFold>



      <SettingsFold id="look" title="מראה" value={THEME_NAMES[settings.theme]}>
        <Segmented
          label="מצב תצוגה"
          value={settings.theme}
          onChange={(theme) => set({ theme })}
          options={[
            { value: 'light', label: 'בהיר' },
            { value: 'dark', label: 'כהה' },
            { value: 'auto', label: 'לפי הטלפון' },
          ]}
        />
        <p className="hint">צבע ראשי:</p>
        <div className="bibs" role="radiogroup" aria-label="צבע ראשי">
          {ACCENTS.map((c) => (
            <button
              key={c.id}
              type="button"
              role="radio"
              className={`bib ${settings.accent === c.id ? 'on' : ''}`}
              aria-checked={settings.accent === c.id}
              onClick={() => set({ accent: c.id })}
              style={{ '--team': c.swatch } as React.CSSProperties}
            >
              <span className="swatch" aria-hidden="true" />
              {c.name}
            </button>
          ))}
        </div>
        {/* A live sample of the chosen colour (it is already applied to :root, so plain var(--accent) follows it). */}
        <div className="look-preview" aria-hidden="true">
          <span className="btn btn-primary">עושים כוחות</span>
          <span className="look-tick" />
          <span className="look-score">
            <b>92</b>
            <span className="score-bar"><span style={{ inlineSize: '92%' }} /></span>
          </span>
        </div>
      </SettingsFold>

      {sync.configured && (
        <SettingsFold id="account" startOpen title="חשבון" value={sync.email ? 'מחוברים' : 'לא מחוברים'}>
          {sync.email ? (
            <>
              <p className="account-who">
                מחוברים בתור <bdi dir="ltr">{sync.email}</bdi>
              </p>
              <p className="hint">
                ״{current.name}״: {current.synced ? STATUS_TEXT[sync.status] : 'בטלפון הזה בלבד. אפשר לסנכרן אותה מתפריט הקבוצות (שם הקבוצה למעלה במסך הראשי).'}
              </p>
              <div className="stack">
                {current.synced && (
                  <button type="button" className="btn btn-quiet btn-block" onClick={() => setOrganizers(true)}>
                    מארגנים והזמנות
                  </button>
                )}
                <button type="button" className="btn btn-quiet btn-block" onClick={() => go('me')}>
                  לדף שלי
                </button>
              </div>
            </>
          ) : (
            <>
              <p className="hint">בלי חשבון: קבוצה אחת, בטלפון הזה בלבד.</p>
              <button type="button" className="btn btn-quiet btn-block" onClick={() => sync.openLogin('account')}>
                התחברות
              </button>
            </>
          )}
        </SettingsFold>
      )}
      {organizers && <OrganizersSheet onBack={() => setOrganizers(false)} onClose={() => setOrganizers(false)} />}
    </section>
  );
}
