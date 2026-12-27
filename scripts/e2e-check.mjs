// Functional smoke test of the main flows against `vite preview` (see README).
import { chromium } from '@playwright/test';
import { quietWelcome } from './no-welcome.mjs';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { createHash } from 'node:crypto';
import { GID, LEVELS, ME, ORG, ORG_GID, playerContext, SB_URL } from './player-mock.mjs';
import { liveServer, organizerRoutes, ORG_ME, groupState, playOnElsewhere, signInOrganizer } from './organizer-mock.mjs';
import { CLOUD_ME, cloudRoutes, cloudServer, endEveningOnServer, joinOnServer, loginInSheet } from './cloud-mock.mjs';

const base = process.env.BASE_URL ?? 'http://localhost:4173/';
const exe = process.env.CHROMIUM_PATH ?? '/opt/pw-browsers/chromium-1194/chrome-linux/chrome';
const browser = quietWelcome(await chromium.launch({ executablePath: exe }));
const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, permissions: ['clipboard-read', 'clipboard-write'] });
const page = await ctx.newPage();
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
const assert = (c, m) => {
  if (!c) errors.push(m);
};
/** The level wheel (v40): tap a number on the strip and wait until it is the value. */
async function pickLevel(scope, v) {
  const w = scope.locator('.lw-strip');
  await w.locator(`[data-v="${v}"]`).click();
  for (let i = 0; i < 40 && (await w.getAttribute('aria-valuenow')) !== String(v); i++) await new Promise((r) => setTimeout(r, 50));
  assert((await w.getAttribute('aria-valuenow')) === String(v), `level wheel: ${v} not picked (${await w.getAttribute('aria-valuenow')})`);
}
// The share picture: stub the share sheet, keep the file, check it's a 1080-wide PNG and save it to look at.
const shareOut = process.env.SHARE_OUT ?? `${tmpdir()}/kochot-share`;
async function sharePicture(pg, file) {
  await pg.evaluate(() => {
    window.__share = null;
    navigator.canShare = (d) => !!d?.files?.length;
    navigator.share = async (d) => {
      const f = d.files[0];
      const url = await new Promise((r) => {
        const fr = new FileReader();
        fr.onload = () => r(fr.result);
        fr.readAsDataURL(f);
      });
      const img = new Image();
      img.src = url;
      await img.decode();
      window.__share = { name: f.name, type: f.type, text: d.text, url, width: img.naturalWidth, height: img.naturalHeight };
    };
  });
  await pg.getByRole('button', { name: 'שיתוף', exact: true }).click();
  await pg.waitForFunction(() => window.__share, null, { timeout: 10000 });
  const sh = await pg.evaluate(() => window.__share);
  assert(sh.type === 'image/png' && sh.width === 1080 && sh.height > 400, `share picture: ${sh.type} ${sh.width}x${sh.height}`);
  assert(sh.text === 'הכוחות להערב ⚽', `share text with the picture: ${sh.text}`);
  mkdirSync(shareOut, { recursive: true });
  writeFileSync(`${shareOut}/${file}`, Buffer.from(sh.url.split(',')[1], 'base64'));
}
// v40: a logged-out organizer logs in on "עושים כוחות" (adding players never asks). Flows that aren't
// about the login: if the sheet opens, log in on a mocked Supabase (nothing reaches the real one). A
// phone with no mock yet keeps its group local (the upload can't reach the server), as these flows expect.
async function teamsLogin(pg) {
  const sheet = pg.getByRole('dialog', { name: 'התחברות' });
  await Promise.race([pg.locator('.team').first().waitFor({ timeout: 10000 }), sheet.waitFor({ timeout: 10000 })]).catch(() => {});
  if (!(await sheet.isVisible())) return;
  const c = pg.context();
  if (!pg.__cloud && !c.__cloud) {
    // The app's service worker is already running here (it took over on the first load), and a route
    // added after it started misses some of the page's requests: the login went to the real server
    // ~1 in 4 runs ("מייל או סיסמה שגויים", the sheet never closed). This page's requests skip it.
    pg.__cdp = await c.newCDPSession(pg);
    await pg.__cdp.send('Network.enable');
    await pg.__cdp.send('Network.setBypassServiceWorker', { bypass: true });
    await cloudRoutes(c, cloudServer());
    await c.route(/supabase\.co\/rest\/v1\/rpc\/create_group/, (r) => r.abort('internetdisconnected'));
  }
  await loginInSheet(pg);
}
const back = () => page.getByRole('button', { name: /^חזרה$/ }).click();
/** v46: the add form lives in a centered dialog opened by "הוספת שחקן". */
async function openAdd(pg) {
  if (!(await pg.locator('form.add').count())) await pg.getByRole('button', { name: 'הוספת שחקן' }).click();
  await pg.locator('form.add').waitFor();
}
async function closeAdd(pg) {
  if (await pg.locator('form.add').count()) await pg.keyboard.press('Escape');
  await pg.locator('form.add').waitFor({ state: 'detached' });
}
const teamSizes = () => page.locator('.team').evaluateAll((cs) => cs.map((c) => c.querySelectorAll('.member').length));
const teamOf = (name) =>
  page.locator('.team').evaluateAll((cs, n) => cs.findIndex((c) => [...c.querySelectorAll('.name')].some((x) => x.textContent === n)), name);

// Supabase is mocked for this phone: it logs in from the login sheet at step 3 (v13), then syncs.
const cloud = cloudServer();
await cloudRoutes(ctx, cloud);
await page.goto(base);

// 1. Quick add with level + positions + card (cards and sliders are folded under "עוד על השחקן"), duplicate rejected.
// (The empty home's "הוספת שחקנים" opens the paste sheet, v39; one by one is on the players screen.)
await page.getByRole('button', { name: 'הוספת שחקנים' }).click();
assert(await page.getByRole('dialog', { name: 'מי משחק אצלכם?' }).isVisible(), 'empty home: "הוספת שחקנים" opens the paste sheet');
{
  // v44: a real WhatsApp sign-up list — the title, empty slots and emoji are no players; "+1" is a guest;
  // the names show as chips and ✕ drops one.
  const ps = page.getByRole('dialog', { name: 'מי משחק אצלכם?' });
  await ps.getByLabel('השמות').fill('רשימה לשישי 20:00 ⚽\n1. אלי\n2. יוסי\n3. מוטי 👍\n4. גיא +1\n5.\n6.\n');
  const chips = async () => (await ps.locator('.name-chip-name').allTextContents()).join('|');
  assert((await chips()) === 'אלי|יוסי|מוטי|גיא|האורח של גיא', `paste: list chips (${await chips()})`);
  assert(await ps.getByRole('button', { name: 'הוספה (5)' }).isVisible(), 'paste: "הוספה (5)"');
  await ps.getByRole('button', { name: 'בלי מוטי' }).click();
  assert((await chips()) === 'אלי|יוסי|גיא|האורח של גיא' && (await ps.getByRole('button', { name: 'הוספה (4)' }).isVisible()), 'paste: ✕ drops a name');
  await ps.getByLabel('השמות').fill('[21/12/2026, 18:02] אלי: רשימה\n1. אלי\n2. יוסי\n3.\n[21/12/2026, 18:05] דני: אני בא');
  assert((await chips()) === 'אלי|יוסי|דני', `paste: copied messages use the list (${await chips()})`);
  await ps.getByLabel('השמות').fill('אלי, יוסי, רון');
  assert((await chips()) === 'אלי|יוסי|רון', 'paste: a one-line comma list is three names');
  await ps.getByLabel('השמות').fill('');
  await ps.getByRole('button', { name: 'סגירה' }).click();
}
await page.getByRole('button', { name: 'השחקנים' }).click();
// v46: no add form on the page, just a button; the dialog sits in the middle and closes by ✕ / outside / Esc.
assert(!(await page.locator('form.add').count()) && (await page.getByRole('button', { name: 'הוספת שחקן' }).isVisible()), 'players: "הוספת שחקן" instead of the form');
await openAdd(page);
{
  const addDlg = page.getByRole('dialog', { name: 'שחקן חדש' });
  const box = await addDlg.boundingBox();
  const vp = page.viewportSize();
  assert(Math.abs(box.y + box.height / 2 - vp.height / 2) < 40 && box.y > 8, `add dialog is centered (${JSON.stringify(box)})`);
  assert(await page.evaluate(() => document.activeElement?.id === 'add-name'), 'add dialog: the name field has focus');
  await addDlg.getByRole('button', { name: 'סגירה' }).click();
  assert(!(await page.locator('form.add').count()), 'add dialog: ✕ closes');
  await openAdd(page);
  await page.mouse.click(vp.width / 2, 12);
  assert(!(await page.locator('form.add').count()), 'add dialog: a tap outside closes');
  await openAdd(page);
  await page.keyboard.press('Escape');
  assert(!(await page.locator('form.add').count()), 'add dialog: Esc closes');
  await openAdd(page);
}
const more = page.locator('form.add details.more');
assert(!(await more.evaluate((d) => d.open)), '"more about the player" starts folded');
for (const [n, lvl, positions, cards] of [['אלון', '7', ['התקפה'], ['גורילה']], ['Ben', '4', ['טוב בשער', 'הגנה', 'קישור'], ['איטי', 'מפחד מהכדור']], ['גיא', '9', [], ['קוסם']]]) {
  await page.getByPlaceholder('איך קוראים לו?').fill(n);
  await pickLevel(page.locator('form.add'), lvl);
  for (const pos of positions) await page.getByRole('button', { name: pos, exact: true }).click();
  if (!(await more.evaluate((d) => d.open))) await page.getByText('עוד על השחקן').click();
  for (const card of cards) await page.getByRole('button', { name: card, exact: true }).click();
  if (n === 'Ben') {
    // Optional detailed rating in quick add: shooting slider 4-2 → 6.
    await page.getByText('דירוג מפורט מתקדם').click();
    await page.getByLabel('בעיטה').fill('6');
    await page.getByText('דירוג מפורט מתקדם').click();
  }
  await page.getByRole('button', { name: /^הוספה$/ }).click();
}
assert((await page.locator('.roster li').count()) === 3, 'quick add should create 3 players');
assert((await page.locator('form.add .added-line').innerText()).includes('גיא') && (await page.inputValue('#add-name')) === '', 'add dialog stays open for the next name');
await closeAdd(page);
const ben = await page.evaluate(() => JSON.parse(localStorage.getItem(`kochot:group:${JSON.parse(localStorage.getItem('kochot:groups')).currentId}`)).players.find((p) => p.name === 'Ben'));
assert(JSON.stringify(ben.cards) === '["slow","scared"]', `Ben's cards ${JSON.stringify(ben.cards)}`);
assert(ben.attrs.shooting === 6 && ben.attrs.stamina === 2 && ben.attrs.overall === 4, `Ben's ratings ${JSON.stringify(ben.attrs)}`);
assert(ben.canGK === true && JSON.stringify(ben.positions) === '["def","mid"]', `Ben's positions ${ben.canGK} ${JSON.stringify(ben.positions)}`);
assert((await page.locator('.roster li', { hasText: 'Ben' }).locator('.pos-badges').getAttribute('aria-label')) === 'טוב בשער, הגנה, קישור', 'position emojis in the roster');
// The edit sheet opens "more" (he has cards) and the sliders (hand-tuned); removing a position saves.
await page.locator('.roster li', { hasText: 'Ben' }).locator('.swipe-content > button').click();
assert(await page.locator('.sheet details.more').evaluate((d) => d.open), 'edit sheet opens "more" for a player with cards');
assert(await page.locator('.sheet details.detailed').evaluate((d) => d.open), 'edit sheet opens the sliders for a hand-tuned player');
await page.locator('.sheet').getByRole('button', { name: 'קישור', exact: true }).click();
await page.locator('.sheet').getByRole('button', { name: 'שמירה' }).click();
const ben2 = await page.evaluate(() => JSON.parse(localStorage.getItem(`kochot:group:${JSON.parse(localStorage.getItem('kochot:groups')).currentId}`)).players.find((p) => p.name === 'Ben'));
assert(JSON.stringify(ben2.positions) === '["def"]' && ben2.canGK, `Ben's positions after edit ${JSON.stringify(ben2.positions)}`);
await openAdd(page);
await page.getByPlaceholder('איך קוראים לו?').fill('גיא');
await page.getByRole('button', { name: /^הוספה$/ }).click();
assert(await page.getByText('כבר יש שחקן בשם הזה').isVisible(), 'duplicate name error');
await closeAdd(page);

// 2. Not enough players.
await back();
assert(await page.getByRole('button', { name: 'עושים כוחות' }).isDisabled(), 'split disabled with 3 players');
assert(await page.getByText(/צריך לפחות 4 שחקנים/).isVisible(), 'not-enough hint');

// 3. Import a pasted list (19 more players → 22). Logged out, adding never asks to log in (v40).
await page.getByRole('button', { name: 'השחקנים' }).click();
await page.getByRole('button', { name: /ייבוא רשימה/ }).click();
const list = Array.from({ length: 19 }, (_, i) => `שחקן ${i + 1}, ${1 + (i % 10)}${i === 3 ? ', שוער' : ''}${i === 5 ? ', הסלע' : ''}${i % 4 === 1 ? ', הגנה' : ''}${i % 4 === 2 ? ', חלוץ קשר' : ''}`).join('\n');
await page.getByLabel('רשימת שחקנים').fill(list + '\nאלון 5');
assert(await page.getByText('19 שחקנים מוכנים, אחד דולג').isVisible(), 'import preview counts');
await page.getByRole('button', { name: /הוספת 19 שחקנים/ }).click();
assert(!(await page.getByRole('dialog', { name: 'התחברות' }).count()), 'gate: adding players never asks to log in (v40)');
assert((await page.locator('.roster li').count()) === 22, 'import adds 19 logged out');
assert(cloud.logins === 0, 'still logged out after the import');
await back();

// 4. Persistence across reload; tick everyone; 22 players, 5-a-side → 4 teams of 5 + 2 subs.
// Logged out, "עושים כוחות" asks to log in (v40); closing makes nothing; logged in on this page (the
// email code) the teams are made right away, and the local group is uploaded by itself.
await page.reload();
await page.getByRole('button', { name: /^כולם$/ }).click();
assert(await page.getByText('5 נגד 5 · 2 קבוצות בחוץ · 2 מחליפים').isVisible(), 'plan sentence for 22 @5');
await page.getByRole('button', { name: 'עושים כוחות' }).click();
assert(await page.getByRole('dialog', { name: 'התחברות' }).getByText('כדי לעשות כוחות צריך להתחבר. זה חינם ולוקח רגע.').isVisible(), 'gate: עושים כוחות asks to log in');
await page.getByRole('dialog', { name: 'התחברות' }).getByRole('button', { name: 'סגירה' }).click();
assert(!(await page.locator('.team').count()) && cloud.logins === 0, 'gate: closing the login makes no teams');
await page.getByRole('button', { name: 'עושים כוחות' }).click();
await loginInSheet(page);
await page.waitForSelector('.team', { timeout: 5000 }).catch(() => errors.push('gate: the teams are made after logging in on the page'));
await page.waitForFunction(() => JSON.parse(localStorage.getItem('kochot:groups')).groups[0].synced, null, { timeout: 5000 }).catch(() => {});
const up = cloud.calls.filter((c) => c.rpc === 'create_group');
assert(up.length === 1 && up[0].body.p_data.players.length === 22, `the local group is uploaded after login (${up.length} uploads, ${up[0]?.body.p_data.players.length} players)`);
assert(await page.evaluate(() => JSON.parse(localStorage.getItem('kochot:groups')).groups[0].synced), 'the local group is a cloud group now');
await page.waitForFunction(() => JSON.parse(localStorage.getItem('kochot:sync:' + JSON.parse(localStorage.getItem('kochot:groups')).currentId) ?? 'null')?.base?.players?.length === 22, null, { timeout: 8000 }).catch(() => errors.push('the imported players reach the server'));
await back();
await page.reload();
const t0 = Date.now();
await page.getByRole('button', { name: 'עושים כוחות' }).click(); await teamsLogin(page);
await page.waitForSelector('.team');
const dt = Date.now() - t0;
assert(dt < 1500, `split took ${dt}ms`);
// v44: plain team lines — no "כוח", no position counts; the two playing teams have no line, the waiting ones "ראשונה/שנייה בתור".
assert(!(await page.locator('.team .team-pos').count()), 'position line still shown');
assert(JSON.stringify(await page.locator('.team .team-sub').allTextContents()) === '["ראשונה בתור","שנייה בתור"]', `team lines ${await page.locator('.team .team-sub').allTextContents()}`);
assert(!(await page.getByText(/כוח \d|פותחים|בתור #|משלימים|הנוסחה/).count()), 'jargon on the teams screen');
assert((await page.locator('.teams .btn-wa, .teams .btn-primary').count()) === 0, 'teams screen: a second primary colour');
assert(await page.getByText('להחלפה: נוגעים בשחקן ואז במי שמתחלף איתו').isVisible(), 'teams screen: the one hint');
assert((await page.locator('.teams .hint').count()) === 1, `teams screen: hints ${await page.locator('.teams .hint').allTextContents()}`);
assert(JSON.stringify(await teamSizes()) === '[5,5,5,5]', `sizes ${await teamSizes()}`);
assert((await page.locator('.bench .member').count()) === 2, 'two subs');

// 5. Re-roll changes the split.
const snap = () => page.locator('.team').evaluateAll((cs) => cs.map((c) => [...c.querySelectorAll('.name')].map((n) => n.textContent).sort().join(',')).sort().join('|'));
const before = await snap();
await page.getByRole('button', { name: /הגרלה מחדש/ }).click();
await page.waitForTimeout(400);
assert((await snap()) !== before, 're-roll should change teams');

// 6. Late arrival: a third sub → a new short team (3), no reshuffle of the others (v38: no question).
const beforeLate = await snap();
await page.getByRole('button', { name: /מישהו הגיע/ }).click();
await page.getByPlaceholder('שם').fill('מאחר');
await page.getByRole('button', { name: 'הוספה' }).click();
assert((await page.getByRole('dialog').locator('.member.sel').innerText()).includes('מאחר'), 'late: the new one is picked');
await page.getByRole('button', { name: /^נכנס$/ }).click();
assert(JSON.stringify(await teamSizes()) === '[5,5,5,5,3]', `late → new team, sizes ${await teamSizes()}`);
assert(/^נוצרה קבוצה 5 · ממתינה בתור$/.test(await page.locator('.toast').innerText()), `late: toast ${await page.locator('.toast').innerText()}`);
const afterLate = (await snap()).split('|');
assert(beforeLate.split('|').every((team) => afterLate.includes(team)), 'existing teams untouched by a late arrival');

// 7. Match night: goal, end, the losing team goes to the back of the queue.
await page.getByRole('button', { name: /יאללה, למשחק/ }).click();
await kick(page);
await page.getByRole('button', { name: '+ גול' }).nth(1).click();
await page.getByRole('button', { name: 'דילוג' }).click();
await endMatch(page);
const pitch = await page.locator('.side h2').allInnerTexts();
assert(pitch[0] !== 'קבוצה 1' || pitch[1] !== 'קבוצה 2', `after a loss the pitch should change: ${pitch}`);
assert(await page.getByText('טבלת הערב').isVisible(), 'standings shown');
await page.getByRole('button', { name: /לקבוצות/ }).click();
// v46: between matches the teams screen kicks the next one off (no "חזרה למשחק" before it started).
assert(await page.getByRole('button', { name: /יאללה, למשחק/ }).isVisible(), 'match continues');

// 7b. One more match with a scorer, then "end the evening" → summary → history.
await page.getByRole('button', { name: /יאללה, למשחק/ }).click();
await kick(page);
for (let i = 0; i < 2; i++) {
  await page.getByRole('button', { name: '+ גול' }).first().click();
  await page.locator('.sheet .pick-list button').first().click();
}
await endMatch(page);
// 7c. A 0–0 decided on penalties (one tap, no shoot-out score): the winner stays, the loser goes to the back of the queue.
{
  const [first, second] = await page.locator('.side h2').allInnerTexts();
  await endMatch(page);
  const sheet = page.locator('.sheet');
  assert(await sheet.getByRole('heading', { name: 'תיקו. מי ניצחה בפנדלים?' }).isVisible(), 'penalties sheet on a draw');
  assert(await sheet.getByRole('button', { name: 'בלי פנדלים, תיקו' }).isVisible(), 'plain draw still offered');
  assert((await sheet.locator('.stepper').count()) === 0, 'no shoot-out score to fill in');
  await sheet.getByRole("button", { name: first, exact: true }).click();
  const after = await page.locator('.side h2').allInnerTexts();
  assert(after.includes(first) && !after.includes(second), `penalty winner stays: ${after}`);
  const m = await page.evaluate(() => JSON.parse(localStorage.getItem(`kochot:group:${JSON.parse(localStorage.getItem('kochot:groups')).currentId}`)).match);
  const last = m.history[m.history.length - 1];
  assert(last.goalsA === 0 && last.goalsB === 0 && last.pens?.winner === last.a && last.pens.a === undefined, `pens recorded: ${JSON.stringify(last.pens)}`);
  assert(m.queue[m.queue.length - 1] === last.b && last.out === last.b, 'penalty loser to the back of the queue');
}
await page.getByRole('button', { name: 'סיום הערב' }).click();
await page.locator('.sheet').getByRole('button', { name: 'סיום הערב' }).click();
await page.waitForSelector('.evening');
const summary = await page.locator('.evening').innerText();
assert(/קבוצה \d לקחה את הערב/.test(summary), 'summary names the evening winner');
assert(summary.includes('מלך השערים'), 'summary shows the top scorer');
await page.waitForTimeout(1200); // the totals count up
const totals = await page.locator('.ev-stats dd').allInnerTexts();
assert(totals[0] === '3' && totals[1] === '3', `summary totals: ${totals}`);
assert(summary.includes('הוכרע בפנדלים'), 'summary mentions the penalty match');
await page.locator('.evening details').first().evaluate((d) => (d.open = true));
assert(/פנדלים/.test(await page.locator('.ev-matches').innerText()), 'match list marks the penalty match');
// v46: the time range reads left to right; sharing is the main button; "end the evening?" has no extra text.
{
  const t = await page.locator('.ev-date .ev-time').evaluate((el) => ({ dir: el.getAttribute('dir'), text: el.textContent }));
  assert(t.dir === 'ltr' && /^\d\d:\d\d(–\d\d:\d\d)?$/.test(t.text), `summary time range ${JSON.stringify(t)}`);
  assert(await page.locator('.evening .dock .btn-primary', { hasText: 'שיתוף הסיכום' }).isVisible(), 'share is the primary button');
}
// Right after ending, "חזרה" goes home; from the list it goes back to the list.
await back();
assert(page.url().endsWith('#home'), `back from a just-ended evening goes home (${page.url()})`);
await page.goto(base + '#history');
assert((await page.locator('.ev-list li').count()) === 1, 'history lists the evening');
await page.locator('.ev-list li button').first().click();
await page.waitForSelector('.evening');
await back();
assert((await page.locator('.ev-list li').count()) === 1, 'back from an evening opened from the list returns to the list');
await page.getByRole('radio', { name: 'כל הזמנים' }).click();
assert(await page.getByText('מלכי השערים').isVisible(), 'all-time scorers');
await back();
// v44: logged in (making teams asked), the history is in "הדף שלי", not the top bar.
assert(await page.getByRole('button', { name: 'הדף שלי' }).isVisible(), 'logged in: avatar on the main screen');
assert(!(await page.locator('.top-actions').getByRole('button', { name: 'היסטוריית משחקים' }).count()), 'logged in: no history icon in the top bar');

// 8. Keep-apart pair is respected on a fresh split.
await page.getByRole('button', { name: 'הגדרות' }).click();
// Settings v7: only "משחק" is open; everything else is a fold (except "חשבון", open by default since 61ce017).
assert((await page.locator('details.settings-fold[open]:not(#set-account)').count()) === 0, 'settings folds start closed');
assert(await page.getByText('אורך משחק').isVisible(), 'game settings open');
assert(/גופיות\s*· אין/.test(await page.locator('details.settings-fold > summary', { hasText: 'גופיות' }).innerText()), 'bibs summary says none');
await page.locator('summary', { hasText: 'מי עם מי' }).click();
await page.getByLabel('שחקן ראשון').selectOption({ label: 'אלון' });
await page.getByLabel('שחקן שני').selectOption({ label: 'גיא' });
// v42: no explanatory paragraphs; two players, then one tap on the rule.
assert(!(await page.locator('#set-rules .hint, #set-rules .rule-examples').count()), 'rules: no explanation text');
await page.getByRole('button', { name: 'בקבוצות שונות' }).click();
assert(await page.getByText(/אלון וגיא\s*בקבוצות שונות/).isVisible(), 'rule listed in plain words');
assert(await page.getByRole('button', { name: 'בקבוצות שונות' }).isDisabled(), 'rule buttons wait for two players');
if (process.env.TOUR_SHOTS) {
  await page.locator('#set-rules').evaluate((el) => el.scrollIntoView({ block: 'start' }));
  await page.screenshot({ path: `${process.env.TOUR_SHOTS}/rules-light.png` });
}
assert(/מי עם מי\s*· 1/.test(await page.locator('summary', { hasText: 'מי עם מי' }).innerText()), 'rules summary counts');
await back();
await page.getByRole('button', { name: 'עושים כוחות' }).click(); await teamsLogin(page);
await page.waitForSelector('.team');
const ta = await teamOf('אלון');
const tg = await teamOf('גיא');
assert(ta === -1 || tg === -1 || ta !== tg, 'keep-apart respected');
// A match left half-played (no "end the evening")…
await page.getByRole('button', { name: /יאללה, למשחק/ }).click();
await page.getByRole('button', { name: '+ גול' }).first().click();
await page.getByRole('button', { name: 'דילוג' }).click();

// 9. A new game day starts with empty attendance and offers "same as last time".
await page.evaluate(() => {
  const key = `kochot:group:${JSON.parse(localStorage.getItem('kochot:groups')).currentId}`;
  const s = JSON.parse(localStorage.getItem(key));
  s.dayAt = Date.now() - 13 * 3600 * 1000;
  localStorage.setItem(key, JSON.stringify(s));
});
// v46: while the stored login is read (every open), the top bar doesn't flash the history icon before the avatar.
await ctx.addInitScript(() => {
  new MutationObserver(() => {
    if (document.querySelector('.top-actions [aria-label="היסטוריית משחקים"]')) window.__histFlash = true;
  }).observe(document, { subtree: true, childList: true });
});
await page.goto(base + '#home');
await page.reload();
await page.getByRole('button', { name: 'הדף שלי' }).waitFor({ timeout: 5000 });
assert(!(await page.evaluate(() => window.__histFlash)), 'logged in: the history icon flashed in the top bar while the login loaded');
assert(await page.getByText(/^0$/).first().isVisible(), 'attendance reset');
assert(await page.getByRole('button', { name: /כמו בפעם הקודמת/ }).isVisible(), 'same-as-last offered');
// …is saved to the history by the new-day reset. Logged in now (the split asked): no history icon in
// the top bar; it's in "הדף שלי", straight to the history with one group (v44). (After the reload the
// login comes back a moment later: wait for it, or the icon of a logged-out phone is still there.)
await page.getByRole('button', { name: 'הדף שלי' }).waitFor({ timeout: 5000 }).catch(() => {});
assert(!(await page.locator('.top-actions').getByRole('button', { name: 'היסטוריית משחקים' }).count()), 'logged in: no history icon in the top bar');
await page.getByRole('button', { name: 'הדף שלי' }).click();
await page.getByRole('button', { name: 'היסטוריית משחקים' }).click();
await page.waitForFunction(() => location.hash === '#history');
assert((await page.locator('.history .ev-list li').count()) === 2, 'new-day reset saved the unfinished evening');
await back();
await page.waitForFunction(() => location.hash === '#me');
await back();
// Logged out, the same history stays one tap away in the top bar.
{
  const saved = await page.evaluate(() => Object.fromEntries(Object.keys(localStorage).filter((k) => /^kochot:(groups|group:)/.test(k)).map((k) => [k, localStorage.getItem(k)])));
  const lc = await browser.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
  await lc.addInitScript((kv) => {
    if (!localStorage.getItem('kochot:groups')) for (const [k, v] of Object.entries(kv)) localStorage.setItem(k, v);
  }, saved);
  const lp = await lc.newPage();
  await lp.goto(base + '#home');
  await lp.locator('.top-actions').getByRole('button', { name: 'היסטוריית משחקים' }).waitFor({ timeout: 5000 }).catch(() => errors.push('logged out: the history icon is in the top bar'));
  assert(!(await lp.getByRole('button', { name: 'הדף שלי' }).count()), 'logged out: no avatar');
  await lc.close();
}

// 10. Backup file → restore on another phone (players screen → "ייבוא רשימה"). The roster link is gone
// from Settings (v8), but an old #import= link that was already sent still opens.
await page.getByRole('button', { name: 'הגדרות' }).click();
// v42: Settings has no backup / data section any more (the server keeps the groups); an old backup file still restores.
assert(!(await page.locator('summary', { hasText: /^(גיבוי|נתונים)/ }).count()), 'no backup / data sections in Settings');
assert(!(await page.locator('summary', { hasText: /הנוסחה לחלוקה/ }).count()) && !(await page.getByText(/סף ״מנהיג״/).count()), 'no split-formula section in Settings (v44)');
assert(!(await page.getByRole('button', { name: /שליחת קישור|הורדת קובץ גיבוי|מחיקת כל הנתונים|טעינת סגל לדוגמה/ }).count()), 'no backup / wipe / sample buttons in Settings');
const backupFile = `${tmpdir()}/kochot-backup-e2e.json`;
writeFileSync(backupFile, await page.evaluate(() => {
  const s = JSON.parse(localStorage.getItem(`kochot:group:${JSON.parse(localStorage.getItem('kochot:groups')).currentId}`));
  return JSON.stringify({ app: 'kochot', v: 2, exportedAt: Date.now(), players: s.players, constraints: s.constraints, settings: s.settings, history: s.history });
}));
{
  // Logged out, the restore just goes through (v40); then logging in uploads it.
  const octx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const ocloud = cloudServer();
  await cloudRoutes(octx, ocloud);
  const other = await octx.newPage();
  other.on('pageerror', (e) => errors.push(e.message));
  await other.goto(base + '#players');
  await other.getByRole('button', { name: /ייבוא רשימה/ }).click();
  await other.locator('input[type=file]').setInputFiles({ name: 'kochot-backup.json', mimeType: 'application/json', buffer: (await import('node:fs')).readFileSync(backupFile) });
  await other.waitForSelector('.roster li');
  assert(!(await other.getByRole('dialog', { name: 'התחברות' }).count()), 'gate: a backup restores without a login');
  await other.getByRole('button', { name: /^חזרה$/ }).click();
  await other.getByRole('button', { name: 'הגדרות' }).click();
  await other.getByRole('button', { name: 'התחברות', exact: true }).click();
  await loginInSheet(other);
  await other.getByRole('button', { name: /^חזרה$/ }).click();
  await other.getByRole('button', { name: 'השחקנים' }).click();
  await other.waitForSelector('.roster li');
  const imported = await other.locator('.roster li').count();
  assert(imported === 23, `restored ${imported} players from the file`);
  const restored = await other.evaluate(() => JSON.parse(localStorage.getItem(`kochot:group:${JSON.parse(localStorage.getItem('kochot:groups')).currentId}`)));
  assert(restored.history.length === 2, `the file brings the history: ${restored.history.length}`);
  assert(restored.constraints.apart.length === 1, `the file keeps the rules between players: ${JSON.stringify(restored.constraints)}`);
  // The group is deleted on the server: one sheet asks; "להשאיר בטלפון" keeps it here as a local group, never re-uploaded.
  {
    const gid = await other.evaluate(() => JSON.parse(localStorage.getItem('kochot:groups')).currentId);
    for (let i = 0; i < 50 && !ocloud.groups.has(gid); i++) await other.waitForTimeout(100);
    assert(ocloud.groups.has(gid), 'gone: the group was uploaded first');
    ocloud.groups.delete(gid);
    const creates = ocloud.calls.filter((c) => c.rpc === 'create_group').length;
    await other.reload();
    const gone = other.getByRole('dialog', { name: 'הקבוצה נמחקה' });
    await gone.waitFor({ timeout: 8000 }).catch(() => errors.push('gone: no "the group was deleted" sheet'));
    await gone.getByRole('button', { name: 'להשאיר בטלפון' }).click();
    const meta = await other.evaluate(() => { const i = JSON.parse(localStorage.getItem('kochot:groups')); return i.groups.find((g) => g.id === i.currentId); });
    assert(meta.synced === false && meta.keepLocal === true, `gone: kept as a local group ${JSON.stringify(meta)}`);
    assert((await other.locator('.roster li').count()) === 23, 'gone: the players stay on the phone');
    await other.reload();
    await other.waitForTimeout(1500);
    assert(!(await other.getByRole('dialog', { name: 'הקבוצה נמחקה' }).isVisible()), 'gone: asked only once');
    assert(ocloud.calls.filter((c) => c.rpc === 'create_group').length === creates && !ocloud.groups.has(gid), 'gone: a kept group is not uploaded again');
  }
  await other.context().close();
  // An old link (deflate-raw + base64url after "#import=z.") still imports.
  const { deflateRawSync } = await import('node:zlib');
  const old = { app: 'kochot', v: 2, exportedAt: 1, players: [{ id: 'l1', name: 'מקישור', attrs: { overall: 6 }, canGK: false, cards: [] }, { id: 'l2', name: 'עוד אחד', attrs: { overall: 4 }, canGK: false, cards: [] }], constraints: { together: [], apart: [] }, settings: {} };
  const lp = await (await browser.newContext({ viewport: { width: 390, height: 844 } })).newPage();
  lp.on('pageerror', (e) => errors.push(e.message));
  await lp.goto(base + '#import=z.' + deflateRawSync(Buffer.from(JSON.stringify(old))).toString('base64url'));
  await lp.getByRole('button', { name: /^ייבוא$/ }).click();
  await lp.goto(base + '#players');
  assert((await lp.locator('.roster li').count()) === 2, 'an old #import= link still imports');
  await lp.context().close();
}

// 11. 14 players at 5-a-side (5 · 5 · 4): the short team borrows from the losing team, for one match
// ("רק למשחק הזה") or for good ("עובר אליהם", v38).
{
  const pg = await (await browser.newContext({ viewport: { width: 390, height: 844 } })).newPage();
  pg.on('pageerror', (e) => errors.push(e.message));
  await pg.goto(base);
  await pg.getByRole('button', { name: 'לנסות עם סגל לדוגמה' }).click();
  await pg.getByRole('button', { name: 'עושים כוחות' }).click(); await teamsLogin(pg);
  await pg.waitForSelector('.team');
  assert((await pg.locator('.team.waiting .member').count()) === 4, 'a short team of 4 waits');
  await pg.getByRole('button', { name: /יאללה, למשחק/ }).click();
  assert((await pg.locator('.borrow').count()) === 0, 'no borrow step before the first match ends');
  await pg.getByRole('button', { name: '+ גול' }).first().click();
  await pg.getByRole('button', { name: 'דילוג' }).click();
  await endMatch(pg);
  const card = pg.locator('.borrow');
  assert(await card.isVisible(), 'borrow step shown when the short team comes on');
  assert(await pg.evaluate(() => !!(document.querySelector('.borrow').compareDocumentPosition(document.querySelector('.pitch')) & Node.DOCUMENT_POSITION_FOLLOWING)), 'borrow card above the pitch');
  const title = await card.locator('h3').innerText();
  assert(/^משלימים את קבוצה \d מקבוצה \d$/.test(title), `borrow title: ${title}`);
  assert(/מומלץ: .+ עובר ל.+, כך המשחק הבא הכי שווה/.test(await card.locator('.borrow-why').innerText()), 'borrow reason');
  assert((await card.locator('.borrow-picks button').count()) === 5, 'five donors to pick from');
  const suggested = await card.locator('.borrow-picks button.sel .name').innerText();
  // Pick someone else, then confirm.
  const other = card.locator('.borrow-picks button:not(.sel)').first();
  const otherName = await other.locator('.name').innerText();
  await other.click();
  assert(/בחרתם/.test(await card.locator('.borrow-why').innerText()), 'override shown');
  assert(/עם ההמלצה \d+/.test(await card.locator('.hint').innerText()), 'recommended score shown on override');
  await card.getByRole('button', { name: 'רק למשחק הזה' }).click();
  assert(await pg.getByText(new RegExp(`${otherName} משחק עם קבוצה \\d`)).isVisible(), 'borrow recorded');
  // The borrower can score for the short team (second side = the team that came on).
  await pg.getByRole('button', { name: '+ גול' }).nth(1).click();
  assert(await pg.locator('.sheet .pick-list').getByText(otherName, { exact: true }).isVisible(), 'borrower listed as a scorer');
  await pg.getByRole('button', { name: 'דילוג' }).click();
  // Survives a reload.
  await pg.reload();
  assert(await pg.getByText(new RegExp(`${otherName} משחק עם קבוצה \\d`)).isVisible(), 'borrow survives reload');
  // The short team wins and stays: the borrower goes back and it borrows again from the new loser.
  await endMatch(pg);
  assert(await pg.locator('.borrow').isVisible(), 'short team that stays borrows again');
  const donors = await pg.locator('.borrow-picks .name').allInnerTexts();
  assert(!donors.includes(otherName), 'borrows from the new loser, not the previous one');
  // For good: he moves to the short team (last in its keeper order); the lender is now the short one.
  const stored = () => pg.evaluate(() => JSON.parse(localStorage.getItem(`kochot:group:${JSON.parse(localStorage.getItem('kochot:groups')).currentId}`)));
  const mover = await pg.locator('.borrow-picks button.sel .name').innerText();
  await pg.locator('.borrow').getByRole('button', { name: 'עובר אליהם' }).click();
  assert((await pg.locator('.borrow').count()) === 0, 'moving for good hides the step');
  assert(!(await pg.getByText(/משחק עם .* במשחק הזה/).count()), 'no one-match borrow line after a move');
  const st = await stored();
  const r = st.result;
  const sizes = Array.from({ length: r.numTeams }, (_, t) => r.assignment.filter((x) => x === t).length);
  const moverId = st.players.find((x) => x.name === mover).id;
  const team = r.assignment[r.playerIds.indexOf(moverId)];
  assert(JSON.stringify([...sizes].sort()) === '[4,5,5]' && sizes[team] === 5, `sizes after the move: ${sizes}`);
  assert(r.gkOrder[team].at(-1) === moverId, 'mover last in the keeper order');
  assert(st.match.borrow === null, 'no one-match borrow recorded');
  console.log(`borrow: suggested ${suggested}, picked ${otherName}, moved ${mover}`);
}

// 11a. Bibs (v7): off by default (numbered teams); switched on in Settings, teams get bib names.
{
  const pg = await (await browser.newContext({ viewport: { width: 390, height: 844 } })).newPage();
  pg.on('pageerror', (e) => errors.push(e.message));
  await pg.goto(base);
  await pg.getByRole('button', { name: 'לנסות עם סגל לדוגמה' }).click();
  await pg.getByRole('button', { name: 'עושים כוחות' }).click(); await teamsLogin(pg);
  await pg.waitForSelector('.team');
  assert(JSON.stringify(await pg.locator('.team h2').allInnerTexts()) === '["קבוצה 1","קבוצה 2","קבוצה 3"]', `numbered teams: ${await pg.locator('.team h2').allInnerTexts()}`);
  const colours = await pg.locator('.team').evaluateAll((ts) => ts.map((t) => getComputedStyle(t).getPropertyValue('--team')));
  assert(new Set(colours).size === 3, `numbered teams have different colours: ${colours}`);
  assert((await pg.getByRole('button', { name: /העתקה/ }).count()) === 0, 'no separate copy button');
  await sharePicture(pg, 'teams-share.png');
  // No file sharing (desktop): the picture is saved and the short text copied.
  await pg.evaluate(() => {
    navigator.canShare = () => false;
    navigator.clipboard.writeText = async (t) => {
      window.__copied = t;
    };
  });
  const dl = pg.waitForEvent('download');
  await pg.getByRole('button', { name: 'שיתוף', exact: true }).click();
  assert((await dl).suggestedFilename() === 'kochot.png', 'fallback saves the picture');
  await pg.waitForFunction(() => window.__copied);
  const short = (await pg.evaluate(() => window.__copied)).split('\n');
  assert(short.length === 4 && /^\u200f🔵 \*קבוצה 1\*: /.test(short[1]) && !short.join().includes('מדד'), `short text: ${short.join(' | ')}`);
  await pg.goto(base + '#settings');
  await pg.locator('summary', { hasText: 'גופיות' }).click();
  assert((await pg.locator('button.bib[aria-pressed]').count()) === 0, 'no bib picker while bibs are off');
  await pg.locator('label.toggle', { hasText: 'יש לכם גופיות' }).click();
  assert((await pg.locator('button.bib[aria-pressed]').count()) === 8, 'bib picker shown when on');
  await pg.getByRole('button', { name: /^צהובים/ }).click(); // drop yellow: 7 colours
  assert(/גופיות\s*· 7 צבעים/.test(await pg.locator('summary', { hasText: 'גופיות' }).innerText()), 'bibs summary counts colours');
  await pg.goto(base + '#teams');
  assert(JSON.stringify(await pg.locator('.team h2').allInnerTexts()) === '["אדומים","כחולים","ירוקים"]', `bib names: ${await pg.locator('.team h2').allInnerTexts()}`);
  await sharePicture(pg, 'teams-share-bibs.png');
  await pg.getByRole('button', { name: /יאללה, למשחק/ }).click();
  await pg.getByRole('button', { name: '+ גול' }).first().click();
  assert((await pg.getByRole('dialog').locator('h2').innerText()) === 'מי הבקיע לאדומים?', 'scorer sheet with a bib name');
  await pg.getByRole('button', { name: 'דילוג' }).click();
  await endMatch(pg);
  assert(/^משלימים את הירוקים מהכחולים$/.test(await pg.locator('.borrow h3').innerText()), 'borrow title with bib names');
  await pg.context().close();
}

// 11b. Left early (v6): after a match, a player of the team outside leaves → he's out of the teams and
// the attendance, the best sub is offered and comes in, the evening goes on, the history keeps him.
{
  const pg = await (await browser.newContext({ viewport: { width: 390, height: 844 } })).newPage();
  pg.on('pageerror', (e) => errors.push(e.message));
  const stored = () => pg.evaluate(() => JSON.parse(localStorage.getItem(`kochot:group:${JSON.parse(localStorage.getItem('kochot:groups')).currentId}`)));
  const sizes = () => pg.locator('.team').evaluateAll((cs) => cs.map((c) => c.querySelectorAll('.member').length));
  await pg.goto(base);
  await pg.getByRole('button', { name: 'לנסות עם סגל לדוגמה' }).click();
  await pg.getByRole('button', { name: 'עושים כוחות' }).click(); await teamsLogin(pg);
  await pg.waitForSelector('.team');
  await pg.getByRole('button', { name: /יאללה, למשחק/ }).click();
  await kick(pg);
  await pg.getByRole('button', { name: '+ גול' }).first().click();
  await pg.getByRole('button', { name: 'דילוג' }).click();
  await endMatch(pg);
  await pg.getByRole('button', { name: /לקבוצות/ }).click();
  // Two late arrivals together (v38): one fills the short team, the other waits (too few for a team).
  await pg.getByRole('button', { name: /מישהו הגיע/ }).click();
  for (const name of ['מאחר א', 'מאחר ב']) {
    await pg.getByPlaceholder('שם').fill(name);
    await pg.getByRole('button', { name: 'הוספה' }).click();
  }
  await pg.getByRole('button', { name: 'נכנסים (2)' }).click();
  if (await pg.getByRole('button', { name: 'להשאיר ככה' }).isVisible()) await pg.getByRole('button', { name: 'להשאיר ככה' }).click();
  assert(JSON.stringify(await sizes()) === '[5,5,5]', `before leaving: ${await sizes()}`);
  assert((await pg.locator('.bench .member').count()) === 1, 'one sub before leaving');
  const before = await stored();
  const played = before.match.history[0].sides.flat();
  // Someone from the team outside (it lost and waits) leaves.
  await pg.getByRole('button', { name: /מישהו עזב/ }).click();
  const sheet = pg.getByRole('dialog');
  assert((await sheet.locator('h2').innerText()) === 'מי עזב?', 'leave sheet title');
  const outside = sheet.locator('.leave-team').filter({ hasNotText: 'על המגרש' }).filter({ hasNotText: 'מחליפים' }).first();
  const gone = await outside.locator('.member').first().innerText();
  const goneId = before.players.find((p) => p.name === gone).id;
  assert(played.includes(goneId), 'he played the first match');
  await outside.locator('.member').first().click();
  await sheet.getByRole('button', { name: 'עזב', exact: true }).click();
  assert((await sheet.locator('h2').innerText()) === `${gone} עזב?`, 'confirm step');
  assert(/נשארים 4/.test(await sheet.locator('.lead').innerText()), `confirm says what happens: ${await sheet.locator('.lead').innerText()}`);
  assert((await sheet.locator('.leave-case').innerText()) === 'בין משחקים · יש מחליף', `leave case line: ${await sheet.locator('.leave-case').innerText()}`);
  await sheet.getByRole('button', { name: 'כן, הוא עזב' }).click();
  assert((await sheet.locator('h2').innerText()) === 'להכניס מחליף?', 'sub suggestion shown');
  await sheet.getByRole('button', { name: 'מאחר ב נכנס' }).click();
  assert(JSON.stringify(await sizes()) === '[5,5,5]', `after the sub came in: ${await sizes()}`);
  assert((await pg.locator('.bench .member').count()) === 0, 'the sub is on a team now');
  assert((await pg.locator('.team .name').allInnerTexts()).every((n) => n !== gone), 'he is off the teams');
  assert((await pg.getByText('הנוכחות או גודל הקבוצה השתנו').count()) === 0, 'not flagged as changed since the split');
  const after = await stored();
  assert(!after.presentIds.includes(goneId), 'off today’s attendance');
  assert(JSON.stringify(after.match.history) === JSON.stringify(before.match.history), 'history unchanged');
  // The evening goes on.
  await pg.getByRole('button', { name: /חזרה למשחק|יאללה, למשחק/ }).click();
  await kick(pg);
  await pg.getByRole('button', { name: '+ גול' }).first().click();
  await pg.getByRole('button', { name: 'דילוג' }).click();
  await endMatch(pg);
  const end = await stored();
  assert(end.match.history.length === 2, 'second match recorded');
  assert(end.match.history[0].sides.flat().includes(goneId), 'the first match still has him');
  assert(!end.match.history[1].sides.flat().includes(goneId), 'the next match does not');
  // From the match screen, with no subs left: someone else leaves (a swap may be offered).
  await pg.getByRole('button', { name: 'מישהו עזב?' }).click();
  const out2 = pg.getByRole('dialog').locator('.leave-team').filter({ hasNotText: 'על המגרש' }).first();
  const gone2 = await out2.locator('.member').first().innerText();
  await out2.locator('.member').first().click();
  await pg.getByRole('dialog').getByRole('button', { name: 'עזב', exact: true }).click();
  assert((await pg.getByRole('dialog').locator('.leave-case').innerText()) === 'בין משחקים · אין מחליף', 'leave: between-matches case line');
  const asgBefore = (await stored()).result;
  await pg.getByRole('button', { name: 'כן, הוא עזב' }).click();
  // Between matches with 3 teams, the two on the pitch and the next one in are all locked: no swap.
  assert(!(await pg.getByRole('dialog').count()), 'leave between matches: no swap touching the pitch or the next team');
  const end2 = await stored();
  const teamOf = (r, id) => r.assignment[r.playerIds.indexOf(id)];
  assert(end2.result.playerIds.every((id) => teamOf(end2.result, id) === teamOf(asgBefore, id)), 'leave between matches: nobody moved');
  assert(!end2.result.playerIds.includes(end2.players.find((p) => p.name === gone2).id), 'second leaver off the teams');
  assert(await pg.locator('.clock').isVisible(), 'still on the match screen');
  console.log(`left early: ${gone}, then ${gone2}`);
}

// 11b2. Teams nobody played with (v46): back home they can be dropped ("ביטול החלוקה", with an undo), and
// a change of attendance or team size drops them by itself, home back to plain "עושים כוחות".
{
  const pg = await (await browser.newContext({ viewport: { width: 390, height: 844 } })).newPage();
  pg.on('pageerror', (e) => errors.push(e.message));
  const stored = () => pg.evaluate(() => JSON.parse(localStorage.getItem(`kochot:group:${JSON.parse(localStorage.getItem('kochot:groups')).currentId}`)));
  const split = async () => {
    await pg.getByRole('button', { name: 'עושים כוחות' }).click();
    await teamsLogin(pg);
    await pg.waitForSelector('.team');
    await pg.goto(base + '#home');
    await pg.getByRole('button', { name: 'חזרה לקבוצות' }).waitFor();
  };
  await pg.goto(base);
  await pg.getByRole('button', { name: 'לנסות עם סגל לדוגמה' }).click();
  await split();
  const cancel = pg.getByRole('button', { name: 'ביטול החלוקה' });
  assert(await cancel.isVisible(), 'unplayed: "ביטול החלוקה" next to "חזרה לקבוצות"');
  await cancel.click();
  assert(!(await pg.getByRole('button', { name: 'חזרה לקבוצות' }).count()) && (await stored()).result === null, 'unplayed: teams dropped');
  assert(/החלוקה בוטלה/.test(await pg.locator('.toast').innerText()), 'unplayed: toast says so');
  await pg.locator('.toast').getByRole('button', { name: 'החזרה' }).click();
  await pg.getByRole('button', { name: 'חזרה לקבוצות' }).waitFor();
  assert((await stored()).result !== null, 'unplayed: undo brings the same teams back');
  // Team size changed: the teams go by themselves.
  const size = (await stored()).teamSize;
  await pg.getByRole('radiogroup', { name: 'כמה בקבוצה' }).getByRole('radio', { name: String(size === 5 ? 4 : 5) }).click();
  assert(!(await pg.getByRole('button', { name: 'חזרה לקבוצות' }).count()) && (await stored()).result === null, 'unplayed: size change drops the teams');
  // Its undo: the same teams, with the size they were made for (not stale).
  await pg.locator('.toast').getByRole('button', { name: 'החזרה' }).click();
  await pg.getByRole('button', { name: 'חזרה לקבוצות' }).waitFor();
  const back = await stored();
  assert(back.result !== null && back.teamSize === size && back.result.teamSize === size, 'unplayed: undo of a size change brings teams + size back');
  await pg.getByRole('button', { name: 'חזרה לקבוצות' }).click();
  assert(!(await pg.getByText('הנוכחות או גודל הקבוצה השתנו').count()), 'unplayed: restored teams are not stale');
  await pg.goto(base + '#home');
  // An untick by mistake: the same undo re-ticks him.
  await pg.locator('.attend li', { has: pg.locator('input:checked') }).first().locator('label').click();
  assert((await stored()).result === null && /החלוקה בוטלה/.test(await pg.locator('.toast').innerText()), 'unplayed: untick drops with a toast');
  await pg.locator('.toast').getByRole('button', { name: 'החזרה' }).click();
  await pg.getByRole('button', { name: 'חזרה לקבוצות' }).waitFor();
  const re = await stored();
  assert(re.presentIds.length === re.result.playerIds.length + re.result.subIds.length, 'unplayed: undo re-ticks him');
  await pg.getByRole('button', { name: 'ביטול החלוקה' }).click();
  // "ניקוי" after a split (teams screen opened, nothing played): same. ("יאללה, למשחק" starts the clock = played, v46.)
  await split();
  await pg.getByRole('button', { name: 'חזרה לקבוצות' }).click();
  await pg.getByRole('button', { name: /יאללה, למשחק/ }).waitFor();
  await pg.goto(base + '#home');
  assert(await pg.getByRole('button', { name: 'ביטול החלוקה' }).isVisible(), 'unplayed teams: still cancellable');
  await pg.getByRole('button', { name: 'ניקוי' }).click();
  const s = await stored();
  assert(s.result === null && s.history.length === 0, 'unplayed: "ניקוי" drops teams, nothing saved');
  assert(await pg.getByRole('button', { name: 'עושים כוחות' }).isVisible(), 'unplayed: home back to "עושים כוחות"');
  await pg.context().close();
}

// 11c. Late arrival (v8, v38): 6 players at 4-a-side play 3×3. Before kickoff "נכנס" fills a short
// team (3×4); mid-match "נכנס" fills the other one on the pitch (4×4, keepers stay); one more mid-match
// "נכנס" with everyone full → bench, then swapped in after the match the usual way (tap the sub, then
// a player). No "מחכה בצד" button (removed v38).
{
  const pg = await (await browser.newContext({ viewport: { width: 390, height: 844 } })).newPage();
  pg.on('pageerror', (e) => errors.push(e.message));
  const stored = () => pg.evaluate(() => JSON.parse(localStorage.getItem(`kochot:group:${JSON.parse(localStorage.getItem('kochot:groups')).currentId}`)));
  const sizes = () => pg.locator('.team').evaluateAll((cs) => cs.map((c) => c.querySelectorAll('.member').length));
  const arrive = async (open, choice, toast) => {
    await pg.getByRole('button', { name: open }).click();
    const sheet = pg.getByRole('dialog');
    assert((await sheet.locator('h2').innerText()) === 'מי הגיע?', 'late: pick step');
    assert(!(await sheet.locator('.late-team').count()), 'late: no team chips (v38)');
    const name = (await sheet.locator('.late-picks .member').first().innerText()).trim();
    await sheet.locator('.late-picks .member').first().click();
    assert(!(await sheet.getByRole('button', { name: /בצד/ }).count()), 'late: no "מחכה בצד" button');
    await sheet.getByRole('button', { name: choice }).click();
    const said = await pg.locator('.toast').innerText();
    assert(said === `${name} ${toast}`, `late: toast ${said}`);
    await pg.waitForSelector('.toast.show', { state: 'detached', timeout: 8000 }).catch(() => {});
    return name;
  };
  await pg.goto(base);
  await pg.getByRole('button', { name: 'לנסות עם סגל לדוגמה' }).click();
  await pg.getByRole('button', { name: 'ניקוי' }).click();
  for (let i = 0; i < 6; i++) await pg.locator('.attend label').nth(i).click();
  await pg.getByRole('radiogroup', { name: 'כמה בקבוצה' }).getByRole('radio', { name: '4' }).click();
  await pg.getByRole('button', { name: 'עושים כוחות' }).click(); await teamsLogin(pg);
  await pg.waitForSelector('.team');
  assert(JSON.stringify(await sizes()) === '[3,3]', `3×3 at 4-a-side: ${await sizes()}`);
  await arrive(/מישהו הגיע/, /^נכנס$/, 'נכנס לקבוצה 2');
  assert(JSON.stringify(await sizes()) === '[3,4]', `before kickoff: fills a short team: ${await sizes()}`);
  assert((await pg.locator('.bench .member').count()) === 0, 'before kickoff: nobody on the bench');
  assert((await pg.getByText('הנוכחות או גודל הקבוצה השתנו').count()) === 0, 'late: not flagged as changed');
  await pg.getByRole('button', { name: /יאללה, למשחק/ }).click();
  await kick(pg);
  const keeperBefore = await pg.locator('.keeper').allInnerTexts();
  const joined = await arrive('מישהו הגיע?', /^נכנס$/, 'נכנס לקבוצה 1');
  const s1 = await stored();
  const joinedId = s1.players.find((p) => p.name === joined).id;
  assert(s1.result.assignment[s1.result.playerIds.indexOf(joinedId)] === 0, 'mid-match: joined the short team on the pitch');
  assert(s1.match.clock.running, 'the clock keeps running');
  assert(JSON.stringify(await pg.locator('.keeper').allInnerTexts()) === JSON.stringify(keeperBefore), 'the keepers in goal stay');
  assert(!(await pg.getByRole('dialog').count()), 'mid-match: no swap offered for the teams on the pitch');
  const waiting = await arrive('מישהו הגיע?', /^נכנס$/, 'מחכה בצד');
  await pg.getByRole('button', { name: '+ גול' }).first().click();
  await pg.getByRole('button', { name: 'דילוג' }).click();
  await endMatch(pg);
  const s2 = await stored();
  assert(s2.match.history[0].sides[0].includes(joinedId), 'the match record has him');
  await pg.getByRole('button', { name: /לקבוצות/ }).click();
  assert(JSON.stringify(await sizes()) === '[4,4]', `after the match: ${await sizes()}`);
  assert((await pg.locator('.bench .member').count()) === 1, 'all full: the last one waits on the bench');
  assert(await pg.getByText('להחלפה: נוגעים בשחקן ואז במי שמתחלף איתו').isVisible(), 'swap hint with a bench');
  await pg.locator('.bench .member', { hasText: waiting }).click();
  await pg.locator('.team').first().locator('.member').first().click();
  assert((await pg.locator('.team .name').allInnerTexts()).includes(waiting), 'the waiting sub is swapped in');
  assert(JSON.stringify(await sizes()) === '[4,4]', `swap keeps sizes: ${await sizes()}`);
  await pg.context().close();
}

// 11c1. v44: three teams (14 at 5) — the waiting one reads "מחכה · מקבלת שחקן מהמפסידה", nothing else under the names.
{
  const pg = await (await browser.newContext({ viewport: { width: 360, height: 740 } })).newPage();
  pg.on('pageerror', (e) => errors.push(e.message));
  await pg.goto(base);
  await pg.getByRole('button', { name: 'לנסות עם סגל לדוגמה' }).click();
  await pg.getByRole('button', { name: 'ניקוי' }).click();
  for (let i = 0; i < 14; i++) await pg.locator('.attend label').nth(i).click();
  await pg.getByRole('radiogroup', { name: 'כמה בקבוצה' }).getByRole('radio', { name: '5' }).click();
  await pg.getByRole('button', { name: 'עושים כוחות' }).click(); await teamsLogin(pg);
  await pg.waitForSelector('.team');
  const lines = await pg.locator('.team .team-sub').allTextContents();
  assert(JSON.stringify(lines) === '["מחכה · מקבלת שחקן מהמפסידה"]', `3 teams: lines ${JSON.stringify(lines)}`);
  assert(!(await pg.locator('.team-pos').count()) && !(await pg.getByText(/כוח \d/).count()), '3 teams: strength or position counts shown');
  assert(await pg.getByRole('button', { name: 'מישהו הגיע?' }).isVisible() && await pg.getByRole('button', { name: 'מישהו עזב?' }).isVisible(), '3 teams: late/left wording');
  assert((await pg.evaluate(() => document.documentElement.scrollWidth)) <= 360, '3 teams: overflow at 360px');
  // The swap demo: two chips under the hint until the first real swap on this phone.
  assert((await pg.locator('.swap-demo .sd-chip').count()) === 2, 'swap demo: not shown on a first visit');
  await pg.locator('.team').nth(0).locator('.member').first().click();
  assert(!(await pg.locator('.swap-demo').count()), 'swap demo: still shown while a player is picked');
  await pg.locator('.team').nth(1).locator('.member').first().click();
  await pg.reload();
  await pg.waitForSelector('.team');
  assert(!(await pg.locator('.swap-demo').count()), 'swap demo: back after a real swap');
  await pg.context().close();
}

// 11c2. Several arrive at once (v38): 5×5 playing, three turn up → one tap, a new team of 3 waits outside.
{
  const pg = await (await browser.newContext({ viewport: { width: 390, height: 844 } })).newPage();
  pg.on('pageerror', (e) => errors.push(e.message));
  const stored = () => pg.evaluate(() => JSON.parse(localStorage.getItem(`kochot:group:${JSON.parse(localStorage.getItem('kochot:groups')).currentId}`)));
  await pg.goto(base);
  await pg.getByRole('button', { name: 'לנסות עם סגל לדוגמה' }).click();
  await pg.getByRole('button', { name: 'ניקוי' }).click();
  for (let i = 0; i < 10; i++) await pg.locator('.attend label').nth(i).click();
  await pg.getByRole('radiogroup', { name: 'כמה בקבוצה' }).getByRole('radio', { name: '5' }).click();
  await pg.getByRole('button', { name: 'עושים כוחות' }).click(); await teamsLogin(pg);
  await pg.waitForSelector('.team');
  await pg.getByRole('button', { name: /יאללה, למשחק/ }).click();
  await kick(pg);
  await pg.getByRole('button', { name: 'מישהו הגיע?' }).click();
  const sheet = pg.getByRole('dialog');
  for (let i = 0; i < 3; i++) await sheet.locator('.late-picks .member').nth(i).click();
  await sheet.getByRole('button', { name: 'נכנסים (3)' }).click();
  const said = await pg.locator('.toast').innerText();
  assert(said === 'נוצרה קבוצה 3 · ממתינה בתור', `late many: toast ${said}`);
  const s = await stored();
  const counts = [0, 0, 0, 0];
  s.result.assignment.forEach((t) => counts[t]++);
  assert(JSON.stringify(counts.slice(0, s.result.numTeams)) === '[5,5,3]', `late many: sizes ${counts}`);
  assert(s.result.subIds.length === 0, 'late many: nobody left on the bench');
  assert(JSON.stringify(s.match.onPitch) === '[0,1]' && JSON.stringify(s.match.queue) === '[2]', `late many: queue ${s.match.queue}`);
  assert(s.match.clock.running, 'late many: the clock keeps running');
  await pg.context().close();
}

// 11d. Bench add and leave cases (v15): 3×3 at 3-a-side, so a late "נכנס" is a sub (all full, v38);
// a sub joins a team on request (3×3 → 4×3); a sub who leaves is just removed; someone on the pitch
// leaves mid-match → the sub comes in now.
{
  const pg = await (await browser.newContext({ viewport: { width: 390, height: 844 } })).newPage();
  pg.on('pageerror', (e) => errors.push(e.message));
  const stored = () => pg.evaluate(() => JSON.parse(localStorage.getItem(`kochot:group:${JSON.parse(localStorage.getItem('kochot:groups')).currentId}`)));
  const sizes = () => pg.locator('.team').evaluateAll((cs) => cs.map((c) => c.querySelectorAll('.member').length));
  const wait = async (open) => {
    await pg.getByRole('button', { name: open }).click();
    const sheet = pg.getByRole('dialog');
    const name = (await sheet.locator('.late-picks .member').first().innerText()).trim();
    await sheet.locator('.late-picks .member').first().click();
    await sheet.getByRole('button', { name: /^נכנס$/ }).click();
    const said = await pg.locator('.toast').innerText();
    assert(said === `${name} מחכה בצד`, `bench: teams full, he waits: ${said}`);
    await pg.waitForSelector('.toast.show', { state: 'detached', timeout: 8000 }).catch(() => {});
    return name;
  };
  await pg.goto(base);
  await pg.getByRole('button', { name: 'לנסות עם סגל לדוגמה' }).click();
  await pg.getByRole('button', { name: 'ניקוי' }).click();
  for (let i = 0; i < 6; i++) await pg.locator('.attend label').nth(i).click();
  await pg.getByRole('radiogroup', { name: 'כמה בקבוצה' }).getByRole('radio', { name: '3' }).click();
  await pg.getByRole('button', { name: 'עושים כוחות' }).click(); await teamsLogin(pg);
  await pg.waitForSelector('.team');
  const first = await wait(/מישהו הגיע/);
  assert(!(await pg.getByRole('button', { name: 'להוסיף לקבוצה…' }).count()), 'bench add: not offered until a sub is tapped');
  await pg.locator('.bench .member', { hasText: first }).click();
  await pg.getByRole('button', { name: 'להוסיף לקבוצה…' }).click();
  assert((await pg.getByRole('dialog').locator('h2').innerText()) === `להוסיף את ${first} לקבוצה`, 'bench add: team step');
  await pg.getByRole('dialog').getByRole('button', { name: 'קבוצה 1' }).click();
  assert(JSON.stringify(await sizes()) === '[4,3]', `bench add: 3×3 → 4×3, got ${await sizes()}`);
  assert((await pg.locator('.bench .member').count()) === 0, 'bench add: off the bench');
  assert((await pg.getByText('הנוכחות או גודל הקבוצה השתנו').count()) === 0, 'bench add: not flagged as changed');
  const s1 = await stored();
  const firstId = s1.players.find((p) => p.name === first).id;
  assert(s1.result.gkOrder[0].at(-1) === firstId, 'bench add: last in the keeper order');
  // A sub who leaves: removed, one toast, no suggestion.
  const sub = await wait(/מישהו הגיע/);
  await pg.getByRole('button', { name: /מישהו עזב/ }).click();
  const sheet = pg.getByRole('dialog');
  await sheet.locator('.leave-team', { hasText: 'מחליפים' }).locator('.member', { hasText: sub }).click();
  await sheet.getByRole('button', { name: 'עזב', exact: true }).click();
  assert((await sheet.locator('.leave-case').innerText()) === 'מחליף', 'leave: sub case line');
  await sheet.getByRole('button', { name: 'כן, הוא עזב' }).click();
  assert(!(await pg.getByRole('dialog').count()), 'leave: a sub leaving offers nothing');
  assert((await pg.locator('.bench .member').count()) === 0, 'leave: the sub is gone');
  assert(JSON.stringify(await sizes()) === '[4,3]', `leave: teams untouched by a sub leaving, got ${await sizes()}`);
  // Mid-match, someone on the pitch leaves with a sub waiting: the sub comes in now.
  const sub2 = await wait(/מישהו הגיע/);
  await pg.getByRole('button', { name: /יאללה, למשחק/ }).click();
  await kick(pg);
  await pg.getByRole('button', { name: 'מישהו עזב?' }).click();
  const team2 = sheet.locator('.leave-team').filter({ hasText: 'קבוצה 2' });
  const gone = await team2.locator('.member').first().innerText();
  await team2.locator('.member').first().click();
  await sheet.getByRole('button', { name: 'עזב', exact: true }).click();
  assert((await sheet.locator('.leave-case').innerText()) === 'באמצע משחק · יש מחליף', `leave: live case line ${await sheet.locator('.leave-case').innerText()}`);
  await sheet.getByRole('button', { name: 'כן, הוא עזב' }).click();
  assert((await sheet.locator('h2').innerText()) === 'להכניס מחליף?', 'leave live: sub offered');
  assert(await sheet.getByRole('button', { name: 'משחקים חסר' }).isVisible(), 'leave live: "משחקים חסר"');
  assert(!(await sheet.getByText('⇄').count()), 'leave live: no swaps');
  await sheet.getByRole('button', { name: `${sub2} נכנס` }).click();
  const s2 = await stored();
  const sub2Id = s2.players.find((p) => p.name === sub2).id;
  assert(s2.result.assignment[s2.result.playerIds.indexOf(sub2Id)] === 1 && s2.result.subIds.length === 0, 'leave live: the sub is in team 2 now');
  assert(!s2.result.playerIds.includes(s2.players.find((p) => p.name === gone).id), 'leave live: he is out');
  assert(s2.match.clock.running, 'leave live: the clock keeps running');
  await pg.context().close();
}

// 11. Groups (logged in): two groups can't share a name; a second group starts empty and is a cloud
// group from the start (v13); switching back keeps the first one's roster.
await page.goto(base + '#home');
await page.getByRole('button', { name: /החלפת קבוצה/ }).click();
await page.getByRole('button', { name: /קבוצה חדשה/ }).click();
assert(!(await page.getByRole('dialog', { name: 'התחברות' }).count()), 'logged in: a new group needs no login');
await page.getByLabel('שם הקבוצה').fill('הקבוצה שלי');
await page.getByRole('button', { name: 'יצירה' }).click();
assert(await page.getByText('כבר יש קבוצה בשם הזה').isVisible(), 'groups: a duplicate name is refused');
await page.getByLabel('שם הקבוצה').fill('כדורגל בבסיס');
await page.getByRole('button', { name: 'יצירה' }).click();
assert(await page.getByRole('button', { name: /קבוצה: כדורגל בבסיס/ }).isVisible(), 'new group is open');
assert(await page.getByRole('button', { name: 'לנסות עם סגל לדוגמה' }).isVisible(), 'new group starts empty');
await page.waitForFunction(() => JSON.parse(localStorage.getItem('kochot:groups')).groups.every((g) => g.synced), null, { timeout: 5000 }).catch(() => {});
assert(cloud.calls.some((c) => c.rpc === 'create_group' && c.body.p_name === 'כדורגל בבסיס'), 'logged in: the new group is created on the server');
assert(await page.evaluate(() => JSON.parse(localStorage.getItem('kochot:groups')).groups.every((g) => g.synced && !g.upload)), 'logged in: both groups are cloud groups');
await page.getByRole('button', { name: /החלפת קבוצה/ }).click();
await page.getByRole('button', { name: /הקבוצה שלי/ }).click();
await page.getByRole('button', { name: 'השחקנים' }).click();
assert((await page.locator('.roster li').count()) === 23, 'first group keeps its 23 players');
await back();

// 12. Upgrade from the single-key storage (before groups): the data becomes "הקבוצה שלי".
const old = await (await browser.newContext({ viewport: { width: 390, height: 844 } })).newPage();
old.on('pageerror', (e) => errors.push(e.message));
await old.goto(base);
await old.evaluate(() => {
  localStorage.clear();
  localStorage.setItem(
    'kochot:v1',
    JSON.stringify({ version: 2, players: [{ id: 'x1', name: 'ותיק', attrs: { overall: 7 }, canGK: false, cards: [] }, { id: 'x2', name: 'סלע', attrs: { overall: 6 }, canGK: false, cards: ['rock', 'captain'] }], presentIds: ['x1'], dayAt: Date.now(), teamSize: 5, settings: {}, constraints: { together: [], apart: [] }, result: null, match: null }),
  );
});
await old.reload();
assert(await old.getByRole('button', { name: /קבוצה: הקבוצה שלי/ }).isVisible(), 'migrated group name');
assert(await old.getByText('ותיק').isVisible(), 'migrated player shown');
// v7 cards: the old 🧱 card is dropped (it becomes 🛡️), 'captain' is now ⭐ כוכב.
assert((await old.locator('[aria-label="כוכב"]').count()) === 1, 'old card ids load with the new names');
assert(!(await old.evaluate(() => localStorage.getItem('kochot:v1'))), 'old key moved');
// No network to Supabase without an account.
const sbCalls = [];
old.on('request', (r) => /supabase|accounts\.google\.com/.test(r.url()) && sbCalls.push(r.url()));
await old.reload();
await old.waitForTimeout(300);
assert(sbCalls.length === 0, `no Supabase or Google calls when logged out: ${sbCalls}`);

// 13. Swipe to delete on a touch phone: a real touch drag reveals "מחיקה", which asks first.
{
const mob = await (await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, locale: 'he-IL' })).newPage();
mob.on('pageerror', (e) => errors.push(e.message));
await mob.goto(base);
await mob.getByRole('button', { name: 'לנסות עם סגל לדוגמה' }).click();
await mob.getByRole('button', { name: 'השחקנים' }).click();
const cdp = await mob.context().newCDPSession(mob);
const touchDrag = async (x0, y0, x1, y1, steps = 12) => {
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: x0, y: y0 }] });
  for (let i = 1; i <= steps; i++) {
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: x0 + ((x1 - x0) * i) / steps, y: y0 + ((y1 - y0) * i) / steps }] });
    await mob.waitForTimeout(16);
  }
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await mob.waitForTimeout(300);
};
const rowOf = (n) => mob.locator('.roster li').filter({ has: mob.locator('.name', { hasText: new RegExp(`^${n}$`) }) });
const rosterCount = () => mob.locator('.roster li').count();
const before = await rosterCount();
// A vertical scroll over the list doesn't open a row.
await rowOf('אבי').scrollIntoViewIfNeeded();
const vbox = await mob.locator('.roster').boundingBox();
const y0 = await mob.evaluate(() => scrollY);
await touchDrag(200, Math.min(700, vbox.y + vbox.height - 20), 214, 300);
assert((await mob.locator('.swipe-row.revealed').count()) === 0, 'vertical scroll opened a row');
assert((await mob.evaluate(() => scrollY)) !== y0, 'vertical drag scrolled the page');
// Swipe toward the right (RTL trailing edge on the left): the red action shows.
const avi = rowOf('אבי');
// The first row: back to the top (scrolled into view it would sit under the sticky top bar).
await mob.evaluate(() => scrollTo(0, 0));
let box = await avi.boundingBox();
await touchDrag(box.x + 120, box.y + box.height / 2, box.x + 240, box.y + box.height / 2 + 4);
assert((await avi.locator('.swipe-action').isVisible()) && (await mob.locator('.swipe-row.revealed').count()) === 1, 'swipe reveals the delete action');
assert(!(await mob.locator('.sheet').count()), 'swiping does not open the edit sheet');
const actionBox = await avi.locator('.swipe-action').boundingBox();
assert(actionBox.x < box.x + 20, 'delete action is on the left (trailing edge in RTL)');
await mob.getByRole('button', { name: 'מחיקת אבי' }).tap();
assert(await mob.getByRole('dialog', { name: 'למחוק את אבי?' }).isVisible(), 'confirmation dialog');
await mob.locator('.sheet').getByRole('button', { name: 'מחיקה', exact: true }).tap();
assert((await rosterCount()) === before - 1 && !(await rowOf('אבי').count()), 'אבי deleted after confirming');
// A full swipe asks right away; cancelling keeps the player and closes the row.
const second = mob.locator('.roster li').nth(2);
const secondName = await second.locator('.name').textContent();
box = await second.boundingBox();
await touchDrag(box.x + 40, box.y + box.height / 2, box.x + 360, box.y + box.height / 2);
assert(await mob.getByRole('dialog', { name: `למחוק את ${secondName}?` }).isVisible(), 'full swipe asks to confirm');
await mob.getByRole('button', { name: 'ביטול' }).tap();
await mob.waitForTimeout(300);
assert((await rosterCount()) === before - 1 && (await mob.locator('.swipe-row.revealed').count()) === 0, 'cancel keeps the player and closes the row');
// Tapping a row still opens the edit sheet, and its delete asks too.
await second.locator('button.swipe-content, .swipe-content button').first().tap();
assert(await mob.getByRole('dialog', { name: secondName }).isVisible(), 'tap opens the edit sheet');
await mob.locator('.sheet').getByRole('button', { name: 'מחיקה', exact: true }).tap();
assert(await mob.getByRole('dialog', { name: `למחוק את ${secondName}?` }).isVisible(), 'edit sheet delete asks to confirm');
await mob.getByRole('button', { name: 'ביטול' }).tap();
assert((await rosterCount()) === before - 1, 'cancel from the edit sheet keeps the player');
// With teams made, the confirmation says the teams go too.
await mob.getByRole('button', { name: /^חזרה$/ }).tap();
await mob.getByRole('button', { name: 'עושים כוחות' }).tap(); await teamsLogin(mob);
await mob.waitForSelector('.team');
await mob.goto(base + '#players');
await mob.getByRole('button', { name: /^בני/ }).tap();
await mob.locator('.sheet').getByRole('button', { name: 'מחיקה', exact: true }).tap();
assert(await mob.getByText('הוא בכוחות של היום').isVisible(), 'confirmation mentions today\'s teams');
await mob.getByRole('button', { name: 'ביטול' }).tap();
}

// 14. Desktop mouse: no tip or red peek (v46), a mouse-drag swipe that keeps the name readable, and multi-select delete.
{
  const pc = await (await browser.newContext({ viewport: { width: 390, height: 844 } })).newPage();
  pc.on('pageerror', (e) => errors.push(e.message));
  await pc.goto(base);
  await pc.getByRole('button', { name: 'לנסות עם סגל לדוגמה' }).click();
  await pc.getByRole('button', { name: 'השחקנים' }).click();
  await pc.waitForTimeout(2200);
  assert(!(await pc.locator('.swipe-tip').count()) && !(await pc.locator('.swipe-row.nudge, .swipe-row.revealed').count()), 'no swipe tip and no red peek on the first row');
  const rows = pc.locator('.roster li');
  const total = await rows.count();
  // Mouse drag toward the right reveals the action; the name stays where it was.
  const row = rows.nth(1);
  await row.scrollIntoViewIfNeeded();
  const rb = await row.boundingBox();
  const nameBefore = await row.locator('.name').boundingBox();
  await pc.mouse.move(rb.x + 60, rb.y + rb.height / 2);
  await pc.mouse.down();
  for (let i = 1; i <= 12; i++) await pc.mouse.move(rb.x + 60 + i * 10, rb.y + rb.height / 2 + 1);
  await pc.mouse.up();
  await pc.waitForTimeout(350);
  assert((await pc.locator('.swipe-row.revealed').count()) === 1, 'mouse drag reveals the delete action');
  assert(!(await pc.locator('.sheet').count()), 'mouse drag does not open the edit sheet');
  const nameAfter = await row.locator('.name').boundingBox();
  assert(Math.abs(nameAfter.x + nameAfter.width - (nameBefore.x + nameBefore.width)) < 2 && nameAfter.x + nameAfter.width <= rb.x + rb.width + 1, 'the name stays in place when the row opens');
  const act = await row.locator('.swipe-action').boundingBox();
  assert(act.x <= rb.x + 1 && act.width >= 80, 'the action shows on the left');
  // A click elsewhere closes it.
  await pc.locator('.section-title h2').click();
  await pc.waitForTimeout(300);
  assert((await pc.locator('.swipe-row.revealed').count()) === 0, 'a click outside closes the row');
  // Select mode: rows toggle, swiping is off, the bar counts, one confirmation deletes them all.
  await pc.getByRole('button', { name: 'בחירה', exact: true }).click();
  // A mouse drag doesn't open the row in select mode (letting go on it is a click, which selects it).
  const r0 = await rows.nth(0).boundingBox();
  await pc.mouse.move(r0.x + 60, r0.y + r0.height / 2);
  await pc.mouse.down();
  for (let i = 1; i <= 12; i++) await pc.mouse.move(r0.x + 60 + i * 10, r0.y + r0.height / 2);
  await pc.mouse.up();
  await pc.waitForTimeout(300);
  assert((await pc.locator('.swipe-row.revealed').count()) === 0, 'no swiping in select mode');
  if (!(await rows.nth(0).locator('button[aria-pressed="true"]').count())) await rows.nth(0).locator('.swipe-content > button').click();
  const names = [await rows.nth(0).locator('.name').textContent()];
  for (const i of [2, 4]) {
    names.push(await rows.nth(i).locator('.name').textContent());
    await rows.nth(i).locator('.swipe-content > button').click();
  }
  assert(!(await pc.locator('.sheet').count()), 'a tap in select mode selects instead of editing');
  assert((await pc.locator('.select-count').innerText()) === 'נבחרו 3', 'bar counts the selection');
  assert((await rows.nth(0).locator('button[aria-pressed="true"]').count()) === 1, 'selected row is pressed');
  await pc.locator('.select-bar').getByRole('button', { name: 'מחיקה' }).click();
  const dlg = pc.getByRole('dialog', { name: 'למחוק 3 שחקנים?' });
  assert(await dlg.isVisible(), 'multi-delete confirmation');
  const listed = await dlg.locator('.confirm-names').innerText();
  assert(names.every((n) => listed.includes(n)), `confirmation lists the names: ${listed}`);
  await dlg.getByRole('button', { name: 'מחיקת 3 שחקנים' }).click();
  assert((await rows.count()) === total - 3, 'three players deleted');
  assert((await pc.locator('.select-bar').count()) === 0, 'select mode ends after deleting');
  assert(!(await pc.locator('.toast.show').count()), 'no toast after multi-delete (the list shows it)');
  // "בחירת הכול" then cancel leaves everyone.
  await pc.getByRole('button', { name: 'בחירה', exact: true }).click();
  await pc.getByRole('button', { name: 'בחירת הכול' }).click();
  assert((await pc.locator('.select-count').innerText()) === `נבחרו ${total - 3}`, 'select all');
  await pc.locator('.select-bar').getByRole('button', { name: 'ביטול' }).click();
  assert((await rows.count()) === total - 3 && (await pc.locator('.select-bar').count()) === 0, 'cancel keeps everyone');
  // Folds: the nested "דירוג מפורט מתקדם" chevron points down while "עוד על השחקן" is open.
  await openAdd(pc);
  await pc.getByText('עוד על השחקן').click();
  await pc.waitForTimeout(300); // the chevron turns with a short transition
  const rot = (sel) => pc.locator(sel).evaluate((el) => getComputedStyle(el, '::after').transform);
  assert((await rot('form.add details.more > summary')) !== (await rot('form.add details.detailed > summary')), 'open and closed folds have different chevrons');
}

// 15. Match length (v5) on a touch phone, with the sound code broken on purpose: the first tap on
// "יאללה, למשחק" still starts the clock (sounds can never block it); the length sheet changes this match
// and the default, ±1 only this match, it survives a reload, and "בלי טיימר" counts up.
{
  const tctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, locale: 'he-IL' });
  await tctx.addInitScript(() => {
    AudioContext.prototype.createDynamicsCompressor = () => {
      throw new Error('no compressor');
    };
  });
  const tp = await tctx.newPage();
  tp.on('pageerror', (e) => errors.push(`match length: ${e.message}`));
  const stored = () => tp.evaluate(() => JSON.parse(localStorage.getItem(`kochot:group:${JSON.parse(localStorage.getItem('kochot:groups')).currentId}`)));
  await tp.goto(base);
  await tp.getByRole('button', { name: 'לנסות עם סגל לדוגמה' }).tap();
  await tp.getByRole('button', { name: 'עושים כוחות' }).tap(); await teamsLogin(tp);
  await tp.getByRole('button', { name: /יאללה, למשחק/ }).tap();
  assert(await tp.getByRole('button', { name: /עצירה/ }).isVisible(), 'first tap on "יאללה, למשחק" starts the clock even if sound fails');
  const chip = tp.getByRole('button', { name: /^אורך המשחק/ });
  assert((await chip.innerText()).includes('8 דק׳'), `length chip shows the default: ${await chip.innerText()}`);
  await tp.locator('.clock').tap(); // the clock opens the sheet too
  const sheet = tp.getByRole('dialog');
  await sheet.getByRole('radio', { name: '5' }).tap();
  assert((await stored()).settings.matchMinutes === 5, 'picked length saved as the default');
  await sheet.getByRole('button', { name: '+1 דק׳' }).tap();
  assert((await stored()).settings.matchMinutes === 5, '+1 changes this match only');
  await sheet.getByRole('button', { name: 'אישור' }).tap();
  assert(/^5:\d\d$/.test(await tp.locator('.clock').innerText()), `6-minute match shows 5:xx: ${await tp.locator('.clock').innerText()}`);
  await tp.reload();
  await tp.waitForSelector('.clock');
  assert(/6 דק׳\s*\+1/.test(await chip.innerText()), `added time survives a reload: ${await chip.innerText()}`);
  await chip.tap();
  await sheet.locator('label.toggle').tap();
  assert((await stored()).settings.matchNoLimit === true, '"no timer" saved as the default');
  await sheet.getByRole('button', { name: 'אישור' }).tap();
  assert((await chip.innerText()).includes('בלי הגבלת זמן'), 'no-timer chip');
  assert(/^0:\d\d$/.test(await tp.locator('.clock').innerText()), `no timer counts up: ${await tp.locator('.clock').innerText()}`);
  await endMatch(tp);
  // A 0–0 now asks about penalties first (v5): pick a winner.
  if (await tp.locator('.pens-team').count()) await tp.locator('.pens-team').first().tap();
  else if (await sheet.isVisible()) await sheet.getByRole('button', { name: /יוצא(ים|ת)$/ }).first().tap();
  assert((await chip.innerText()).includes('בלי הגבלת זמן'), 'next match has no timer either');
  await chip.tap();
  await sheet.locator('label.toggle').tap();
  await sheet.getByRole('button', { name: 'אישור' }).tap();
  assert((await chip.innerText()).trim().endsWith('5 דק׳'), `timer back at the default: ${await chip.innerText()}`);
  await tctx.close();
}

// 16. Add to home screen (v6): never on the first use; from the second use (12+ hours later) a card
// on the main screen with Safari's steps on iPhone; "אחר כך" waits a week, "לא להציג שוב" is for good;
// never while a match clock runs; never when opened from the home screen; Chrome's prompt is one tap.
{
  const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1';
  const INSTA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Instagram 350.0.0.0.0';
  const phone = (ua, init) => async () => {
    const c = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, locale: 'he-IL', ...(ua ? { userAgent: ua } : {}) });
    if (init) await c.addInitScript(init);
    const p = await c.newPage();
    p.on('pageerror', (e) => errors.push(`install: ${e.message}`));
    return [c, p];
  };
  const flags = (p) => p.evaluate(() => JSON.parse(localStorage.getItem('kochot:install')));
  // Pretend the current use began 13 hours ago, so the next open is a new use.
  const nextUse = async (p, patch = {}) => {
    await p.evaluate((patch) => {
      const f = JSON.parse(localStorage.getItem('kochot:install'));
      localStorage.setItem('kochot:install', JSON.stringify({ ...f, useAt: Date.now() - 13 * 3600e3, ...patch }));
    }, patch);
    await p.reload();
    await p.waitForSelector('.hero');
  };
  const card = (p) => p.locator('.install-card');

  const [ic, ip] = await phone(IPHONE)();
  await ip.goto(base);
  await ip.getByRole('button', { name: 'לנסות עם סגל לדוגמה' }).tap();
  await ip.reload();
  await ip.waitForSelector('.hero');
  assert((await card(ip).count()) === 0, 'install: not shown on the first use');
  assert((await flags(ip)).uses === 1, `install: first use counted once (${(await flags(ip)).uses})`);
  await nextUse(ip);
  assert((await flags(ip)).uses === 2, 'install: second use counted');
  assert(await card(ip).isVisible(), 'install: shown on the second use');
  assert(await card(ip).getByText(/הוספה למסך הבית״ ואז/).isVisible(), 'install: iPhone shows the Safari steps');
  assert((await card(ip).getByRole('img', { name: 'שיתוף' }).count()) === 1, 'install: the share icon is drawn');
  assert((await card(ip).getByRole('button', { name: 'התקנה' }).count()) === 0, 'install: no install button on iOS');
  // The card sits in the page flow: it never covers the big button.
  const cardBox = await card(ip).boundingBox();
  const heroBtn = await ip.getByRole('button', { name: 'עושים כוחות' }).boundingBox();
  assert(cardBox.y + cardBox.height <= heroBtn.y, 'install: card above the main button, not over it');
  await card(ip).getByRole('button', { name: 'אחר כך' }).tap();
  assert((await card(ip).count()) === 0, 'install: "later" hides it');
  await nextUse(ip);
  assert((await card(ip).count()) === 0, 'install: "later" remembered on the next use');
  const later = await flags(ip);
  assert(later.snoozeUntil - Date.now() > 6.9 * 864e5, 'install: "later" waits about a week');
  await nextUse(ip, { snoozeUntil: Date.now() - 1 });
  assert(await card(ip).isVisible(), 'install: back after the week');
  // Never while a match clock runs (back on the main screen during the match).
  await ip.getByRole('button', { name: 'עושים כוחות' }).tap(); await teamsLogin(ip);
  await ip.getByRole('button', { name: /יאללה, למשחק/ }).tap();
  await kick(ip);
  await ip.goto(base + '#home');
  await ip.waitForSelector('.hero');
  assert((await card(ip).count()) === 0, 'install: hidden while the match clock runs');
  await ip.getByRole('button', { name: /חזרה למשחק/ }).tap();
  await ip.getByRole('button', { name: /עצירה/ }).tap();
  await ip.goto(base + '#home');
  await ip.waitForSelector('.hero');
  assert(await card(ip).isVisible(), 'install: back once the clock is paused');
  await card(ip).getByRole('button', { name: 'לא להציג שוב' }).tap();
  await nextUse(ip, { snoozeUntil: 0 });
  assert((await card(ip).count()) === 0 && (await flags(ip)).never === true, 'install: "never" remembered');
  // The help screen keeps the steps ("איך מוסיפים למסך הבית?"); Settings no longer has them.
  await ip.goto(base + '#help/install');
  assert(await ip.locator('#help-install .install-settings').getByText(/הוספה למסך הבית״ ואז/).isVisible(), 'install: steps in the help screen');
  await ic.close();

  // An in-app browser on iOS: open in Safari first.
  const [nc, np] = await phone(INSTA)();
  await np.goto(base);
  await np.getByRole('button', { name: 'לנסות עם סגל לדוגמה' }).tap();
  await nextUse(np);
  assert(await card(np).getByText(/נפתח בתוך אינסטגרם/).isVisible(), 'install: Instagram on iOS says open in Safari');
  await nc.close();

  // Opened from the home screen: never.
  const [sc, sp] = await phone(IPHONE, () => {
    Object.defineProperty(navigator, 'standalone', { value: true, configurable: true });
  })();
  await sp.goto(base);
  await sp.getByRole('button', { name: 'לנסות עם סגל לדוגמה' }).tap();
  await nextUse(sp);
  assert((await flags(sp)).uses === 2 && (await card(sp).count()) === 0, 'install: never shown when already installed');
  await sp.goto(base + '#help/install');
  assert(await sp.getByText('כוחות פתוחה ממסך הבית').isVisible(), 'install: help says it is installed');
  await sc.close();

  // Android Chrome: the captured prompt is one tap.
  const [ac, ap] = await phone(null)();
  await ap.goto(base);
  await ap.getByRole('button', { name: 'לנסות עם סגל לדוגמה' }).tap();
  await nextUse(ap);
  assert((await card(ap).count()) === 0, 'install: no card on Android without an install prompt');
  await ap.evaluate(() => {
    const e = new Event('beforeinstallprompt', { cancelable: true });
    e.prompt = async () => {
      window.__prompted = true;
    };
    e.userChoice = Promise.resolve({ outcome: 'accepted' });
    window.dispatchEvent(e);
  });
  await card(ap).getByRole('button', { name: 'התקנה' }).tap();
  await ap.waitForFunction(() => window.__prompted);
  await ap.waitForFunction(() => JSON.parse(localStorage.getItem('kochot:install')).installed === true);
  assert((await card(ap).count()) === 0, 'install: card gone after installing');
  await ac.close();
}

// Help screen: "?" in the top bar, a question opens, and the icon legend lists every card
// (read from the add form's chips, so this doesn't need updating when the cards change).
{
  const hp = await (await browser.newContext({ viewport: { width: 390, height: 844 }, locale: 'he-IL' })).newPage();
  hp.on('pageerror', (e) => errors.push(`help: ${e.message}`));
  await hp.goto(base);
  await hp.getByRole('button', { name: 'לנסות עם סגל לדוגמה' }).click();
  await hp.getByRole('button', { name: 'השחקנים' }).click();
  await openAdd(hp);
  await hp.getByText('עוד על השחקן').click();
  const chipNames = (sel) => hp.locator(sel).evaluateAll((bs) => bs.map((b) => [b.querySelector('.card-emoji')?.textContent ?? '', [...b.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent).join('').trim()]));
  const cards = await chipNames('form.add .card-group .card-chip');
  const positions = await chipNames('form.add .pos-picker .card-chip');
  assert(cards.length >= 6 && positions.length >= 4, `help: read ${cards.length} cards and ${positions.length} positions from the add form`);
  await closeAdd(hp);
  await hp.getByRole('button', { name: /^חזרה$/ }).click();
  await hp.getByRole('button', { name: 'שאלות ותשובות' }).click();
  assert(hp.url().endsWith('#help'), 'help: top bar "?" opens #help');
  // Answers that point to a setting open it: "מי עם מי" unfolds that section, the draw rule goes to משחק.
  await hp.locator('details.help-q summary', { hasText: 'מי עם מי' }).click();
  await hp.getByRole('button', { name: 'להגדרת מי עם מי' }).click();
  assert(hp.url().endsWith('#settings/rules') && (await hp.locator('#set-rules').getAttribute('open')) !== null, 'help: "מי עם מי" opens its settings section');
  await hp.goto(base + '#help');
  await hp.locator('details.help-q summary', { hasText: 'מה קורה בתיקו?' }).click();
  await hp.getByRole('button', { name: 'לשינוי' }).click();
  assert(hp.url().endsWith('#settings/game') && (await hp.locator('#set-game').isVisible()), 'help: the draw answer opens the game settings');
  await hp.goto(base + '#help');
  assert((await hp.locator('details.help-q[open]').count()) === 0, 'help: questions start folded');
  const q = hp.locator('details.help-q').filter({ hasText: 'מה קורה בתיקו?' });
  await q.locator('summary').click();
  assert(await q.getByText('2 דקות תוספת', { exact: false }).isVisible(), 'help: a question opens with its answer');
  await hp.locator('details.help-q summary', { hasText: /^חוזקות$/ }).click();
  await hp.locator('details.help-q summary', { hasText: /^חולשות$/ }).click();
  const ratingQs = await hp.locator('details.help-q summary').allInnerTexts();
  assert(!ratingQs.some((t) => /^עמדות$|רמה מ/.test(t.trim())), 'help: rating group keeps only strengths and weaknesses');
  const legend = await hp.locator('.legend li').evaluateAll((ls) => ls.map((l) => [l.querySelector('.legend-emoji')?.textContent ?? '', l.querySelector('strong')?.textContent ?? '']));
  const has = ([e, n]) => legend.some(([le, ln]) => le === e && ln === n);
  const missing = cards.filter((c) => !has(c));
  assert(!missing.length, `help: legend is missing ${missing.map((m) => m.join(' ')).join(', ')}`);
  // Search narrows the list and opens the matches.
  await hp.getByLabel('חיפוש בשאלות').fill('פנדלים');
  assert((await hp.locator('details.help-q').count()) < 10 && (await hp.locator('details.help-q[open]').count()) > 0, 'help: search filters and opens matches');
  // Back returns home; Settings has a row; the teams screen's score "?" opens that question.
  await hp.getByRole('button', { name: /^חזרה$/ }).click();
  await hp.getByRole('button', { name: 'הגדרות' }).click();
  await hp.locator('.help-link').click();
  await hp.getByRole('button', { name: /^חזרה$/ }).click();
  assert(hp.url().endsWith('#settings'), 'help: back goes to Settings when opened from there');
  await hp.getByRole('button', { name: /^חזרה$/ }).click();
  await hp.getByRole('button', { name: 'עושים כוחות' }).click(); await teamsLogin(hp);
  await hp.waitForSelector('.team');
  await hp.getByRole('button', { name: 'מה זה מדד האיזון?' }).click();
  assert(await hp.locator('#help-score[open]').isVisible(), 'help: score "?" opens the score question');
  await hp.getByRole('button', { name: 'לקבוצות' }).click();
  assert(hp.url().endsWith('#teams'), 'help: back returns to the teams');
  await hp.context().close();
}

// Settings → מראה: a small sample right under the colours follows the chosen main colour at once.
{
  const lp = await (await browser.newContext({ viewport: { width: 390, height: 844 }, locale: 'he-IL' })).newPage();
  lp.on('pageerror', (e) => errors.push(`look: ${e.message}`));
  await lp.goto(base);
  await lp.getByRole('button', { name: 'לנסות עם סגל לדוגמה' }).click();
  await lp.goto(base + '#settings');
  await lp.locator('#set-look summary').click();
  const sample = lp.locator('.look-preview');
  await sample.waitFor();
  const bg = () => sample.locator('.btn-primary').evaluate((b) => getComputedStyle(b).backgroundColor);
  const before = await bg();
  await lp.getByRole('radio', { name: 'כחול' }).click();
  await lp.waitForTimeout(600); // the button's colour has a short transition
  const after = await bg();
  const tick = await sample.locator('.look-tick').evaluate((t) => getComputedStyle(t).backgroundColor);
  assert(before !== after && after === 'rgb(31, 95, 204)' && tick === after, `look: sample follows the main colour (${before} -> ${after}, tick ${tick})`);
  await lp.context().close();
}

// QA pass (v8): a re-split from the teams screen's "changed" banner asks before ending a live evening;
// a phone that kept the app open overnight starts the new day when it comes back to the screen;
// one imported player is "שחקן אחד".
{
  const qc = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, locale: 'he-IL' });
  const qp = await qc.newPage();
  qp.on('pageerror', (e) => errors.push(`qa: ${e.message}`));
  await qp.clock.install();
  const stored = () => qp.evaluate(() => JSON.parse(localStorage.getItem(`kochot:group:${JSON.parse(localStorage.getItem('kochot:groups')).currentId}`)));
  await qp.goto(base);
  await qp.getByRole('button', { name: 'לנסות עם סגל לדוגמה' }).tap();
  await qp.goto(base + '#players');
  await qp.getByRole('button', { name: /ייבוא רשימה/ }).tap();
  await qp.getByLabel('רשימת שחקנים').fill('יחיד 6');
  assert((await qp.locator('.sheet .preview p').first().innerText()) === 'שחקן אחד מוכן', 'qa: one player ready (singular)');
  await qp.getByRole('button', { name: 'הוספת שחקן אחד' }).tap();
  assert(await qp.getByText('נוסף שחקן אחד').isVisible(), 'qa: one player added (singular)');
  await qp.goto(base + '#home');
  await qp.getByRole('button', { name: /^כולם$/ }).tap();
  await qp.locator('.attend label', { hasText: 'יחיד' }).tap();
  await qp.getByRole('button', { name: 'עושים כוחות' }).tap(); await teamsLogin(qp);
  await qp.waitForSelector('.team');
  await qp.getByRole('button', { name: /יאללה, למשחק/ }).tap();
  await qp.getByRole('button', { name: '+ גול' }).first().tap();
  await qp.getByRole('button', { name: 'דילוג' }).tap();
  await endMatch(qp);
  // Someone is unticked at home instead of "עזב באמצע": the teams screen offers a re-split, which asks first.
  // (Ticking someone new during an evening opens "in now or wait" instead — checked in step 17.)
  await qp.goto(base + '#home');
  await qp.locator('.attend li', { has: qp.locator('input:checked') }).first().locator('label').tap();
  await qp.goto(base + '#teams');
  await qp.locator('.notice').getByRole('button', { name: 'חלוקה מחדש' }).tap();
  const ask = qp.getByRole('dialog', { name: 'לחלק מחדש?' });
  assert(await ask.isVisible(), 'qa: re-split during an evening asks first');
  assert(/משחק אחד/.test(await ask.innerText()), 'qa: the question says what is saved');
  await ask.getByRole('button', { name: 'ביטול' }).tap();
  assert((await stored()).match?.history.length === 1, 'qa: cancelling keeps the evening');
  // The app stays open; 13 hours later the phone shows it again (no reload).
  await qp.clock.fastForward(13 * 3600e3);
  await qp.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await qp.waitForTimeout(100);
  const later = await stored();
  assert(later.presentIds.length === 0 && !later.match && !later.result && later.history.length === 1, `qa: new day on return: ${later.presentIds.length} present, history ${later.history.length}`);
  assert(await qp.getByRole('button', { name: /כמו בפעם הקודמת/ }).isVisible(), 'qa: main screen offers "same as last time" after the new day');
  await qc.close();
}

// 17. During an evening: ticking someone at home opens "מי הגיע?" with him picked; "נכנס" places him
// (no reshuffle), and a re-roll asks first.
{
  const ev = await (await browser.newContext({ viewport: { width: 390, height: 844 } })).newPage();
  ev.on('pageerror', (e) => errors.push(e.message));
  await ev.goto(base);
  await ev.getByRole('button', { name: 'לנסות עם סגל לדוגמה' }).click();
  const first = ev.locator('ul.attend li').first();
  const who = (await first.locator('.name').innerText()).trim();
  if (await first.locator('input').isChecked()) await first.locator('label').click(); // he isn't here yet
  await ev.getByRole('button', { name: 'עושים כוחות' }).click(); await teamsLogin(ev);
  await ev.waitForSelector('.team');
  await ev.getByRole('button', { name: /יאללה, למשחק/ }).click();
  await endMatch(ev);
  if (await ev.locator('.pens-team').count()) await ev.locator('.pens-team').first().click();
  await ev.goto(base + '#home');
  await ev.locator('ul.attend li').first().locator('label').click();
  assert(await ev.getByRole('dialog', { name: 'מי הגיע?' }).locator('.member.sel', { hasText: who }).isVisible(), 'evening: ticking someone at home opens the late sheet with him picked');
  await ev.getByRole('dialog', { name: 'מי הגיע?' }).getByRole('button', { name: 'נכנס', exact: true }).click();
  const filled = ev.getByRole('dialog', { name: 'הקבוצות התמלאו' });
  if (await filled.count()) await filled.getByRole('button', { name: 'להשאיר ככה' }).click();
  await ev.goto(base + '#teams');
  assert((await ev.locator('.stale, .notice', { hasText: 'השתנ' }).count()) === 0, 'evening: no re-split banner after a late tick');
  assert(await ev.locator('.team, .bench').getByText(who, { exact: true }).first().isVisible(), 'evening: he is on the teams screen (a team or the bench)');
  await ev.getByRole('button', { name: /הגרלה מחדש/ }).click();
  assert(await ev.getByRole('dialog', { name: 'להגריל מחדש?' }).isVisible(), 'evening: re-roll asks first');
  await ev.getByRole('dialog').getByRole('button', { name: 'ביטול' }).click();
  await ev.context().close();
}

// 17b. Guests (v23): an organizer adds a guest at check-in (name + level) → he's in tonight's teams →
// after the evening (next day) he's not on the check-in list but folded under "מזדמנים" → one tap
// brings him back for tonight; "להפוך לקבוע" makes him a regular.
{
  const gp = await (await browser.newContext({ viewport: { width: 390, height: 844 } })).newPage();
  gp.on('pageerror', (e) => errors.push(`guests: ${e.message}`));
  const stored = () => gp.evaluate(() => JSON.parse(localStorage.getItem(`kochot:group:${JSON.parse(localStorage.getItem('kochot:groups')).currentId}`)));
  await gp.goto(base);
  await gp.getByRole('button', { name: 'לנסות עם סגל לדוגמה' }).click();
  await gp.locator('.list-foot').getByRole('button', { name: 'אורח' }).click();
  const dlg = gp.getByRole('dialog', { name: 'אורח' });
  await dlg.getByPlaceholder('שם').fill('Zed');
  await pickLevel(dlg, 7);
  await dlg.getByRole('button', { name: 'הוספה' }).click();
  const g = (await stored()).players.find((p) => p.name === 'Zed');
  assert(g?.occasional === true && g.attrs.overall === 7, `guest: stored as a guest at level 7 (${JSON.stringify(g)})`);
  assert(await gp.locator('ul.attend li', { hasText: 'Zed' }).locator('input').isChecked(), 'guest: checked in for tonight');
  await gp.getByRole('button', { name: 'עושים כוחות' }).click(); await teamsLogin(gp);
  await gp.waitForSelector('.team');
  const r = (await stored()).result;
  assert([...r.playerIds, ...r.subIds].includes(g.id), 'guest: in tonight’s teams');
  await gp.getByRole('button', { name: /יאללה, למשחק/ }).click();
  await endMatch(gp);
  if (await gp.locator('.pens-team').count()) await gp.locator('.pens-team').first().click();
  await gp.getByRole('button', { name: 'סיום הערב' }).click();
  await gp.locator('.sheet').getByRole('button', { name: 'סיום הערב' }).click();
  const hist = (await stored()).history;
  assert(hist[0]?.players.some((p) => p.id === g.id && p.name === 'Zed'), 'guest: his name is in the evening record');
  // The next game day.
  await gp.evaluate(() => {
    const key = `kochot:group:${JSON.parse(localStorage.getItem('kochot:groups')).currentId}`;
    const st = JSON.parse(localStorage.getItem(key));
    st.dayAt = Date.now() - 13 * 3600 * 1000;
    localStorage.setItem(key, JSON.stringify(st));
  });
  await gp.goto(base + '#home');
  await gp.reload();
  assert((await gp.locator('ul.attend li', { hasText: 'Zed' }).count()) === 0, 'guest: not on the check-in list after the evening');
  await gp.getByRole('button', { name: /כמו בפעם הקודמת/ }).click();
  assert(!(await stored()).presentIds.includes(g.id), 'guest: "same as last time" does not bring him back');
  await gp.goto(base + '#players');
  assert((await gp.locator('.roster:not(details .roster) li', { hasText: 'Zed' }).count()) === 0, 'guest: not in the main roster');
  await gp.getByText('מזדמנים (1)').click();
  await gp.locator('details.guests li', { hasText: 'Zed' }).getByRole('button', { name: 'הגיע', exact: true }).click();
  assert((await stored()).presentIds.includes(g.id), 'guest: one tap marks him here tonight');
  await gp.goto(base + '#home');
  assert(await gp.locator('ul.attend li', { hasText: 'Zed' }).locator('input').isChecked(), 'guest: back on the check-in list');
  await gp.goto(base + '#players');
  if (!(await gp.locator('details.guests').evaluate((d) => d.open))) await gp.getByText('מזדמנים (1)').click();
  await gp.locator('details.guests li', { hasText: 'Zed' }).locator('.guest-row > button').first().click();
  await gp.getByRole('button', { name: 'להפוך לקבוע' }).click();
  const after = (await stored()).players.find((p) => p.id === g.id);
  assert(after && !after.occasional, 'guest: "להפוך לקבוע" makes him a regular');
  assert((await gp.locator('details.guests').count()) === 0, 'guest: no "מזדמנים" section once nobody is a guest');
  await gp.context().close();
}

// 17b2. A regular added by a player waits for an organizer: the organizer's doc has two such players
// (occasional + pendingRegular) → "ממתין לאישור" on top of the players screen and a dot on the players
// button → "לאשר כקבוע" makes one a regular (not under "מזדמנים"), "להשאיר אורח" keeps the other a guest.
{
  const pp = await (await browser.newContext({ viewport: { width: 390, height: 844 } })).newPage();
  pp.on('pageerror', (e) => errors.push(`pending: ${e.message}`));
  const stored = () => pp.evaluate(() => JSON.parse(localStorage.getItem(`kochot:group:${JSON.parse(localStorage.getItem('kochot:groups')).currentId}`)));
  await pp.goto(base);
  await pp.getByRole('button', { name: 'לנסות עם סגל לדוגמה' }).click();
  await pp.evaluate(() => {
    const key = `kochot:group:${JSON.parse(localStorage.getItem('kochot:groups')).currentId}`;
    const st = JSON.parse(localStorage.getItem(key));
    const at = (id, name) => ({ id, name, attrs: { overall: 6, stamina: 6, passing: 6, dribbling: 6, shooting: 6, defense: 6, teamwork: 6, leadership: 6 }, canGK: false, cards: [], occasional: true, pendingRegular: true });
    st.players.push(at('pend1', 'Neo'), at('pend2', 'Trin'));
    localStorage.setItem(key, JSON.stringify(st));
  });
  await pp.reload();
  assert(await pp.getByRole('button', { name: 'השחקנים · ממתין לאישור' }).isVisible(), 'pending: no mark on the players button');
  await pp.getByRole('button', { name: 'השחקנים · ממתין לאישור' }).click();
  const box = pp.getByRole('region', { name: 'ממתין לאישור' });
  await box.waitFor({ timeout: 3000 });
  assert((await box.locator('li').count()) === 2, 'pending: both listed');
  await box.locator('li', { hasText: 'Neo' }).getByRole('button', { name: 'לאשר כקבוע' }).click();
  await box.locator('li', { hasText: 'Trin' }).getByRole('button', { name: 'להשאיר אורח' }).click();
  assert((await box.count()) === 0, 'pending: the block is still shown after both were decided');
  const st = await stored();
  const neo = st.players.find((p) => p.id === 'pend1');
  const trin = st.players.find((p) => p.id === 'pend2');
  assert(neo && !neo.occasional && !neo.pendingRegular, `pending: approve → a regular (${JSON.stringify(neo)})`);
  assert(trin?.occasional === true && !trin.pendingRegular, `pending: keep → still a guest (${JSON.stringify(trin)})`);
  assert((await pp.locator('.roster:not(details .roster) li', { hasText: 'Neo' }).count()) === 1, 'pending: approved not in the main roster');
  assert((await pp.locator('details.guests li', { hasText: 'Neo' }).count()) === 0, 'pending: approved still under מזדמנים');
  assert((await pp.locator('details.guests li', { hasText: 'Trin' }).count()) === 1, 'pending: kept not under מזדמנים');
  await pp.goto(base + '#home');
  assert(await pp.getByRole('button', { name: 'השחקנים', exact: true }).isVisible(), 'pending: the mark stays after deciding');
  await pp.context().close();
}

// 17c. Several leave at once: two players picked in "עזב באמצע" → "2 עזבו" → both are off the teams and
// tonight's attendance in one step; one of them comes back through "הגיע מאוחר".
{
  const lp = await (await browser.newContext({ viewport: { width: 390, height: 844 } })).newPage();
  lp.on('pageerror', (e) => errors.push(`leave many: ${e.message}`));
  const stored = () => lp.evaluate(() => JSON.parse(localStorage.getItem(`kochot:group:${JSON.parse(localStorage.getItem('kochot:groups')).currentId}`)));
  await lp.goto(base);
  await lp.getByRole('button', { name: 'לנסות עם סגל לדוגמה' }).click();
  await lp.getByRole('button', { name: 'עושים כוחות' }).click(); await teamsLogin(lp);
  await lp.waitForSelector('.team');
  await lp.getByRole('button', { name: /מישהו עזב/ }).click();
  const sheet = lp.getByRole('dialog');
  const teams = sheet.locator('.leave-team').filter({ hasNotText: 'מחליפים' });
  const a = (await teams.nth(0).locator('.member').first().innerText()).trim();
  const b = (await teams.nth(1).locator('.member').first().innerText()).trim();
  await teams.nth(0).locator('.member').first().click();
  await teams.nth(1).locator('.member').first().click();
  await sheet.getByRole('button', { name: '2 עזבו' }).click();
  if (await lp.getByRole('button', { name: 'להשאיר ככה' }).count()) await lp.getByRole('button', { name: 'להשאיר ככה' }).click();
  const s1 = await stored();
  const idOf = (n) => s1.players.find((p) => p.name === n).id;
  const tonight = [...s1.result.playerIds, ...s1.result.subIds];
  assert(!tonight.includes(idOf(a)) && !tonight.includes(idOf(b)), `leave many: ${a} and ${b} still on the teams`);
  assert(!s1.presentIds.includes(idOf(a)) && !s1.presentIds.includes(idOf(b)), 'leave many: still in tonight’s attendance');
  assert((await lp.getByText('הנוכחות או גודל הקבוצה השתנו').count()) === 0, 'leave many: flagged as changed since the split');
  await lp.getByRole('button', { name: /מישהו הגיע/ }).click();
  await lp.getByRole('dialog').locator('.late-picks .member', { hasText: a }).click();
  await lp.getByRole('button', { name: /^נכנס$/ }).click();
  if (await lp.getByRole('button', { name: 'להשאיר ככה' }).count()) await lp.getByRole('button', { name: 'להשאיר ככה' }).click();
  const s2 = await stored();
  assert(s2.result.playerIds.includes(idOf(a)) && s2.presentIds.includes(idOf(a)), `leave many: ${a} came back`);
  assert(![...s2.result.playerIds, ...s2.result.subIds].includes(idOf(b)), `leave many: ${b} is still out`);
  console.log(`left together: ${a}, ${b}; ${a} came back`);
  await lp.context().close();
}

// Shuffle (organizer): between matches a quiet "שאפל"; after 2 wins in a row "…ניצחו 2 ברצף. לעשות שאפל?"
// ("לא עכשיו" hides it for this match end, also after a reload; again at 4 wins, not at 3) → "שאפל" → new teams from tonight's players; the matches
// played are saved as their own record with the old teams; the next part shares the night (one
// evening in all-time).
{
  const sp = await (await browser.newContext({ viewport: { width: 390, height: 844 } })).newPage();
  sp.on('pageerror', (e) => errors.push(`shuffle: ${e.message}`));
  const stored = () => sp.evaluate(() => JSON.parse(localStorage.getItem(`kochot:group:${JSON.parse(localStorage.getItem('kochot:groups')).currentId}`)));
  const parts = (r) => Array.from({ length: r.numTeams }, (_, t) => r.playerIds.filter((_, i) => r.assignment[i] === t).sort().join(',')).sort().join('|');
  const win = async () => {
    await kick(sp);
    await sp.getByRole('button', { name: '+ גול' }).first().click();
    await sp.getByRole('dialog').getByRole('button', { name: 'דילוג' }).click();
    await endMatch(sp);
  };
  const suggestion = () => sp.locator('.notice', { hasText: 'לעשות שאפל?' });
  await sp.goto(base);
  await sp.getByRole('button', { name: 'לנסות עם סגל לדוגמה' }).click();
  await sp.getByRole('button', { name: 'עושים כוחות' }).click(); await teamsLogin(sp);
  await sp.waitForSelector('.team');
  await sp.getByRole('button', { name: /יאללה, למשחק/ }).click();
  assert(!(await sp.getByRole('button', { name: 'שאפל' }).count()), 'shuffle: offered before any match');
  await win();
  assert(await sp.locator('.match-links').getByRole('button', { name: 'שאפל' }).isVisible(), 'shuffle: no quiet button after a match');
  assert(!(await suggestion().count()), 'shuffle: suggested after one win');
  await kick(sp);
  assert(!(await sp.getByRole('button', { name: 'שאפל' }).count()), 'shuffle: offered while a match runs');
  await sp.getByRole('button', { name: 'עצירה' }).click();
  await sp.getByRole('button', { name: 'איפוס שעון' }).click();
  await win();
  const text = await suggestion().innerText().catch(() => '');
  assert(/ניצח(ו|ה) 2 ברצף\. לעשות שאפל\?/.test(text), `shuffle: streak suggestion "${text}"`);
  assert(await sp.locator('.clock-ctrl').getByRole('button', { name: 'יאללה' }).isVisible(), 'shuffle: carrying on is still the main action');
  await suggestion().getByRole('button', { name: 'לא עכשיו' }).click();
  assert(!(await suggestion().count()), 'shuffle: dismiss did not hide the suggestion');
  await sp.reload();
  await sp.locator('.clock').waitFor();
  assert(!(await suggestion().count()), 'shuffle: the dismissed suggestion came back after a reload');
  // Same streak: not at 3 wins, again at 4.
  await win();
  assert(!(await suggestion().count()), 'shuffle: suggested again at 3 wins');
  await win();
  const text4 = await suggestion().innerText().catch(() => '');
  assert(/4 ברצף\. לעשות שאפל\?/.test(text4), `shuffle: no suggestion at 4 wins "${text4}"`);
  await suggestion().getByRole('button', { name: 'לא עכשיו' }).click();
  const before = await stored();
  await sp.locator('.match-links').getByRole('button', { name: 'שאפל' }).click();
  await sp.getByRole('dialog', { name: 'לעשות שאפל?' }).getByRole('button', { name: 'שאפל' }).click();
  const fresh = sp.getByRole('dialog', { name: 'קבוצות חדשות' });
  await fresh.waitFor({ timeout: 5000 }).catch(() => errors.push('shuffle: no new teams sheet'));
  assert((await fresh.locator('li').count()) >= before.result.numTeams, 'shuffle: new teams not listed');
  await fresh.getByRole('button', { name: 'יאללה' }).click();
  const after = await stored();
  const tonight = (r) => [...r.playerIds, ...r.subIds].sort().join(',');
  assert(tonight(after.result) === tonight(before.result), 'shuffle: not the same players tonight');
  assert(parts(after.result) !== parts(before.result), 'shuffle: same teams as before');
  assert(after.match.history.length === 0 && (await sp.locator('.match-no').innerText()) === 'משחק 1', 'shuffle: a new session did not start');
  assert(after.result.gkOrder.flat().sort().join(',') === [...after.result.playerIds].sort().join(','), 'shuffle: keeper order not for the new teams');
  assert(after.history.length === 1 && after.history[0].matches.length === 4, `shuffle: first part ${JSON.stringify(after.history.map((h) => h.matches.length))}`);
  const firstTeams = after.history[0].teams.map((t) => t.ids);
  const oldTeams = Array.from({ length: before.result.numTeams }, (_, t) => before.result.playerIds.filter((_, i) => before.result.assignment[i] === t));
  assert(firstTeams.map((l) => [...l].sort().join()).join('|') === oldTeams.map((l) => [...l].sort().join()).join('|'), 'shuffle: the saved part lost the old teams');
  assert(after.result.night === after.history[0].id, `shuffle: night ${after.result.night} vs ${after.history[0].id}`);
  await win();
  await sp.getByRole('button', { name: 'סיום הערב' }).click();
  await sp.locator('.sheet').getByRole('button', { name: 'סיום הערב' }).click();
  await sp.waitForSelector('.evening');
  // The shared summary covers both parts, with who played in each team.
  await sp.evaluate(() => (navigator.share = async (d) => void (window.__evText = d.text)));
  await sp.getByRole('button', { name: 'שיתוף הסיכום' }).click();
  const evText = (await sp.waitForFunction(() => window.__evText).then((h) => h.jsonValue())).replace(/\u200f/g, '');
  const firstNames = after.history[0].teams[0].ids.map((id) => after.history[0].players.find((x) => x.id === id).name).join(', ');
  assert(evText.includes('🔀 אחרי שאפל') && evText.split('\n').includes(firstNames), `shuffle: share text ${evText}`);
  assert(evText.includes('🏆 ההרכב שלקח את הערב: ') && !/לקח(ו|ה) את הערב$/m.test(evText), `shuffle: share champion ${evText}`);
  await sp.getByRole('button', { name: /^חזרה$/ }).click();
  await sp.goto(base + '#history');
  const rows = await sp.locator('.ev-list li').allInnerTexts();
  assert(rows.length === 2 && rows.filter((r) => r.includes('אחרי שאפל')).length === 1, `shuffle: history list ${JSON.stringify(rows)}`);
  await sp.getByRole('radio', { name: 'כל הזמנים' }).click();
  await sp.waitForTimeout(1200);
  const all = await sp.locator('.ev-stats dd').allInnerTexts();
  assert(all[0] === '1' && all[1] === '5', `shuffle: all-time evenings/matches ${all}`);
  console.log('shuffle: organizer quiet button, streak suggestion at 2 and 4 + dismiss, new teams, history split by night');
  await sp.context().close();
}

// 18. Logged out (v13, v40): adding players never asks; the sample squad makes teams freely; with own
// players "עושים כוחות" asks to log in and goes on, and the group goes to the cloud; "+ קבוצה חדשה"
// asks too and goes on to the new group; an old phone keeps its 6 players and a late arrival.
{
  const gctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const gs = cloudServer();
  await cloudRoutes(gctx, gs);
  const gp = await gctx.newPage();
  gp.on('pageerror', (e) => errors.push(`gate: ${e.message}`));
  const login = () => gp.getByRole('dialog', { name: 'התחברות' });
  const roster = () => gp.evaluate(() => JSON.parse(localStorage.getItem(`kochot:group:${JSON.parse(localStorage.getItem('kochot:groups')).currentId}`)).players);
  await gp.goto(base);
  await gp.getByRole('button', { name: 'לנסות עם סגל לדוגמה' }).click();
  await gp.goto(base + '#players');
  await gp.goto(base + '#home');
  await gp.getByRole('button', { name: /^כולם$/ }).click();
  await gp.getByRole('button', { name: 'עושים כוחות' }).click();
  await gp.waitForSelector('.team', { timeout: 5000 }).catch(() => errors.push('gate: sample players make teams'));
  assert(!(await login().count()) && gs.logins === 0, 'gate: the sample squad makes teams without a login');
  await gp.goto(base + '#players');
  await openAdd(gp);
  for (const n of ['אחד', 'שתיים', 'שלוש', 'ארבע', 'חמש', 'שש']) {
    await gp.getByPlaceholder('איך קוראים לו?').fill(n);
    await gp.getByRole('button', { name: /^הוספה$/ }).click();
  }
  assert(!(await login().count()) && (await roster()).length === 20, 'gate: 14 sample + 6 own need no login');
  await gp.goto(base + '#home');
  await gp.getByRole('button', { name: /^עושים כוחות$/ }).click();
  assert(await login().getByText('כדי לעשות כוחות צריך להתחבר. זה חינם ולוקח רגע.').isVisible(), 'gate: own players → עושים כוחות asks to log in');
  const resultAt = () => gp.evaluate(() => JSON.parse(localStorage.getItem(`kochot:group:${JSON.parse(localStorage.getItem('kochot:groups')).currentId}`)).result?.createdAt ?? null);
  const before18 = await resultAt();
  await loginInSheet(gp);
  await gp.waitForURL(/#teams/, { timeout: 5000 }).catch(() => errors.push('gate: on to the teams after logging in'));
  // The address changes in the same tap; the new teams are saved right after React renders them.
  await gp.waitForFunction((b) => JSON.parse(localStorage.getItem(`kochot:group:${JSON.parse(localStorage.getItem('kochot:groups')).currentId}`)).result?.createdAt !== b, before18, { timeout: 3000 }).catch(() => {});
  assert((await resultAt()) !== before18, 'gate: new teams made after logging in');
  await gp.waitForFunction(() => JSON.parse(localStorage.getItem('kochot:groups')).groups[0].synced, null, { timeout: 5000 }).catch(() => {});
  assert(gs.calls.filter((c) => c.rpc === 'create_group').length === 1, 'gate: the local group is uploaded after the login');
  await gctx.close();

  // "+ קבוצה חדשה" while logged out → login → on to the new group, created in the cloud.
  const nctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const ns = cloudServer();
  await cloudRoutes(nctx, ns);
  const np = await nctx.newPage();
  np.on('pageerror', (e) => errors.push(`gate group: ${e.message}`));
  await np.goto(base);
  await np.getByRole('button', { name: /החלפת קבוצה/ }).click();
  await np.getByRole('button', { name: /קבוצה חדשה/ }).click();
  assert(await np.getByRole('dialog', { name: 'התחברות' }).getByText('כדי לפתוח עוד קבוצה צריך להתחבר').isVisible(), 'gate: a second group asks to log in');
  await loginInSheet(np);
  await np.getByLabel('שם הקבוצה').fill('בבסיס');
  await np.getByRole('button', { name: 'יצירה' }).click();
  assert(await np.getByRole('button', { name: /קבוצה: בבסיס/ }).isVisible(), 'gate: the new group opens after logging in');
  await np.waitForFunction(() => JSON.parse(localStorage.getItem('kochot:groups')).groups.some((g) => g.name === 'בבסיס' && g.synced), null, { timeout: 5000 }).catch(() => {});
  const made = ns.calls.filter((c) => c.rpc === 'create_group').map((c) => c.body.p_name);
  assert(JSON.stringify(made) === '["בבסיס"]', `gate: only the new group goes up (the empty default stays local): ${made}`);
  await nctx.close();

  // An old phone with 6 own players keeps them; the teams after a login; a late "מישהו חדש" needs no more.
  const lctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const ls = cloudServer();
  await cloudRoutes(lctx, ls);
  const lp = await lctx.newPage();
  lp.on('pageerror', (e) => errors.push(`gate late: ${e.message}`));
  await lp.goto(base);
  await lp.evaluate(() => {
    const idx = JSON.parse(localStorage.getItem('kochot:groups'));
    const players = ['א', 'ב', 'ג', 'ד', 'ה', 'ו'].map((name, i) => ({ id: `old${i}`, name: `ותיק ${name}`, attrs: { overall: 5 + (i % 3) }, canGK: false, cards: [] }));
    localStorage.setItem(`kochot:group:${idx.currentId}`, JSON.stringify({ version: 2, players, presentIds: players.map((p) => p.id), dayAt: Date.now(), teamSize: 3, settings: {}, constraints: { together: [], apart: [] }, result: null, match: null }));
  });
  await lp.reload();
  await lp.getByRole('button', { name: 'עושים כוחות' }).click();
  await loginInSheet(lp);
  await lp.waitForSelector('.team');
  const kept = await lp.evaluate(() => JSON.parse(localStorage.getItem(`kochot:group:${JSON.parse(localStorage.getItem('kochot:groups')).currentId}`)).players.length);
  assert(kept === 6, `gate: an old phone keeps its ${kept} players`);
  await lp.getByRole('button', { name: /מישהו הגיע/ }).click();
  await lp.getByPlaceholder('שם').fill('אורח');
  await lp.getByRole('button', { name: 'הוספה' }).click();
  assert(await lp.getByRole('dialog', { name: 'מי הגיע?' }).locator('.member.sel', { hasText: 'אורח' }).isVisible(), 'gate: the late arrival is picked');
  await lp.getByRole('button', { name: 'נכנס', exact: true }).click();
  assert((await lp.locator('.bench .member', { hasText: 'אורח' }).count()) === 1, 'gate: 3×3 full at 3-a-side, the late arrival waits on the side');
  await lctx.close();
}

// 9. Organizer of a cloud group (v10), with a mocked session; every Supabase call is answered here
// (nothing reaches the real project): tonight is published to the live row, ended with null, and
// a permitted player's vote moves a level (pushed with the group).
{
  const octx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const pg = await octx.newPage();
  pg.on('pageerror', (e) => errors.push(`org: ${e.message}`));
  const ME = '00000000-0000-4000-8000-0000000000aa';
  const RATER = '00000000-0000-4000-8000-0000000000bb';
  const lives = [];
  const pushes = [];
  let votes = [];
  let roster = [];
  await pg.routeWebSocket(/supabase\.co/, () => {});
  await pg.route(/supabase\.co/, async (route) => {
    const req = route.request();
    const u = new URL(req.url());
    const json = (body) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
    if (u.pathname.endsWith('/rest/v1/groups')) {
      if (req.method() === 'GET') return json({ id: u.searchParams.get('id').slice(3), name: 'ערב', version: 1 + pushes.length, data: { v: 1, players: roster, constraints: { together: [], apart: [] } } });
      pushes.push(req.postDataJSON());
      return json([{ version: 1 + pushes.length }]);
    }
    const rpc = u.pathname.split('/rpc/')[1];
    if (rpc === 'live_set') lives.push(req.postDataJSON().p_data);
    if (rpc === 'group_votes') return json(votes);
    if (rpc === 'live_get') return json([]);
    return json(null);
  });
  await pg.goto(base);
  await pg.getByRole('button', { name: 'לנסות עם סגל לדוגמה' }).click();
  await pg.waitForTimeout(200);
  roster = await pg.evaluate((me) => {
    const idx = JSON.parse(localStorage.getItem('kochot:groups'));
    idx.groups = idx.groups.map((g) => (g.id === idx.currentId ? { ...g, synced: true } : g));
    localStorage.setItem('kochot:groups', JSON.stringify(idx));
    const b64 = (o) => btoa(JSON.stringify(o)).replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
    const exp = Math.floor(Date.now() / 1000) + 3600;
    const user = { id: me, aud: 'authenticated', role: 'authenticated', email: 'o@example.com', app_metadata: {}, user_metadata: {}, created_at: '2026-10-18T10:00:00Z' };
    const access_token = `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64({ sub: me, exp, role: 'authenticated' })}.c2ln`;
    localStorage.setItem('sb-cieyeoyuwddobrxjcffw-auth-token', JSON.stringify({ access_token, refresh_token: 'r', token_type: 'bearer', expires_in: 3600, expires_at: exp, user }));
    return JSON.parse(localStorage.getItem(`kochot:group:${idx.currentId}`)).players;
  }, ME);
  const target = roster.find((p) => p.attrs.overall !== 2);
  // Three raters (MIN_RATERS, v18): the level becomes their average.
  votes = [RATER, RATER.replace(/b$/, 'c'), RATER.replace(/b$/, 'd')].map((rater) => ({ rater, player_id: target.id, level: 2, updated_at: '2026-10-21T18:00:00Z' }));
  await pg.reload();
  await pg.waitForFunction(
    (id) => {
      const idx = JSON.parse(localStorage.getItem('kochot:groups'));
      return JSON.parse(localStorage.getItem(`kochot:group:${idx.currentId}`)).players.find((p) => p.id === id).attrs.overall === 2;
    },
    target.id,
    { timeout: 10000 },
  ).catch(() => errors.push("org: a player's vote didn't set the level"));
  await pg.waitForTimeout(2500);
  assert(pushes.some((d) => d.data.players.find((p) => p.id === target.id)?.attrs.overall === 2), 'org: the voted level is pushed');
  assert(!pushes.some((d) => votes.some((v) => JSON.stringify(d).includes(v.rater))), "org: players' votes stay out of the doc");
  const pushesAfterVote = pushes.length;
  assert(lives.length === 0, `org: nothing to publish before teams (${lives.length})`);

  await pg.goto(base + '#home');
  await pg.getByRole('button', { name: 'עושים כוחות' }).click(); await teamsLogin(pg);
  await pg.waitForSelector('.team');
  await pg.waitForTimeout(1600);
  assert(lives.length === 1 && lives[0]?.v === 1 && lives[0].teams.length >= 2 && lives[0].match === null, `org: teams published once (${lives.length})`);
  assert(!/attrs|levelVotes|overall|cards/.test(JSON.stringify(lives)), 'org: no ratings in the live data');
  await pg.getByRole('button', { name: /יאללה, למשחק/ }).click();
  await kick(pg);
  await pg.getByRole('button', { name: '+ גול' }).first().click();
  await pg.getByRole('button', { name: 'דילוג' }).click();
  await pg.waitForTimeout(1600);
  const last = lives.at(-1);
  assert(last?.match?.clock.running === true && last.match.score[0] + last.match.score[1] === 1, `org: running match with the goal published: ${JSON.stringify(last?.match?.score)}`);
  const n = lives.length;
  await pg.waitForTimeout(1500);
  assert(lives.length === n, 'org: a ticking clock is not republished');
  await endMatch(pg);
  await pg.getByRole('button', { name: 'סיום הערב' }).click();
  await pg.locator('.sheet').getByRole('button', { name: 'סיום הערב' }).click();
  await pg.waitForTimeout(1600);
  assert(lives.at(-1) === null, `org: the end of the evening publishes null (${JSON.stringify(lives.at(-1))?.slice(0, 40)})`);
  const ended = lives.length;
  await pg.reload();
  await pg.waitForTimeout(2000);
  assert(lives.length === ended, 'org: an ended evening is not republished on open');
  assert(pushes.length - pushesAfterVote <= 2, `org: no push loop (${pushes.length - pushesAfterVote} pushes after the vote)`);
  console.log(`organizer: ${lives.length} live writes (${lives.map((l) => (l ? (l.match ? 'match' : 'teams') : 'ended')).join(', ')}), ${pushes.length} group pushes`);
  await octx.close();
}

// 9b. Runner handoff, organizer side (v12), on a mocked server with the v12 rules: a player takes
// control → this phone's next write is refused → read-only with whose phone runs it → take it back
// (imports the player's goal, publishes with the rev) → he takes it again → "סיום הערב" takes
// control first and ends it → a second organizer phone opens read-only and writes nothing.
{
  const octx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const pg = await octx.newPage();
  pg.on('pageerror', (e) => errors.push(`handoff: ${e.message}`));
  const srv = liveServer();
  await organizerRoutes(pg, srv);
  await pg.goto(base);
  await pg.getByRole('button', { name: 'לנסות עם סגל לדוגמה' }).click();
  await pg.waitForTimeout(200);
  srv.roster = (await groupState(pg)).app.players;
  await signInOrganizer(pg);
  await pg.reload();
  await pg.getByRole('button', { name: 'עושים כוחות' }).click(); await teamsLogin(pg);
  await pg.waitForSelector('.team');
  await pg.waitForTimeout(1600);
  await pg.getByRole('button', { name: /יאללה, למשחק/ }).click();
  await kick(pg);
  await pg.waitForTimeout(1600);
  assert(srv.runner === ORG_ME && srv.data?.match, `handoff: the organizer runs it first (${srv.runner})`);
  const sets = () => srv.calls.filter((c) => c.rpc === 'live_set');
  assert(sets()[0]?.body.p_rev === undefined && sets().at(-1)?.body.p_rev === srv.rev - 1, `handoff: first publish without rev, then with it (${sets().map((c) => c.body.p_rev)})`);

  playOnElsewhere(srv); // a player took control and scored
  await pg.getByRole('button', { name: '+ גול' }).last().click();
  await pg.getByRole('button', { name: 'דילוג' }).click();
  await pg.getByText('מנוהל מהטלפון של דני').waitFor({ timeout: 5000 }).catch(() => errors.push('handoff: no viewer line after a refused write'));
  assert((await pg.getByRole('button', { name: '+ גול' }).count()) === 0, 'handoff: no match controls while someone else runs it');
  assert(srv.runner !== ORG_ME, 'handoff: the refused write took nothing');
  const n = sets().length;

  await pg.getByRole('button', { name: 'לקחת את הניהול בחזרה' }).click();
  await pg.getByRole('button', { name: '+ גול' }).first().waitFor();
  await pg.waitForTimeout(600);
  const scores = await pg.locator('.pitch .goals').allInnerTexts();
  assert(scores.join() === '1,0', `handoff: the player's goal imported, ours dropped (${scores})`);
  const take = srv.calls.findLastIndex((c) => c.rpc === 'take_control');
  assert(take >= 0 && sets().length === n + 1 && sets().at(-1).body.p_rev === srv.rev - 1, `handoff: taken back and published with the rev (${sets().at(-1)?.body.p_rev}/${srv.rev})`);
  assert(srv.runner === ORG_ME && srv.data.match.score.join() === '1,0', 'handoff: the row is ours again');
  const st = await groupState(pg);
  assert(st.app.match.goals.length === 1 && st.app.presentIds.length === st.app.result.playerIds.length + st.app.result.subIds.length, 'handoff: imported match and attendance');

  playOnElsewhere(srv, '00000000-0000-4000-8000-0000000000cc', 'דני');
  await pg.reload();
  await pg.getByText('מנוהל מהטלפון של דני').waitFor({ timeout: 5000 }).catch(() => errors.push('handoff: reopening while someone else runs it is not read-only'));
  const before = sets().length;
  await pg.getByRole('button', { name: 'סיום הערב' }).click();
  await pg.locator('.sheet').getByRole('button', { name: 'סיום הערב' }).click();
  await pg.waitForURL(/#evening\//, { timeout: 5000 }).catch(() => errors.push('handoff: ending did not open the evening summary'));
  await pg.waitForTimeout(1600);
  assert(srv.calls.filter((c) => c.rpc === 'take_control').length === 2, 'handoff: ending took control first');
  assert(sets().length > before && sets().at(-1).body.p_data === null && typeof sets().at(-1).body.p_rev === 'number', `handoff: ended with null and the rev (${JSON.stringify(sets().at(-1)?.body).slice(0, 60)})`);
  const ended = await groupState(pg);
  assert(ended.app.history.length === 1 && ended.app.history[0].matches.length === 1, `handoff: the evening is in the history with the player's goal (${ended.app.history[0]?.matches.length})`);

  // A second organizer phone (same roster, no teams) while another organizer runs tonight.
  srv.data = null;
  srv.runner = null;
  const phone1 = ended;
  await pg.goto(base + '#home');
  await pg.getByRole('button', { name: 'עושים כוחות' }).click(); await teamsLogin(pg);
  await pg.waitForSelector('.team');
  await pg.getByRole('button', { name: /יאללה, למשחק/ }).click();
  await pg.waitForTimeout(1600);
  srv.runner = '00000000-0000-4000-8000-0000000000dd';
  srv.runnerName = 'משה';
  const p2 = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const pg2 = await p2.newPage();
  pg2.on('pageerror', (e) => errors.push(`second phone: ${e.message}`));
  await organizerRoutes(pg2, srv);
  await pg2.goto(base);
  await pg2.evaluate((st) => {
    localStorage.setItem('kochot:groups', JSON.stringify(st.index));
    localStorage.setItem(`kochot:group:${st.gid}`, JSON.stringify({ ...st.app, result: null, match: null, presentIds: [], history: [] }));
  }, phone1);
  await signInOrganizer(pg2);
  const setsBefore = sets().length;
  await pg2.reload();
  await pg2.getByText('מנוהל מהטלפון של משה').waitFor({ timeout: 5000 }).catch(() => errors.push('second phone: no viewer line on home'));
  await pg2.getByRole('button', { name: /^לערב/ }).click();
  await pg2.getByRole('button', { name: 'לקחת את הניהול בחזרה' }).waitFor();
  await pg2.waitForTimeout(1500);
  assert(sets().length === setsBefore, 'second phone: nothing written while someone else runs it');
  await p2.close();
  await octx.close();
}

// Google's sign-in page, faked (v39): records the address the app sent the page to, then does what
// Google does with response_mode=form_post: posts id_token + state (or error) to redirect_uri.
// `hold`: a promise the page waits on first (to see the spinner while "Google" is loading).
const fakeGoogle = (st, opts = {}) => async (route) => {
  const u = new URL(route.request().url());
  st.googleHits = (st.googleHits ?? 0) + 1;
  if (u.pathname !== '/o/oauth2/v2/auth') return route.abort();
  st.google = Object.fromEntries(u.searchParams);
  if (opts.hold) await opts.hold;
  const fields = opts.cancel ? { error: 'access_denied', state: st.google.state } : { id_token: opts.token ?? 'stub.google.token', state: opts.badState ? 'someone-elses-state' : st.google.state };
  const inputs = Object.entries(fields).map(([k, v]) => `<input type="hidden" name="${k}" value="${v}">`).join('');
  await route.fulfill({ status: 200, contentType: 'text/html', body: `<!doctype html><form method="POST" action="${st.google.redirect_uri}">${inputs}</form><script>document.forms[0].submit()</script>` });
};

// 14. "המשך עם Google" (v39; v11 used Google's own GIS button): our own button is there, final, the
// moment the sheet opens — no Google script, no Google iframe. A tap shows a spinner right away and
// sends the page to Google's sign-in with the right parameters; Google posts the token to our
// /api/gsi (the real handler) → #gsi= with the state → id_token grant with the raw nonce whose
// SHA-256 Google got → logged in, and the invite opened before logging in is joined.
{
  const { handleGsi } = await import('./gsi-route.mjs');
  const st = {};
  const gctx = await browser.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
  const pg = await gctx.newPage();
  pg.on('pageerror', (e) => errors.push(`google: ${e.message}`));
  await pg.exposeFunction('__gbtn', (d) => (st.during ??= d));
  let tokenBody = null;
  let joined = null;
  let release;
  const hold = new Promise((r) => (release = r));
  await gctx.route('https://accounts.google.com/**', fakeGoogle(st, { hold }));
  await gctx.route('**/api/gsi', (r) => handleGsi(r, st));
  await gctx.routeWebSocket(/supabase\.co/, () => {});
  await gctx.route(/supabase\.co/, async (route) => {
    const req = route.request();
    const u = new URL(req.url());
    const json = (body) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
    if (u.pathname.endsWith('/auth/v1/settings')) return json({ external: { google: true, email: true } });
    if (u.pathname.endsWith('/auth/v1/token') && u.searchParams.get('grant_type') === 'id_token') {
      tokenBody = req.postDataJSON();
      const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
      const exp = Math.floor(Date.now() / 1000) + 3600;
      const id = '00000000-0000-4000-8000-0000000000cc';
      return json({
        access_token: `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64({ sub: id, exp, role: 'authenticated' })}.c2ln`,
        refresh_token: 'r',
        token_type: 'bearer',
        expires_in: 3600,
        expires_at: exp,
        user: { id, aud: 'authenticated', role: 'authenticated', email: 'g@example.com', app_metadata: { provider: 'google' }, user_metadata: {}, created_at: '2026-10-21T10:00:00Z' },
      });
    }
    const GID = '22222222-3333-4444-8555-666666666666';
    if (u.pathname.endsWith('/rpc/invite_group_name')) return json(req.postDataJSON()?.p_token === 'TOKEN123' ? 'מוזמנים' : null);
    if (u.pathname.endsWith('/rpc/join_group')) {
      joined = req.postDataJSON();
      return json([{ group_id: GID, name: 'מוזמנים', role: 'organizer' }]);
    }
    if (u.pathname.endsWith('/rest/v1/groups')) {
      if (req.method() === 'GET') return json({ id: GID, name: 'מוזמנים', version: 1, data: { v: 1, players: [], constraints: { together: [], apart: [] } } });
      return json([{ version: 2 }]);
    }
    return json(null);
  });
  await pg.goto(base + '#join=TOKEN123');
  await pg.reload();
  // The moment the sheet is there, so is our button, enabled, with the G logo; nothing from Google.
  await pg.locator('.sheet').waitFor({ timeout: 10000 });
  const first = await pg.evaluate(() => {
    const b = document.querySelector('.sheet .g-btn');
    return { btn: !!b, enabled: !!b && !b.disabled, logo: !!b?.querySelector('.g-logo'), text: b?.textContent.trim(), iframes: document.querySelectorAll('iframe').length };
  });
  assert(first.btn && first.enabled && first.logo && first.text === 'המשך עם Google' && first.iframes === 0, `google: our button from the first frame ${JSON.stringify(first)}`);
  await pg.waitForFunction(() => document.querySelector('.sheet .lead')?.textContent.includes('״מוזמנים״'), null, { timeout: 10000 }).catch(() => errors.push('invite: the login sheet names the group'));
  await pg.waitForTimeout(600);
  assert(!st.googleHits && !(await pg.locator('iframe, script[src*="accounts.google.com"]').count()), `google: no Google script or iframe before the tap (${st.googleHits})`);
  // While "Google" is held, Playwright waits for the pending navigation before evaluating, so the
  // page reports the button itself, a frame after it turned busy.
  const box = () => {
    const b = document.querySelector('.sheet .g-btn');
    const r = b?.getBoundingClientRect();
    return { w: r?.width, h: r?.height, busy: b?.getAttribute('aria-busy'), spin: !!b?.querySelector('.g-spin'), logo: !!b?.querySelector('.g-logo') };
  };
  const before = await pg.evaluate(`(${box})()`);
  await pg.evaluate(`(() => {
    const b = document.querySelector('.sheet .g-btn');
    new MutationObserver(() => b.getAttribute('aria-busy') === 'true' && requestAnimationFrame(() => window.__gbtn((${box})()))).observe(b, { attributes: true, subtree: true, childList: true });
  })()`);
  await pg.getByRole('button', { name: 'המשך עם Google' }).click({ noWaitAfter: true }); // "Google" is held: don't wait for the navigation
  for (let i = 0; i < 40 && !st.during; i++) await new Promise((r) => setTimeout(r, 50));
  const during = st.during ?? {};
  assert(during.busy === 'true' && during.spin && !during.logo, `google: a spinner right after the tap ${JSON.stringify(during)}`);
  assert(Math.abs(before.w - during.w) < 1 && Math.abs(before.h - during.h) < 1, `google: the button keeps its size with the spinner ${JSON.stringify([before, during])}`);
  for (let i = 0; i < 40 && !st.google; i++) await new Promise((r) => setTimeout(r, 50));
  const g = st.google ?? {};
  assert(/^826193645474-.*\.apps\.googleusercontent\.com$/.test(g.client_id ?? ''), `google: client id ${g.client_id}`);
  assert(g.response_type === 'id_token' && g.response_mode === 'form_post' && g.scope === 'openid email profile' && g.prompt === 'select_account', `google: request ${JSON.stringify(g)}`);
  assert(g.redirect_uri === new URL('/api/gsi', base).href && /^[0-9a-f]{64}$/.test(g.nonce ?? '') && /^[A-Za-z0-9_-]{16,}$/.test(g.state ?? ''), `google: redirect_uri / nonce / state ${JSON.stringify(g)}`);
  release();
  await pg.waitForURL((u) => u.origin === new URL(base).origin && !u.pathname.startsWith('/api/'), { timeout: 10000 }).catch(() => errors.push('google: not back in the app'));
  await pg.waitForFunction(() => document.body?.textContent.includes('הצטרפתם לקבוצה'), null, { timeout: 10000 }).catch(() => {});
  assert(st.gsi?.status === 303 && st.gsi?.cacheControl === 'no-store', `google: /api/gsi answered ${JSON.stringify(st.gsi)}`);
  assert(tokenBody?.provider === 'google' && tokenBody?.id_token === 'stub.google.token', `google: id_token grant ${JSON.stringify(tokenBody)}`);
  assert(!!tokenBody?.nonce && createHash('sha256').update(tokenBody.nonce).digest('hex') === g.nonce, 'google: raw nonce to Supabase, its SHA-256 to Google');
  assert(joined?.p_token === 'TOKEN123', `google: the invite is joined after logging in (${JSON.stringify(joined)})`);
  assert(!/gsi|id_token/.test(await pg.evaluate(() => location.href)), 'google: address clean');
  console.log(`google: our button → accounts.google.com → /api/gsi → id_token + nonce ok, invite ${joined?.p_token} joined`);
  await gctx.close();

  // iPhone home screen (navigator.standalone): the same button goes through Supabase's page (kept from v11).
  const fctx = await browser.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
  const fp = await fctx.newPage();
  fp.on('pageerror', (e) => errors.push(`google home screen: ${e.message}`));
  await fp.addInitScript(() => Object.defineProperty(navigator, 'standalone', { get: () => true }));
  let authorize = null;
  const fs = {};
  await fctx.route('https://accounts.google.com/**', fakeGoogle(fs));
  await fctx.route(/supabase\.co/, (r) => {
    const u = new URL(r.request().url());
    if (u.pathname.endsWith('/auth/v1/authorize')) {
      authorize = Object.fromEntries(u.searchParams);
      return r.fulfill({ status: 200, contentType: 'text/html', body: '<!doctype html><p>supabase</p>' });
    }
    return r.fulfill({ status: 200, contentType: 'application/json', body: '{"external":{"google":true,"email":true}}' });
  });
  await fp.goto(base + '#settings');
  await fp.getByRole('button', { name: 'התחברות', exact: true }).click();
  await fp.getByRole('button', { name: 'המשך עם Google' }).click();
  await fp.waitForURL(/\/auth\/v1\/authorize/, { timeout: 10000 }).catch(() => errors.push('google home screen: not sent to Supabase'));
  assert(authorize?.provider === 'google' && !fs.googleHits, `google home screen: Supabase's flow ${JSON.stringify(authorize)}`);
  await fctx.close();
}

// 14b. Login fixes from a real iPhone (v16), on a mocked Supabase and Google.
// Email link: asked for in one browser, opened in another (implicit flow: the session is in the
// link) → logged in there, the address cleaned, the invite that rode along joined. An expired link
// says so. iPhone Safari: Google's page posts to our /api/gsi (the real handler, api/gsi.ts),
// which hands the token back as #gsi= → id_token grant with the raw nonce. A refused token or a
// state this tab didn't save says so in Hebrew, never a blank page; closing Google says nothing.
{
  const { handleGsi } = await import('./gsi-route.mjs');
  const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const exp = () => Math.floor(Date.now() / 1000) + 3600;
  const UID = '00000000-0000-4000-8000-0000000000ee';
  const user = { id: UID, aud: 'authenticated', role: 'authenticated', email: 'link@example.test', app_metadata: { provider: 'email' }, user_metadata: {}, created_at: '2026-10-21T10:00:00Z' };
  const jwt = () => `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64({ sub: UID, exp: exp(), role: 'authenticated', aud: 'authenticated' })}.c2ln`;
  const GID = '33333333-4444-4555-8666-777777777777';
  const sbMock = async (target, s) => {
    await target.routeWebSocket(/supabase\.co/, () => {});
    await target.route(/supabase\.co/, async (route) => {
      const req = route.request();
      const u = new URL(req.url());
      const json = (body, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
      if (u.pathname.endsWith('/auth/v1/settings')) return json({ external: { google: true, email: true } });
      if (u.pathname.endsWith('/auth/v1/otp')) {
        s.otp = { body: req.postDataJSON(), redirectTo: u.searchParams.get('redirect_to') };
        return json({});
      }
      if (u.pathname.endsWith('/auth/v1/user')) return json(user);
      if (u.pathname.endsWith('/auth/v1/token') && u.searchParams.get('grant_type') === 'id_token') {
        s.idToken = req.postDataJSON();
        if (s.refuse) return json({ code: 400, error_code: 'bad_jwt', msg: 'Passed nonce and nonce in id_token should either both exist or not.' }, 400);
        return json({ access_token: jwt(), refresh_token: 'r', token_type: 'bearer', expires_in: 3600, expires_at: exp(), user: { ...user, app_metadata: { provider: 'google' } } });
      }
      if (u.pathname.endsWith('/rpc/join_group')) {
        s.joined = req.postDataJSON();
        return json([{ group_id: GID, name: 'מהמייל', role: 'organizer' }]);
      }
      if (u.pathname.endsWith('/rest/v1/groups')) {
        if (req.method() === 'GET') return json({ id: GID, name: 'מהמייל', version: 1, data: { v: 1, players: [], constraints: { together: [], apart: [] } } });
        return json([{ version: 2 }]);
      }
      return json(null);
    });
  };
  const sessionStored = (pg) => pg.evaluate(() => Object.keys(localStorage).some((k) => /^sb-.*-auth-token$/.test(k)));

  // Safari asks for the link (an invite is waiting)…
  const s = {};
  const actx = await browser.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
  await actx.route('https://accounts.google.com/**', (r) => r.abort());
  await sbMock(actx, s);
  const ap = await actx.newPage();
  ap.on('pageerror', (e) => errors.push(`email link: ${e.message}`));
  await ap.goto(base + '#join=MAILTOK');
  const sheet = ap.getByRole('dialog', { name: 'התחברות' });
  await sheet.getByLabel('מייל', { exact: true }).fill('link@example.test');
  await sheet.getByRole('button', { name: 'שליחת קישור למייל' }).click();
  await sheet.getByText('שלחנו מייל. פותחים אותו ולוחצים על הקישור').waitFor({ timeout: 5000 }).catch(() => errors.push('email link: no "sent" line'));
  assert(await sheet.getByText('אם הקישור נפתח בדפדפן אחר — ההתחברות תהיה שם.').isVisible(), 'email link: the other-browser line');
  assert(!(await sheet.getByLabel('הקוד מהמייל').count()), 'email link: no code field without VITE_EMAIL_CODE');
  assert(s.otp && !s.otp.body.code_challenge, `email link: implicit flow, no PKCE challenge (${JSON.stringify(s.otp?.body)})`);
  assert(s.otp?.redirectTo === `${base}?join=MAILTOK`, `email link: the invite rides along (${s.otp?.redirectTo})`);
  await actx.close();

  // …the mail app opens it in another browser (fresh storage).
  const bctx = await browser.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
  await bctx.route('https://accounts.google.com/**', (r) => r.abort());
  await sbMock(bctx, s);
  const bp = await bctx.newPage();
  bp.on('pageerror', (e) => errors.push(`email link (other browser): ${e.message}`));
  await bp.goto(`${s.otp?.redirectTo ?? base}#access_token=${jwt()}&expires_at=${exp()}&expires_in=3600&refresh_token=r&token_type=bearer&type=magiclink`);
  const firstUrl = await bp.evaluate(() => location.href);
  assert(!/access_token|refresh_token/.test(firstUrl), `email link: the tokens leave the address at once (${firstUrl})`);
  await bp.getByText('הצטרפתם לקבוצה ״מהמייל״').waitFor({ timeout: 10000 }).catch(() => errors.push('email link: the invite is not joined in the other browser'));
  assert(s.joined?.p_token === 'MAILTOK', `email link: joined ${JSON.stringify(s.joined)}`);
  assert(await sessionStored(bp), 'email link: logged in in the other browser');
  assert(!(await bp.getByRole('dialog', { name: 'התחברות' }).count()), 'email link: no login sheet after the link');
  assert(!/access_token|join=/.test(await bp.evaluate(() => location.href)), 'email link: address clean');
  await bctx.close();

  // An expired / already used link.
  const ectx = await browser.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
  await sbMock(ectx, {});
  const ep = await ectx.newPage();
  ep.on('pageerror', (e) => errors.push(`expired link: ${e.message}`));
  await ep.goto(`${base}#error=access_denied&error_code=otp_expired&error_description=Email+link+is+invalid+or+has+expired`);
  await ep.getByText('הקישור פג תוקף או שכבר השתמשו בו. שלחו קישור חדש').waitFor({ timeout: 8000 }).catch(() => errors.push('expired link: no message'));
  assert(!/error/.test(await ep.evaluate(() => location.href)), 'expired link: address clean');
  await ectx.close();

  // iPhone Safari: the same full-page trip → POST /api/gsi → #gsi= → id_token grant; back on the
  // same screen. A refused token, a state this tab didn't save, or closing Google's page.
  const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1';
  const iosRun = async (label, opts) => {
    const st = { refuse: !!opts.refuse };
    const ictx = await browser.newContext({ viewport: { width: 390, height: 844 }, userAgent: IPHONE, isMobile: true, hasTouch: true, serviceWorkers: 'block' });
    await ictx.route('https://accounts.google.com/**', fakeGoogle(st, { token: 'stub.ios.token', badState: opts.badState, cancel: opts.cancel }));
    await ictx.route('**/api/gsi', (r) => handleGsi(r, st));
    await sbMock(ictx, st);
    const ip = await ictx.newPage();
    ip.on('pageerror', (e) => errors.push(`${label}: ${e.message}`));
    await ip.goto(base + '#settings');
    await ip.getByRole('button', { name: 'התחברות', exact: true }).click();
    await ip.getByRole('button', { name: 'המשך עם Google' }).click({ timeout: 10000 });
    await ip.waitForURL((u) => u.origin === new URL(base).origin && !u.pathname.startsWith('/api/'), { timeout: 10000 }).catch(() => errors.push(`${label}: stuck on the way back`));
    await ip.waitForTimeout(300);
    const r = { ip, ictx, st, url: await ip.evaluate(() => location.href) };
    assert(!/gsi/.test(r.url) && r.url.endsWith('#settings'), `${label}: back on the same screen, address clean (${r.url})`);
    assert(st.gsi?.status === 303 && st.gsi?.cacheControl === 'no-store', `${label}: /api/gsi answered ${JSON.stringify(st.gsi)}`);
    return r;
  };
  {
    const { ip, ictx, st } = await iosRun('ios google', {});
    await ip.waitForFunction(() => Object.keys(localStorage).some((k) => /^sb-.*-auth-token$/.test(k)), null, { timeout: 10000 }).catch(() => errors.push('ios google: not logged in'));
    assert(st.idToken?.provider === 'google' && st.idToken?.id_token === 'stub.ios.token', `ios google: id_token grant ${JSON.stringify(st.idToken)}`);
    assert(!!st.idToken?.nonce && createHash('sha256').update(st.idToken.nonce).digest('hex') === st.google?.nonce, 'ios google: raw nonce (kept across the trip) to Supabase, its SHA-256 to Google');
    await ip.getByRole('button', { name: 'לדף שלי' }).waitFor({ timeout: 5000 }).catch(() => errors.push('ios google: settings do not show the account'));
    await ictx.close();
    console.log('ios google: accounts.google.com → /api/gsi → id_token + nonce ok');
  }
  {
    const { ip, ictx } = await iosRun('ios google refused', { refuse: true });
    await ip.getByText('ההתחברות עם Google לא הצליחה. נסו שוב, או התחברו עם מייל').waitFor({ timeout: 8000 }).catch(() => errors.push('ios google refused: no Hebrew message'));
    assert((await ip.locator('#root > *').count()) > 0 && !(await sessionStored(ip)), 'ios google refused: the app is on screen, not logged in');
    await ictx.close();
  }
  {
    const { ip, ictx, st } = await iosRun('ios google state', { badState: true });
    await ip.getByText('ההתחברות עם Google לא הצליחה. נסו שוב, או התחברו עם מייל').waitFor({ timeout: 8000 }).catch(() => errors.push('ios google state: no Hebrew message'));
    assert(!st.idToken, 'ios google state: a token with a foreign state is not sent to Supabase');
    await ictx.close();
  }
  {
    const { ip, ictx, st } = await iosRun('ios google cancel', { cancel: true });
    await ip.waitForTimeout(800);
    assert(!st.idToken && !(await ip.locator('.toast.show').count()) && !(await sessionStored(ip)), 'ios google cancel: closing Google says nothing, not logged in');
    await ictx.close();
  }
}

// 14. A player runs the match from his phone (v12), on a mocked Supabase: take control (asks first,
// since the organizer runs it) → match controls → a goal is published with the rev → reload resumes →
// "stop" → viewer; again, then the organizer takes it back → the next write conflicts → viewer + toast.
if (SB_URL) {
  const { ctx: rctx, page: rp, db } = await playerContext(browser, { me: 'p3', canRate: false });
  rp.on('pageerror', (e) => errors.push(`runner: ${e.message}`));
  const runnerKey = `kochot:runner:${GID}`;
  const stored = () => rp.evaluate((k) => localStorage.getItem(k), runnerKey);
  const waitFor = async (fn, what) => {
    for (let i = 0; i < 40 && !fn(); i++) await rp.waitForTimeout(100);
    assert(fn(), `runner: ${what}`);
  };
  await rp.goto(base);
  await rp.waitForSelector('.live');
  assert(await rp.getByText('מנוהל מהטלפון של אלי').count(), 'runner: "run by" line missing');
  assert(!(await rp.locator('.clock-ctrl').count()), 'runner: controls before taking control');
  await rp.getByRole('button', { name: 'לנהל מהטלפון שלי' }).click();
  await rp.getByRole('dialog').getByText('מי שמנהל עכשיו יעבור לצפייה').waitFor();
  await rp.getByRole('dialog').getByRole('button', { name: 'לנהל מהטלפון שלי' }).click();
  await rp.locator('.clock-ctrl').waitFor({ timeout: 5000 }).catch(() => errors.push('runner: no controls after taking control'));
  assert(db.runner === ME && db.rev === 5, `runner: take_control ${db.runner} ${db.rev}`);
  // v20: a player runner ends the evening too (it goes into the group's history on the server).
  assert(await rp.getByRole('button', { name: 'סיום הערב' }).count(), 'runner: no "סיום הערב" for a player runner (v20)');
  for (const link of ['מישהו הגיע?', 'מישהו עזב?']) assert(await rp.getByRole('button', { name: link }).count(), `runner: "${link}" missing (v15)`);
  await rp.locator('.btn-goal').first().click();
  await rp.getByRole('dialog').getByRole('button', { name: 'גיל' }).click();
  await waitFor(() => db.sets.length === 1, `goal not published (${db.sets.length})`);
  assert(db.sets[0]?.rev === 5, `runner: live_set rev ${db.sets[0]?.rev}`);
  assert(JSON.stringify(db.data.match?.score) === '[3,1]', `runner: published score ${JSON.stringify(db.data.match?.score)}`);
  assert(db.data.match?.goals.at(-1)?.by === 'p3', 'runner: scorer not published');
  assert(!/attrs|levelVotes|cards/.test(JSON.stringify(db.data)), 'runner: ratings in the snapshot');
  const groupState = await rp.evaluate((k) => JSON.parse(localStorage.getItem(k) ?? '{}'), `kochot:group:${GID}`);
  assert(!groupState.result && !groupState.match, 'runner: the evening leaked into the group state');
  assert(JSON.parse((await stored()) ?? 'null')?.rev === 6, 'runner: rev not kept');
  // Reload: still the controls, from this phone.
  await rp.reload();
  await rp.locator('.clock-ctrl').waitFor({ timeout: 5000 }).catch(() => errors.push('runner: no controls after reload'));
  assert((await rp.locator('.match .goals').first().textContent()) === '3', 'runner: score lost on reload');
  // Stop running → viewer, nobody runs it.
  await rp.getByRole('button', { name: 'להפסיק לנהל' }).click();
  await rp.waitForSelector('.live');
  await waitFor(() => db.runner === null, 'release_control not called');
  assert((await stored()) === null, 'runner: local evening kept after release');
  assert(!(await rp.getByText('מנוהל מהטלפון של').count()), 'runner: "run by" shown with nobody running');
  // Nobody runs it: one tap, no question. Then the organizer takes it back.
  await rp.getByRole('button', { name: 'לנהל מהטלפון שלי' }).click();
  await rp.locator('.clock-ctrl').waitFor({ timeout: 5000 }).catch(() => errors.push('runner: no controls on the second take'));
  db.runner = ORG;
  db.runnerName = 'אלי';
  db.rev++;
  const sets = db.sets.length;
  await rp.locator('.btn-goal').first().click();
  await rp.getByRole('dialog').getByRole('button', { name: 'דילוג' }).click();
  await rp.waitForSelector('.live', { timeout: 5000 }).catch(() => errors.push('runner: still the controls after losing control'));
  await rp.getByText('הניהול עבר לאלי').waitFor({ timeout: 3000 }).catch(() => errors.push('runner: no "control moved" toast'));
  assert(db.sets.length === sets, 'runner: wrote after losing control');
  assert((await stored()) === null, 'runner: local evening kept after losing control');
  console.log(`runner: ${db.sets.length} live writes, revs ${db.sets.map((x) => x.rev).join(',')}`);
  await rctx.close();
}

// 14b. A player runner marks arrivals and leaves (v15): roster only (no new players), the smallest
// team, no rating-based suggestions; everything goes out in the live snapshot.
if (SB_URL) {
  const { ctx: lctx, page: lp, db } = await playerContext(browser, { me: 'p3', canRate: false });
  lp.on('pageerror', (e) => errors.push(`runner late: ${e.message}`));
  // ליאור (p12) isn't here tonight: yellow plays one short.
  db.data.teams[2].ids = db.data.teams[2].ids.filter((id) => id !== 'p12');
  db.data.players = db.data.players.filter((p) => p.id !== 'p12');
  const waitFor = async (fn, what) => {
    for (let i = 0; i < 40 && !fn(); i++) await lp.waitForTimeout(100);
    assert(fn(), `runner late: ${what}`);
  };
  await lp.goto(base);
  await lp.waitForSelector('.live');
  await lp.getByRole('button', { name: 'לנהל מהטלפון שלי' }).click();
  await lp.getByRole('dialog').getByRole('button', { name: 'לנהל מהטלפון שלי' }).click();
  await lp.locator('.clock-ctrl').waitFor({ timeout: 5000 });
  await lp.getByRole('button', { name: 'מישהו הגיע?' }).click();
  const sheet = lp.getByRole('dialog');
  assert((await sheet.locator('input').count()) === 1, 'runner late: only the guest name field (v23)');
  assert((await sheet.locator('.lw-strip').count()) === (await sheet.locator('form.late-new .lw-strip').count()), 'runner late: a level picker outside the guest form');
  assert(await sheet.getByRole('button', { name: 'מתן' }).count(), 'runner late: the bench not offered');
  await sheet.getByRole('button', { name: 'ליאור' }).click();
  await sheet.getByRole('button', { name: /^נכנס$/ }).click();
  await waitFor(() => db.data.teams[2].ids.includes('p12'), `arrival not published (${JSON.stringify(db.data.teams[2].ids)})`);
  assert(db.data.players.some((p) => p.id === 'p12'), 'runner late: arrival missing from players');
  await lp.getByRole('button', { name: 'מישהו עזב?' }).click();
  await sheet.getByRole('button', { name: 'יוסי' }).click();
  await sheet.getByRole('button', { name: 'עזב', exact: true }).click();
  await sheet.getByRole('button', { name: 'כן, הוא עזב' }).click();
  await sheet.getByText('להכניס מחליף?').waitFor({ timeout: 3000 }).catch(() => errors.push('runner late: no sub pick after a leave'));
  assert(!(await sheet.getByText('הכי מתאים').count()) && !(await sheet.getByText('האיזון').count()), 'runner late: a rating-based suggestion');
  await sheet.getByRole('button', { name: 'להשאיר ככה' }).click();
  await waitFor(() => !db.data.teams[2].ids.includes('p10'), 'leave not published');
  assert(db.data.gone?.some((p) => p.id === 'p10'), `runner late: who left not in the snapshot (${JSON.stringify(db.data.gone)})`);
  assert(db.data.subs.join() === 'p13', `runner late: bench ${db.data.subs}`);
  assert(!/"(attrs|levelVotes|cards|overall|weaknesses)":/.test(JSON.stringify(db.data)), 'runner late: ratings in the snapshot');
  // v23: a stranger turns up: the runner adds him as a guest (on the server, with a level) and he goes in.
  await lp.getByRole('button', { name: 'מישהו הגיע?' }).click();
  await sheet.getByPlaceholder('שם').fill('אבי');
  assert(await sheet.getByText('כבר יש שחקן בשם הזה').isVisible(), 'runner guest: a taken name is not stopped');
  await sheet.getByPlaceholder('שם').fill('זר מהמגרש');
  assert(!(await sheet.locator('.lw-strip [data-v="7.5"]').count()), 'runner guest: whole levels only (the server keeps integers)');
  await pickLevel(sheet, 8);
  await sheet.getByRole('button', { name: 'הוספה' }).click();
  await sheet.getByRole('button', { name: /^נכנס$/ }).click();
  const gid = db.guests?.[0]?.id;
  assert(gid && db.guests[0].name === 'זר מהמגרש' && db.guests[0].level === 8, `runner guest: add_guest not called with the level (${JSON.stringify(db.guests)})`);
  assert(!db.claimed.includes(gid), 'runner guest: the guest was claimed');
  await waitFor(() => db.data.players.some((p) => p.id === gid) && db.data.teams.some((t) => t.ids.includes(gid)), 'runner guest: not in tonight’s teams');
  assert(db.guests[0].regular === false, 'runner guest: a guest was sent as a regular');
  // "קבוע בקבוצה" from a player: add_guest with p_regular (the server keeps him a guest until an organizer approves).
  await lp.getByRole('button', { name: 'מישהו הגיע?' }).click();
  await sheet.getByPlaceholder('שם').fill('חבר חדש');
  await sheet.getByRole('radio', { name: 'קבוע בקבוצה' }).click();
  assert(await sheet.getByText('ייכנס כקבוע אחרי אישור מארגן').isVisible(), 'runner regular: no approval hint');
  await sheet.getByRole('button', { name: 'הוספה' }).click();
  await sheet.getByRole('button', { name: /^נכנס$/ }).click();
  const rid = db.guests?.[1]?.id;
  assert(rid && db.guests[1].name === 'חבר חדש' && db.guests[1].regular === true, `runner regular: add_guest not called with p_regular (${JSON.stringify(db.guests)})`);
  // Teams full by now: he waits with the sub (two are too few for a team, v38).
  await waitFor(() => db.data.teams.some((t) => t.ids.includes(rid)) || db.data.subs.includes(rid), 'runner regular: not here tonight');
  console.log(`runner late/left: ${db.sets.length} live writes`);
  await lctx.close();
}

// 19. WhatsApp import (v14), logged out on a mocked Supabase: the iPhone .zip export → the names
// checklist (most messages first, one already in the roster greyed, numbers unchecked) → no login
// (v40) → the quick rating (rate two, skip one, finish). Then the Android
// share target: a chat POSTed to ./share-target through the service worker opens the checklist.
// The phone's contacts (stubbed picker). No phone number is stored anywhere.
{
  const wctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  await wctx.addInitScript(() => {
    navigator.contacts = { select: async () => [{ name: ['רונן'] }, { name: ['‪+972 52-999-4567‬'] }, { name: [] }] };
  });
  const ws = cloudServer();
  await cloudRoutes(wctx, ws);
  const wp = await wctx.newPage();
  wp.on('pageerror', (e) => errors.push(`wa: ${e.message}`));
  const roster = () => wp.evaluate(() => JSON.parse(localStorage.getItem(`kochot:group:${JSON.parse(localStorage.getItem('kochot:groups')).currentId}`)).players);
  const sheet = wp.getByRole('dialog', { name: 'ייבוא רשימה' });
  const rating = wp.getByRole('dialog', { name: 'דירוג מהיר' });
  const fixture = (f) => new URL(`./fixtures/${f}`, import.meta.url).pathname;
  await wp.goto(base + '#players');
  await openAdd(wp);
  await wp.getByPlaceholder('איך קוראים לו?').fill('אבי');
  await wp.getByRole('button', { name: /^הוספה$/ }).click();
  await closeAdd(wp);
  await wp.getByRole('button', { name: /ייבוא רשימה/ }).click();
  assert(await sheet.getByRole('button', { name: "מצ'אט בוואטסאפ" }).isVisible(), 'wa: the WhatsApp button');
  assert(!(await sheet.locator('details.wa-help').evaluate((d) => d.open)), 'wa: the export hint starts folded');
  await sheet.getByLabel('קובץ לייבוא').setInputFiles(fixture('wa-chat-ios.zip'));
  await sheet.locator('.wa-picks').waitFor({ timeout: 5000 }).catch(() => errors.push('wa: no checklist from the zip'));
  const chips = await sheet.locator('.wa-picks .card-chip').evaluateAll((bs) => bs.map((b) => [b.textContent, b.getAttribute('aria-pressed'), b.disabled]));
  assert(
    JSON.stringify(chips.map((c) => c[0])) === JSON.stringify(['אלי', 'דני', 'Ben', 'יוסי כהן', 'אביכבר ברשימה', 'נועם', 'ליאור', 'עומר', '2 מספרים בלי שם']),
    `wa: checklist ${JSON.stringify(chips)}`,
  );
  assert(chips[4][2] === true && chips[8][1] === 'false' && chips[0][1] === 'true', `wa: greyed / unchecked ${JSON.stringify(chips)}`);
  for (const n of ['נועם', 'ליאור', 'עומר']) await sheet.getByRole('button', { name: n, exact: true }).click();
  await sheet.getByRole('button', { name: 'הוספת 4 שחקנים' }).click();
  assert(!(await wp.getByRole('dialog', { name: 'התחברות' }).count()), 'wa: 1 + 4 needs no login (v40)');
  await rating.waitFor({ timeout: 5000 }).catch(() => errors.push('wa: no quick rating'));
  assert((await rating.locator('.rate-progress').textContent()) === '1/4' && (await rating.locator('.rate-name').textContent()) === 'אלי', 'wa: rating starts at 1/4 אלי');
  assert(!(await rating.getByRole('button', { name: 'חזרה' }).count()), 'wa: no "חזרה" on the first player');
  await rating.getByRole('button', { name: 'התקפה', exact: true }).click();
  await pickLevel(rating, 8);
  await rating.getByRole('button', { name: 'הבא' }).click();
  assert((await rating.locator('.rate-progress').textContent()) === '2/4', 'wa: on to 2/4');
  await pickLevel(rating, 3);
  await rating.getByRole('button', { name: 'הבא' }).click();
  assert((await rating.locator('.rate-name').textContent()) === 'Ben', 'wa: 3/4 is Ben');
  // "חזרה" (v42): back to דני then אלי, each showing what was picked; change אלי, then forward again.
  const now = async () => [await rating.locator('.rate-progress').textContent(), await rating.locator('.rate-name').textContent(), await rating.locator('.lw-strip').getAttribute('aria-valuenow')].join(' ');
  await rating.getByRole('button', { name: 'חזרה' }).click();
  assert((await now()) === '2/4 דני 3', `wa back: 2/4 דני at 3 (${await now()})`);
  if (process.env.TOUR_SHOTS) await wp.waitForTimeout(400).then(() => wp.screenshot({ path: `${process.env.TOUR_SHOTS}/rate-back.png` }));
  await rating.getByRole('button', { name: 'חזרה' }).click();
  assert((await now()) === '1/4 אלי 8', `wa back: 1/4 אלי at 8 (${await now()})`);
  assert((await rating.getByRole('button', { name: 'התקפה', exact: true }).getAttribute('aria-pressed')) === 'true', 'wa back: אלי keeps התקפה');
  assert(!(await rating.getByRole('button', { name: 'חזרה' }).count()), 'wa back: no "חזרה" on the first player');
  await wp.waitForTimeout(300); // let the wheel settle on 8 first
  await pickLevel(rating, 9);
  await rating.getByRole('button', { name: 'הבא' }).click();
  await rating.getByRole('button', { name: 'הבא' }).click();
  assert((await now()) === '3/4 Ben 5', `wa back: forward again to Ben (${await now()})`);
  await rating.getByRole('button', { name: 'דילוג' }).click();
  assert((await rating.locator('.rate-progress').textContent()) === '4/4', 'wa: skip goes on');
  // A skipped player can be rated on the way back.
  await rating.getByRole('button', { name: 'חזרה' }).click();
  assert((await now()) === '3/4 Ben 5', `wa back: back to skipped Ben (${await now()})`);
  await wp.waitForTimeout(300);
  await pickLevel(rating, 7);
  await rating.getByRole('button', { name: 'הבא' }).click();
  assert((await rating.locator('.rate-progress').textContent()) === '4/4', 'wa back: on to 4/4');
  await rating.getByRole('button', { name: 'סיום' }).click();
  assert(!(await rating.count()), 'wa: "סיום" closes the rating');
  const after = await roster();
  const by = (n) => after.find((p) => p.name === n);
  assert(after.length === 5 && !by('נועם') && !after.some((p) => p.name.startsWith('בלי שם')), `wa: roster ${after.map((p) => p.name)}`);
  assert(by('אלי')?.attrs.overall === 9 && JSON.stringify(by('אלי')?.positions) === '["att"]', `wa: אלי ${JSON.stringify(by('אלי'))}`);
  assert(by('דני')?.attrs.overall === 3, `wa: דני ${by('דני')?.attrs.overall}`);
  assert(by('Ben')?.attrs.overall === 7 && !by('Ben')?.positions && !by('Ben')?.canGK && !by('Ben')?.levelVotes, `wa: skipped Ben rated 7 on the way back ${JSON.stringify(by('Ben'))}`);
  assert(by('יוסי כהן')?.attrs.overall === 5, 'wa: closed before יוסי כהן: 5');

  // Android share target, through the real service worker.
  await wp.waitForFunction(() => !!navigator.serviceWorker?.controller, null, { timeout: 15000 }).catch(() => errors.push('wa: no service worker'));
  const chat = readFileSync(fixture('wa-chat-android.txt'), 'utf8');
  await wp.evaluate((text) => {
    const f = Object.assign(document.createElement('form'), { method: 'POST', action: './share-target', enctype: 'multipart/form-data' });
    const input = Object.assign(document.createElement('input'), { type: 'file', name: 'file' });
    const dt = new DataTransfer();
    dt.items.add(new File([text], 'WhatsApp Chat with כדורגל.txt', { type: 'text/plain' }));
    input.files = dt.files;
    f.append(input);
    document.body.append(f);
    f.submit();
  }, chat);
  await sheet.locator('.wa-picks').waitFor({ timeout: 8000 }).catch(() => errors.push('wa: the share target did not open the checklist'));
  const shared = await sheet.locator('.wa-picks .card-chip').evaluateAll((bs) => bs.map((b) => b.textContent));
  assert(JSON.stringify(shared) === JSON.stringify(['שחר', 'אליכבר ברשימה', 'תומר', 'רז', 'מספר בלי שם']), `wa: shared checklist ${JSON.stringify(shared)}`);
  assert((await wp.evaluate(() => location.hash)) === '#players', 'wa: the share hash is cleaned');
  assert(!(await wp.evaluate(() => caches.keys())).includes('kochot-share'), 'wa: the shared chat is deleted once read');
  await sheet.getByRole('button', { name: 'הוספת 3 שחקנים' }).click();
  await rating.getByRole('button', { name: 'סיום' }).click();
  assert((await roster()).length === 8, 'wa: 3 more from the share');

  // Contacts (Android Chrome's picker, stubbed): names only.
  await wp.getByRole('button', { name: /ייבוא רשימה/ }).click();
  await sheet.getByRole('button', { name: 'מאנשי הקשר' }).click();
  assert(JSON.stringify(await sheet.locator('.wa-picks .card-chip').evaluateAll((bs) => bs.map((b) => b.textContent))) === '["רונן"]', 'wa: contacts checklist');
  await sheet.getByRole('button', { name: 'הוספת שחקן אחד' }).click();
  await pickLevel(rating, 6);
  assert(!(await rating.getByRole('button', { name: 'הבא' }).count()), 'wa: the last player has "סיום", not "הבא"');
  await rating.getByRole('button', { name: 'סיום' }).click();
  assert(!(await rating.count()) && (await roster()).find((p) => p.name === 'רונן')?.attrs.overall === 6, 'wa: contact added and rated, round over');

  // Nothing with a phone number, anywhere this phone keeps data.
  // (13-digit runs are millisecond timestamps, e.g. createdAt 1794567924719, and random uuids can hold
  // "4567" — neither is a phone.)
  const kept = (await wp.evaluate(async () => JSON.stringify(localStorage) + JSON.stringify(await caches.keys()))).replace(/\b\d{13}\b/g, '').replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, '');
  assert(!/4567|4321|0134/.test(kept), `wa: a phone number was stored (${(kept.match(/.{0,60}(4567|4321|0134).{0,20}/) ?? [''])[0]})`);
  assert(!/4567|4321/.test(JSON.stringify(ws.calls)), 'wa: a phone number was sent to the server');
  console.log(`whatsapp: ${(await roster()).length} players (zip, share target, contacts)`);
  await wctx.close();
}

// 20. First visit: "פעם ראשונה בכוחות?" once, then never again; not when arriving through an invite.
{
  const wc = await browser.newContext({ viewport: { width: 390, height: 844 }, welcome: true });
  const wp = await wc.newPage();
  wp.on('pageerror', (e) => errors.push(e.message));
  await wp.goto(base);
  const sheet = wp.getByRole('dialog', { name: /ברוכים הבאים לכוחות/ });
  assert(await sheet.isVisible(), 'welcome: shown on the first visit');
  assert(await sheet.getByRole("heading", { name: /קבוצות שוות/ }).isVisible(), "welcome: the headline");
  assert(await sheet.getByRole('button', { name: 'דילוג' }).isVisible(), 'welcome: "דילוג" is offered');
  await sheet.getByRole('button', { name: 'דילוג' }).click();
  assert(await wp.getByRole('dialog', { name: 'מי משחק אצלכם?' }).isVisible(), 'welcome: "דילוג" opens the paste sheet');
  await wp.evaluate(() => {
    const k = Object.keys(localStorage).filter((x) => x.startsWith('kochot:group'));
    k.forEach((x) => localStorage.removeItem(x));
    localStorage.removeItem('kochot:groups');
  });
  await wp.reload();
  assert((await wp.getByRole('dialog', { name: /ברוכים הבאים לכוחות/ }).count()) === 0, 'welcome: never again on this phone');
  await wc.close();
  const jc = await browser.newContext({ viewport: { width: 390, height: 844 }, welcome: true });
  const jp = await jc.newPage();
  await jp.goto(base + '#join=SOMETOKEN');
  await jp.waitForTimeout(500);
  assert((await jp.getByRole('dialog', { name: /ברוכים הבאים לכוחות/ }).count()) === 0, 'welcome: not shown when arriving through an invite');
  await jc.close();
}

// 20a2. An invite whose login reloaded the page (Android killed the tab while the mail app was open):
// no organizer splash, the invite's login sheet again over a neutral screen; logging in joins.
// Closing that sheet gives up on the invite (no sheet on the next load).
{
  const jc = await browser.newContext({ viewport: { width: 390, height: 844 }, welcome: true, serviceWorkers: 'block' });
  const js = cloudServer();
  const JG = '22222222-3333-4444-8555-777777777777';
  js.groups.set(JG, { name: 'שישי בערב', data: { v: 1, players: [{ id: 'j1', name: 'גיל', attrs: Object.fromEntries(['overall', 'stamina', 'passing', 'dribbling', 'shooting', 'defense', 'teamwork', 'leadership'].map((k) => [k, 6])), canGK: false, cards: [] }], constraints: { together: [], apart: [] } }, version: 1 });
  js.invites.RELOADTOK = { gid: JG, role: 'organizer' };
  await cloudRoutes(jc, js);
  await jc.route(/rpc\/invite_group_name/, (r) => r.fulfill({ contentType: 'application/json', body: JSON.stringify('שישי בערב') }));
  const jp = await jc.newPage();
  jp.on('pageerror', (e) => errors.push(`join reload: ${e.message}`));
  await jp.goto(base + '#join=RELOADTOK');
  const login = jp.getByRole('dialog', { name: 'התחברות' });
  await login.waitFor({ timeout: 5000 }).catch(() => errors.push('join reload: no login sheet on the invite'));
  await jp.reload(); // the tab came back without the address
  await login.waitFor({ timeout: 5000 }).catch(() => errors.push('join reload: the login sheet did not come back'));
  assert(!(await jp.getByRole('dialog', { name: /ברוכים הבאים לכוחות/ }).count()), 'join reload: no organizer splash');
  await jp.waitForFunction(() => document.querySelector('.sheet .lead')?.textContent.includes('״שישי בערב״'), null, { timeout: 5000 }).catch(() => errors.push('join reload: the sheet names the group'));
  assert(await jp.getByRole('heading', { name: 'מצטרפים לקבוצה' }).isVisible(), 'join reload: a neutral screen behind the login');
  assert(!(await jp.getByRole('button', { name: 'הוספת שחקנים' }).count()), 'join reload: not the organizer empty home');
  await loginInSheet(jp);
  await jp.getByText('הצטרפתם לקבוצה ״שישי בערב״').waitFor({ timeout: 10000 }).catch(() => errors.push('join reload: not joined after logging in'));
  assert((await jp.evaluate(() => localStorage.getItem('kochot:pendingJoin'))) === null, 'join reload: the pending invite is cleared');
  await jc.close();

  const xc = await browser.newContext({ viewport: { width: 390, height: 844 }, welcome: true, serviceWorkers: 'block' });
  await cloudRoutes(xc, cloudServer());
  const xp = await xc.newPage();
  await xp.goto(base + '#join=GIVEUP');
  const xs = xp.getByRole('dialog', { name: 'התחברות' });
  await xs.waitFor({ timeout: 5000 }).catch(() => errors.push('join give up: no login sheet'));
  await xs.getByRole('button', { name: 'סגירה' }).click();
  assert((await xp.evaluate(() => localStorage.getItem('kochot:pendingJoin'))) === null, 'join give up: closing the sheet drops the invite');
  await xp.reload();
  await xp.waitForTimeout(800);
  assert(!(await xs.count()), 'join give up: no login sheet on the next load');
  await xc.close();
}

// 20a3. v44: "עושים כוחות" with few of tonight's players rated asks once: "לדרג" opens the quick rating
// for the unrated ones only; "לחלק בכל זאת" splits; never asked again in the session (also after a reload).
{
  const shotDir = process.env.FEW_SHOTS;
  for (const choice of ['rate', 'anyway']) {
    const fc = await browser.newContext({ viewport: { width: 390, height: 844 }, fewRatings: true, colorScheme: 'light', deviceScaleFactor: shotDir ? 2 : 1 });
    const fp = await fc.newPage();
    fp.on('pageerror', (e) => errors.push(`few ratings: ${e.message}`));
    await fp.goto(base);
    await fp.getByRole('button', { name: 'הוספת שחקנים' }).click();
    const paste = fp.getByRole('dialog', { name: 'מי משחק אצלכם?' });
    await paste.getByLabel('השמות').fill(['אבי', 'בני', 'גל', 'דני', 'הדר', 'ורד'].join('\n'));
    await paste.getByRole('button', { name: 'הוספה (6)' }).click();
    const first = fp.getByRole('dialog', { name: 'בוא נדרג אותם' });
    await first.waitFor({ timeout: 5000 }).catch(() => errors.push('few ratings: no rating after adding'));
    await pickLevel(first, 8);
    await first.getByRole('button', { name: 'הבא' }).click();
    await first.getByRole('button', { name: 'סיום' }).last().click();
    await fp.getByRole('button', { name: 'עושים כוחות' }).click();
    const ask = fp.getByRole('dialog', { name: 'מעט דירוגים' });
    await ask.waitFor({ timeout: 5000 }).catch(() => errors.push('few ratings: no question with 1 of 6 rated'));
    assert(await ask.getByText('המערכת קלטה שיש מעט דירוגים. רוצה לדרג לפני שמחלקים?').isVisible(), 'few ratings: the line');
    if (shotDir && choice === 'rate') {
      mkdirSync(shotDir, { recursive: true });
      await fp.waitForFunction(() => !document.querySelector('.toast.show'), null, { timeout: 4000 }).catch(() => {});
      await fp.waitForTimeout(400);
      await fp.screenshot({ path: `${shotDir}/few-ratings-390-light.png` });
      await fp.setViewportSize({ width: 360, height: 740 });
      await fp.waitForTimeout(200);
      await fp.screenshot({ path: `${shotDir}/few-ratings-360-light.png` });
      await fp.setViewportSize({ width: 390, height: 844 });
    }
    if (choice === 'rate') {
      await ask.getByRole('button', { name: 'לדרג' }).click();
      const quick = fp.getByRole('dialog', { name: 'דירוג מהיר' });
      await quick.waitFor({ timeout: 5000 }).catch(() => errors.push('few ratings: "לדרג" opens no quick rating'));
      assert((await quick.locator('.rate-progress').textContent()) === '1/5' && (await quick.locator('.rate-name').textContent()) === 'בני', `few ratings: only the 5 unrated (${await quick.locator('.rate-progress').textContent()} ${await quick.locator('.rate-name').textContent()})`);
      await pickLevel(quick, 3);
      await quick.getByRole('button', { name: 'הבא' }).click();
      await quick.getByRole('button', { name: 'סיום' }).last().click();
      assert(!(await quick.count()), 'few ratings: "סיום" closes the quick rating');
      const lv = await fp.evaluate(() => JSON.parse(localStorage.getItem(`kochot:group:${JSON.parse(localStorage.getItem('kochot:groups')).currentId}`)).players.find((p) => p.name === 'בני').attrs.overall);
      assert(lv === 3, `few ratings: בני rated 3 (${lv})`);
      await fp.reload();
      await fp.getByRole('button', { name: 'עושים כוחות' }).click();
    } else {
      await ask.getByRole('button', { name: 'לחלק בכל זאת' }).click();
    }
    await teamsLogin(fp);
    await fp.locator('.team').first().waitFor({ timeout: 5000 }).catch(() => errors.push(`few ratings (${choice}): no teams`));
    assert(!(await ask.count()), `few ratings (${choice}): asked once only`);
    await fc.close();
  }
}

// 20b. v39: the fast start. A fresh phone → "בוא נתחיל" → paste 10 names (a numbered WhatsApp list and a
// phone number) → no login (v40) → "בוא נדרג אותם" one tap each (rate three, skip one, "סיום") → home
// with all 10 ticked, no tour offer on top → "עושים כוחות" asks to log in → logged in on the page
// (the email code) the teams are made right away.
{
  const sc = await browser.newContext({ viewport: { width: 390, height: 844 }, welcome: true, nudges: true });
  const scloud = cloudServer();
  await cloudRoutes(sc, scloud);
  const sp = await sc.newPage();
  sp.on('pageerror', (e) => errors.push(`start: ${e.message}`));
  await sp.goto(base);
  await sp.getByRole('dialog', { name: /ברוכים הבאים לכוחות/ }).getByRole('button', { name: 'דילוג' }).click();
  const paste = sp.getByRole('dialog', { name: 'מי משחק אצלכם?' });
  assert(await paste.isVisible(), 'start: "דילוג" opens the paste sheet');
  const names = ['אלי', 'דני', 'יוסי כהן', 'Ben', 'נועם', 'ליאור', 'עומר', 'רז', 'שחר', 'תומר'];
  await paste.getByLabel('השמות').fill(names.map((n, i) => `${i + 1}. ${n}`).join('\n') + '\n050-1234567\n');
  await paste.getByRole('button', { name: 'הוספה (10)' }).click();
  assert(!(await sp.getByRole('dialog', { name: 'התחברות' }).count()), 'start: pasting 10 needs no login');
  const rate = sp.getByRole('dialog', { name: 'בוא נדרג אותם' });
  await rate.waitFor({ timeout: 5000 }).catch(() => errors.push('start: no rating after adding'));
  assert((await rate.locator('.rate-progress').textContent()) === '1/10' && (await rate.locator('.rate-name').textContent()) === 'אלי', 'start: rating starts at 1/10 אלי');
  // The wheel (v40): starts at 5, halves, tap / arrow keys, "הבא" saves.
  const wheel = rate.locator('.lw-strip');
  assert((await wheel.getAttribute('role')) === 'slider' && (await wheel.getAttribute('aria-valuenow')) === '5', 'start: the wheel starts at 5');
  assert((await rate.locator('details.fold.more > summary').textContent()) === 'רוצה להוסיף עוד על השחקן?', 'start: the fold is "רוצה להוסיף עוד על השחקן?"');
  await pickLevel(rate, 8.5);
  await rate.getByRole('button', { name: 'הבא' }).click();
  await wheel.focus();
  for (let i = 0; i < 4; i++) await wheel.press('ArrowLeft');
  assert((await wheel.getAttribute('aria-valuenow')) === '3', `start: 4 × ArrowLeft from 5 gives 3 (${await wheel.getAttribute('aria-valuenow')})`);
  await rate.getByRole('button', { name: 'הבא' }).click();
  await pickLevel(rate, 6);
  await rate.getByRole('button', { name: 'הבא' }).click();
  assert((await rate.locator('.rate-name').textContent()) === 'Ben', 'start: 4/10 is Ben');
  await rate.getByRole('button', { name: 'דילוג' }).click();
  await pickLevel(rate, 9);
  await rate.getByRole('button', { name: 'הבא' }).click();
  await rate.getByRole('button', { name: 'סיום' }).click();
  assert(!(await rate.count()), 'start: "סיום" closes the rating');
  const roster = await sp.evaluate(() => JSON.parse(localStorage.getItem(`kochot:group:${JSON.parse(localStorage.getItem('kochot:groups')).currentId}`)).players);
  const lv = (n) => roster.find((p) => p.name === n)?.attrs.overall;
  assert(roster.length === 10 && !roster.some((p) => /\d{4}/.test(p.name)), `start: roster ${roster.map((p) => p.name)}`);
  assert(lv('אלי') === 8.5 && lv('דני') === 3 && lv('יוסי כהן') === 6 && lv('Ben') === 5 && lv('נועם') === 9 && lv('תומר') === 5, `start: levels ${roster.map((p) => `${p.name}=${p.attrs.overall}`)}`);
  assert((await sp.locator('ul.attend input:checked').count()) === 10, 'start: all 10 ticked for tonight');
  assert(await sp.getByRole('radiogroup', { name: 'כמה בקבוצה' }).isVisible(), 'start: the team size picker is on the home screen');
  await sp.waitForTimeout(300);
  assert(!(await sp.locator('.coach').count()), 'start: no tour on top of the fresh start');
  await sp.getByRole('button', { name: 'עושים כוחות' }).click();
  assert(await sp.getByRole('dialog', { name: 'התחברות' }).getByText('כדי לעשות כוחות צריך להתחבר').isVisible(), 'start: עושים כוחות asks to log in');
  await loginInSheet(sp);
  await sp.locator('.team').first().waitFor({ timeout: 5000 }).catch(() => errors.push('start: no teams after logging in'));
  assert((await sp.locator('.team').count()) >= 2, 'start: teams made');
  await sc.close();
}

// 20b1. v40: a login that reloads the page (the Google redirect) loses nothing. A fresh phone → "בוא
// נתחיל" → paste 6 → rate → home, all 6 ticked → "עושים כוחות" → the login sheet; "logged in" in a new
// page load (a stored session) → home again, no welcome, all 6 ticked with their levels → "עושים
// כוחות" makes the teams; the group goes to the cloud with them.
{
  const kc = await browser.newContext({ viewport: { width: 390, height: 844 }, welcome: true });
  const kcloud = cloudServer();
  await cloudRoutes(kc, kcloud);
  const kp = await kc.newPage();
  kp.on('pageerror', (e) => errors.push(`keep names: ${e.message}`));
  await kp.goto(base);
  await kp.getByRole('dialog', { name: /ברוכים הבאים לכוחות/ }).getByRole('button', { name: 'דילוג' }).click();
  const paste = kp.getByRole('dialog', { name: 'מי משחק אצלכם?' });
  const names = ['אלי', 'דני', 'יוסי', 'נועם', 'ליאור', 'עומר'];
  await paste.getByLabel('השמות').fill(names.join('\n'));
  await paste.getByRole('button', { name: 'הוספה (6)' }).click();
  const login = kp.getByRole('dialog', { name: 'התחברות' });
  const rate = kp.getByRole('dialog', { name: 'בוא נדרג אותם' });
  await rate.waitFor({ timeout: 5000 }).catch(() => errors.push('keep names: no rating after pasting 6'));
  assert(!(await login.count()), 'keep names: pasting 6 needs no login');
  await pickLevel(rate, 7);
  await rate.getByRole('button', { name: 'הבא' }).click();
  await rate.getByRole('button', { name: 'סיום' }).click();
  assert((await kp.locator('ul.attend input:checked').count()) === 6, 'keep names: all 6 ticked for tonight');
  await kp.getByRole('button', { name: 'עושים כוחות' }).click();
  await login.waitFor({ timeout: 5000 }).catch(() => errors.push('keep names: no login sheet on עושים כוחות'));
  assert(!(await kp.locator('.team').count()), 'keep names: no teams before the login');
  // The login finishes in a new page load (as after the Google redirect): a stored session, then reload.
  await kp.evaluate(() => {
    const b64 = (o) => btoa(JSON.stringify(o)).replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
    const me = '00000000-0000-4000-8000-0000000000dd';
    const exp = Math.floor(Date.now() / 1000) + 3600;
    const user = { id: me, aud: 'authenticated', role: 'authenticated', email: 'test@example.test', app_metadata: { provider: 'google' }, user_metadata: {}, created_at: '2026-10-21T10:00:00Z' };
    const access_token = `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64({ sub: me, exp, role: 'authenticated', aud: 'authenticated' })}.c2ln`;
    localStorage.setItem('sb-cieyeoyuwddobrxjcffw-auth-token', JSON.stringify({ access_token, refresh_token: 'r', token_type: 'bearer', expires_in: 3600, expires_at: exp, user }));
  });
  await kp.reload();
  await kp.waitForTimeout(800);
  assert(!(await kp.getByRole('dialog', { name: /ברוכים הבאים לכוחות/ }).count()), 'keep names: no welcome after the login reload');
  assert(!(await login.count()), 'keep names: no login sheet after the reload');
  const roster = await kp.evaluate(() => JSON.parse(localStorage.getItem(`kochot:group:${JSON.parse(localStorage.getItem('kochot:groups')).currentId}`)).players);
  assert(roster.length === 6 && names.every((n) => roster.some((p) => p.name === n)), `keep names: roster after login ${roster.map((p) => p.name)}`);
  assert(roster.find((p) => p.name === 'אלי')?.attrs.overall === 7, 'keep names: the rating sticks');
  assert((await kp.locator('ul.attend input:checked').count()) === 6, 'keep names: all 6 still ticked after the reload');
  await kp.getByRole('button', { name: 'עושים כוחות' }).click();
  await kp.locator('.team').first().waitFor({ timeout: 5000 }).catch(() => errors.push('keep names: no teams after the login'));
  assert(!(await login.count()), 'keep names: logged in, עושים כוחות just makes the teams');
  await kp.waitForFunction(() => JSON.parse(localStorage.getItem('kochot:groups')).groups.some((g) => g.synced), null, { timeout: 8000 }).catch(() => errors.push('keep names: the group is not uploaded after login'));
  assert([...kcloud.groups.values()].some((g) => g.data?.players?.length === 6), 'keep names: the cloud group has the 6');
  await kc.close();
}

// 20b2. v44: a snapshot in the quick rating. A fresh phone pastes 6 → the camera circle beside the name
// takes a picture (a file here) → the photo is in the circle at once, also after going back → home: the
// snapped player's photo in the attendance list, initials for the rest (a local group) → after a reload
// still there → "עושים כוחות" → login → the group goes up, then the photo: <pid>.webp + set_player_photo.
{
  const nc = await browser.newContext({ viewport: { width: 390, height: 844 }, welcome: true });
  const ncloud = cloudServer();
  await cloudRoutes(nc, ncloud);
  const np = await nc.newPage();
  np.on('pageerror', (e) => errors.push(`snap: ${e.message}`));
  await np.goto(base);
  await np.getByRole('dialog', { name: /ברוכים הבאים לכוחות/ }).getByRole('button', { name: 'דילוג' }).click();
  const paste = np.getByRole('dialog', { name: 'מי משחק אצלכם?' });
  await paste.getByLabel('השמות').fill('אלי\nדני\nיוסי\nנועם\nליאור\nעומר');
  await paste.getByRole('button', { name: 'הוספה (6)' }).click();
  const rate = np.getByRole('dialog', { name: 'בוא נדרג אותם' });
  await rate.waitFor({ timeout: 5000 }).catch(() => errors.push('snap: no rating'));
  const snapBtn = rate.getByRole('button', { name: 'צילום של אלי' });
  assert(await snapBtn.isVisible(), 'snap: a camera circle beside the name');
  assert((await rate.locator('.snap-btn input[type=file]').getAttribute('capture')) === 'environment', 'snap: opens the back camera');
  const png = await np.evaluate(async () => {
    const c = document.createElement('canvas');
    c.width = 600;
    c.height = 800;
    const x = c.getContext('2d');
    x.fillStyle = '#c33';
    x.fillRect(0, 0, 600, 800);
    x.fillStyle = '#fc6';
    x.beginPath();
    x.arc(300, 300, 140, 0, 7);
    x.fill();
    return c.toDataURL('image/png').split(',')[1];
  });
  await rate.locator('.snap-btn input[type=file]').setInputFiles({ name: 'p.png', mimeType: 'image/png', buffer: Buffer.from(png, 'base64') });
  await rate.locator('.snap-btn.has img').waitFor({ timeout: 5000 }).catch(() => errors.push('snap: no photo in the circle'));
  assert(await rate.getByRole('button', { name: 'צילום מחדש של אלי' }).isVisible(), 'snap: tap again to retake');
  const snaps = await np.evaluate(() => JSON.parse(localStorage.getItem('kochot:snaps') ?? '{}'));
  assert(Object.keys(snaps).length === 1, `snap: one snapshot kept on the phone ${JSON.stringify(snaps)}`);
  if (process.env.SNAP_SHOTS) await np.waitForTimeout(300).then(() => np.screenshot({ path: `${process.env.SNAP_SHOTS}/rate-photo-light.png` }));
  await rate.getByRole('button', { name: 'הבא' }).click();
  assert(await rate.getByRole('button', { name: 'צילום של דני' }).isVisible(), 'snap: the next player has an empty circle');
  if (process.env.SNAP_SHOTS) await np.waitForTimeout(300).then(() => np.screenshot({ path: `${process.env.SNAP_SHOTS}/rate-empty-light.png` }));
  await rate.getByRole('button', { name: 'חזרה' }).click();
  assert(await rate.locator('.snap-btn.has img').isVisible(), 'snap: back on אלי his photo is there');
  await rate.getByRole('button', { name: 'סיום' }).last().click();
  await np.locator('ul.attend').waitFor();
  const avatars = async () =>
    np.locator('ul.attend li').evaluateAll((ls) => ls.map((l) => [l.textContent.trim(), l.querySelector('img.p-avatar') ? 'img' : l.querySelector('.avatar-letter') ? 'letter' : '-']));
  const a1 = await avatars();
  assert(a1.some(([t, k]) => t.includes('אלי') && k === 'img') && a1.filter(([, k]) => k === 'letter').length === 5, `snap: attendance avatars ${JSON.stringify(a1)}`);
  await np.reload();
  await np.locator('ul.attend img.p-avatar').first().waitFor({ timeout: 5000 }).catch(() => errors.push('snap: the photo is gone after a reload'));
  if (process.env.SNAP_SHOTS) await np.screenshot({ path: `${process.env.SNAP_SHOTS}/home-photos-light.png` });
  await np.getByRole('button', { name: 'עושים כוחות' }).click();
  await loginInSheet(np);
  await np.locator('.team').first().waitFor({ timeout: 5000 }).catch(() => errors.push('snap: no teams after logging in'));
  for (let i = 0; i < 60 && !ncloud.calls.some((c) => c.rpc === 'set_player_photo'); i++) await np.waitForTimeout(100);
  const up = ncloud.calls.filter((c) => c.storage === 'POST' || c.storage === 'PUT');
  const set = ncloud.calls.filter((c) => c.rpc === 'set_player_photo');
  const eli = [...ncloud.groups.values()][0]?.data?.players?.find((p) => p.name === 'אלי');
  assert(up.length === 1 && eli && up[0].path.endsWith(`/${eli.id}.webp`), `snap: uploaded ${JSON.stringify(up)}`);
  assert(set.length === 1 && set[0].body.p_player_id === eli?.id && set[0].body.p_version === Object.values(snaps)[0], `snap: set_player_photo ${JSON.stringify(set)}`);
  assert((await np.evaluate(() => localStorage.getItem('kochot:snaps'))) === '{}', 'snap: nothing left waiting');
  if (process.env.SNAP_SHOTS) await np.screenshot({ path: `${process.env.SNAP_SHOTS}/teams-photos-light.png` });
  await nc.close();
}

// 20a. v39: the tour across the screens. A fresh organizer → "סיור קצר" → a demo group with the sample
// squad: home (size + list, split) → teams (the tour makes them: score + swap) → match → home (players).
// v46: 5 steps; "הבנתי" looks and is ready at once (a double tap moves one step only); taps outside do nothing. "יאללה, מתחילים" → his own empty group,
// the demo gone, straight into the paste flow. Then with a roster: replay from help, skip from the
// middle → back on help with his data untouched; Escape quits too.
{
  const shots = process.env.TOUR_SHOTS;
  const tc = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: shots ? 2 : 1, welcome: true, nudges: true });
  const tp = await tc.newPage();
  tp.on('pageerror', (e) => errors.push(`tour: ${e.message}`));
  const stored = () => tp.evaluate(() => Object.fromEntries(Object.keys(localStorage).filter((k) => k.startsWith('kochot:group')).map((k) => [k, localStorage.getItem(k)])));
  await tp.goto(base);
  const before = await stored();
  await tp.getByRole('dialog', { name: /ברוכים הבאים לכוחות/ }).getByRole('button', { name: 'בוא נתחיל' }).click();
  const coach = tp.getByRole('dialog', { name: /^סיור/ });
  await coach.waitFor({ timeout: 5000 }).catch(() => errors.push('tour: no tour after "בוא נתחיל"'));
  const next = tp.locator('.coach-next');
  const stepNo = async () => Number((await coach.getAttribute('aria-label'))?.match(/^סיור · (\d+) מתוך/)?.[1]);
  const total = Number((await coach.getAttribute('aria-label'))?.match(/מתוך (\d+)/)?.[1]);
  assert(total === 5, `tour: organizer steps ${total}`);
  // v46: no pale "wait" on "הבנתי": it looks ready as soon as the note shows.
  await tp.locator('.coach-next').waitFor();
  assert(await tp.evaluate(() => getComputedStyle(document.querySelector('.coach-next')).opacity === '1'), 'tour: "הבנתי" looks disabled');
  const routes = [];
  const texts = [];
  for (let i = 1; i <= total; i++) {
    await tp.locator('.coach-next[data-ready]').waitFor({ timeout: 8000 }).catch(() => errors.push(`tour: step ${i} never ready`));
    await tp.locator('.coach-ring').waitFor({ timeout: 3000 }).catch(() => errors.push(`tour: step ${i} no outline`));
    await tp.waitForTimeout(500);
    routes.push(await tp.evaluate(() => location.hash.slice(1)));
    texts.push(await tp.locator('.coach-note').textContent());
    const box = await tp.locator('.coach-box').boundingBox();
    assert(box && box.x >= 0 && box.x + box.width <= 390 && box.y >= 0 && box.y + box.height <= 844, `tour: note ${i} off screen ${JSON.stringify(box)}`);
    if (i === 1) {
      assert(await tp.locator('.coach-box').getByRole('button', { name: 'דלג' }).isVisible(), 'tour: "דלג" on the first step');
      assert((await tp.locator('.group-name-text').textContent()) === 'הקבוצה לדוגמה', 'tour: runs on the demo group');
      await tp.mouse.click(200, 300);
      assert((await stepNo()) === 1, 'tour: a tap outside moved the tour');
    }
    if (i === 2) assert(await tp.getByRole('button', { name: 'דלג על הסיור' }).isVisible() && (await tp.getByRole('button', { name: 'חזרה' }).count()) === 1, 'tour: later steps have חזרה + דלג על הסיור');
    if (i === 3) assert((await tp.locator('.team').count()) === 2, 'tour: the tour made the teams');
    if (shots) await tp.screenshot({ path: `${shots}/tour-step${i}.png` });
    if (i === 1) {
      // A double tap on "הבנתי" moves one step, not two.
      await tp.evaluate(() => {
        const b = document.querySelector('.coach-next');
        b.click();
        setTimeout(() => document.querySelector('.coach-next')?.click(), 120);
      });
      await tp.locator('.coach-next[data-ready]').waitFor({ timeout: 5000 });
      await tp.waitForTimeout(300);
      assert((await stepNo()) === 2, `tour: a double tap moved to step ${await stepNo()}`);
      await tp.locator('.coach-back').click();
      await tp.locator('.coach-next[data-ready]').waitFor({ timeout: 5000 });
    }
    if (i === 4) {
      // Back a step and forward again.
      await tp.locator('.coach-back').click();
      await tp.locator('.coach-next[data-ready]').waitFor({ timeout: 5000 });
      assert((await stepNo()) === 3, 'tour: חזרה goes back a step');
      await next.click();
      await tp.locator('.coach-next[data-ready]').waitFor({ timeout: 5000 });
    }
    assert((await next.textContent()) === (i === total ? 'יאללה, מתחילים' : 'הבנתי'), `tour: button on step ${i}`);
    await next.click();
  }
  assert(JSON.stringify(routes) === JSON.stringify(['home', 'home', 'teams', 'match', 'home']), `tour: screens ${routes}`);
  assert(texts[0].startsWith('מסמנים מי הגיע') && texts[2].includes('להחלפה') && texts[total - 1].startsWith('כאן מוסיפים שחקנים'), `tour: notes ${JSON.stringify(texts)}`);
  await coach.waitFor({ state: 'detached', timeout: 3000 }).catch(() => errors.push('tour: still open after "יאללה, מתחילים"'));
  assert(await tp.getByRole('dialog', { name: 'מי משחק אצלכם?' }).isVisible(), 'tour: ends in the paste flow on an empty roster');
  if (shots) await tp.screenshot({ path: `${shots}/tour-end.png` });
  assert((await tp.locator('.group-name-text').textContent()) === 'הקבוצה שלי', 'tour: back on his own group');
  assert(JSON.stringify(await stored()) === JSON.stringify(before), 'tour: the demo touched the stored groups');
  assert(await tp.evaluate(() => localStorage.getItem('kochot:tour:org') === 'true'), 'tour: remembered');
  // With a roster of his own: replay from help, skip in the middle → back on help, data the same.
  await tp.getByRole('dialog', { name: 'מי משחק אצלכם?' }).getByRole('button', { name: 'סגירה' }).click();
  await tp.getByRole('button', { name: 'לנסות עם סגל לדוגמה' }).click();
  await tp.locator('ul.attend li').first().click();
  const mine = await stored();
  await tp.getByRole('button', { name: 'שאלות ותשובות' }).click();
  await tp.getByRole('button', { name: 'סיור באפליקציה' }).click();
  await coach.waitFor({ timeout: 5000 }).catch(() => errors.push('tour: no replay from help'));
  for (let i = 1; i <= 2; i++) {
    await tp.locator('.coach-next[data-ready]').waitFor({ timeout: 8000 });
    await next.click();
  }
  await tp.locator('.coach-next[data-ready]').waitFor({ timeout: 8000 });
  assert((await stepNo()) === 3 && (await tp.evaluate(() => location.hash)) === '#teams', 'tour: replay reaches the teams');
  await tp.getByRole('button', { name: 'דלג על הסיור' }).click();
  await coach.waitFor({ state: 'detached', timeout: 3000 }).catch(() => errors.push('tour: skip did not close it'));
  assert((await tp.evaluate(() => location.hash)) === '#help' && (await tp.locator('.topbar-title').textContent()) === 'שאלות ותשובות', 'tour: skip goes back to where he was (help)');
  assert(!(await tp.getByRole('dialog', { name: 'מי משחק אצלכם?' }).count()), 'tour: no paste flow with a roster');
  assert(JSON.stringify(await stored()) === JSON.stringify(mine), 'tour: his roster changed by the tour');
  await tp.getByRole('button', { name: 'חזרה' }).click();
  assert(!(await tp.getByRole('button', { name: 'חזרה לקבוצות' }).count()) && (await tp.locator('ul.attend input:checked').count()) === 13, 'tour: his home as he left it, no demo teams');
  await tp.getByRole('button', { name: 'שאלות ותשובות' }).click();
  await tp.getByRole('button', { name: 'סיור באפליקציה' }).click();
  await coach.waitFor({ timeout: 5000 });
  await tp.keyboard.press('Escape');
  await coach.waitFor({ state: 'detached', timeout: 3000 }).catch(() => errors.push('tour: Escape did not quit'));
  console.log(`tour: ${total} organizer steps across ${[...new Set(routes)].join('/')}, demo gone, paste flow, skip, replay`);
  await tc.close();
}

// 20a1. v39: a player's first visit to a group he just got (no match on): the short tour of his home, by
// itself, once.
if (SB_URL) {
  const shots = process.env.TOUR_SHOTS;
  const { ctx: pc, page: pp } = await playerContext(browser, { me: 'p3', live: false, nudges: true });
  pp.on('pageerror', (e) => errors.push(`player tour: ${e.message}`));
  await pp.goto(base);
  const coach = pp.getByRole('dialog', { name: /^סיור/ });
  await coach.waitFor({ timeout: 10000 }).catch(() => errors.push('player tour: not started on the first visit'));
  const total = Number((await coach.getAttribute('aria-label'))?.match(/מתוך (\d+)/)?.[1]);
  assert(total >= 2 && total <= 5, `player tour: ${total} steps`);
  const texts = [];
  for (let i = 1; i <= total; i++) {
    await pp.locator('.coach-next[data-ready]').waitFor({ timeout: 8000 });
    await pp.waitForTimeout(400);
    texts.push(await pp.locator('.coach-note').textContent());
    if (shots) await pp.screenshot({ path: `${shots}/tour-player${i}.png` });
    await pp.locator('.coach-next').click();
  }
  assert(texts[0].startsWith('כאן רואים את הערב'), `player tour: notes ${JSON.stringify(texts)}`);
  // v46: any phone can run the evening; the cards icon is where his card is designed; never a level.
  assert(texts.some((t) => t.startsWith('גם אתה יכול לנהל ערב')), `player tour: no "run it from your phone" step ${JSON.stringify(texts)}`);
  assert(texts.some((t) => t.startsWith('הקלפים של כולם') && t.includes('מעצבים')), `player tour: cards step ${JSON.stringify(texts)}`);
  assert(!texts.some((t) => /רמה|רמות/.test(t)), 'player tour: mentions a level');
  await coach.waitFor({ state: 'detached', timeout: 3000 }).catch(() => errors.push('player tour: still open'));
  assert(!(await pp.getByRole('dialog', { name: 'מי משחק אצלכם?' }).count()), 'player tour: no paste flow for a player');
  await pp.reload();
  await pp.locator('[data-tour="tonight"]').waitFor({ timeout: 10000 });
  await pp.waitForTimeout(800);
  assert(!(await coach.count()), 'player tour: again after a reload');
  console.log(`player tour: ${total} steps, once`);
  await pc.close();
}

// 20a2. v36: a player with a claimed player and no photo: "עצבו את הקלף שלכם" (once per group on this
// phone). "לעצב" opens the card maker for him; "אחר כך" hides it for good.
if (SB_URL) {
  const shots = process.env.TOUR_SHOTS;
  const { ctx: ic, page: ip } = await playerContext(browser, { me: 'p3', canRate: false, live: false, nudges: true });
  ip.on('pageerror', (e) => errors.push(`card invite: ${e.message}`));
  // The group is new on this phone (the tour would come first): the tour was offered in an earlier visit.
  await ic.addInitScript(() => localStorage.setItem('kochot:tour:player', 'true'));
  await ip.goto(base);
  await ip.getByText('אין ערב עכשיו').waitFor({ timeout: 10000 });
  const invite = ip.locator('.card-invite');
  await invite.waitFor({ timeout: 3000 }).catch(() => errors.push('card invite: not shown'));
  assert((await invite.getByRole('heading').textContent()) === 'עצבו את הקלף שלכם', 'card invite: text');
  assert(await invite.locator('svg.player-card, .player-card').count(), 'card invite: a mini card');
  if (shots) await ip.screenshot({ path: `${shots}/tour-card-invite.png` });
  await invite.getByRole('button', { name: 'לעצב' }).click();
  const maker = ip.getByRole('dialog', { name: 'גיל' });
  await maker.waitFor({ timeout: 5000 }).catch(() => errors.push('card invite: לעצב did not open the card maker'));
  assert(await maker.getByRole('button', { name: /צילום/ }).first().isVisible(), 'card invite: the maker shows צילום');
  await ip.keyboard.press('Escape');
  await ip.waitForTimeout(200);
  assert(!(await ip.locator('.card-invite').count()), 'card invite: gone after לעצב');
  await ip.reload();
  await ip.getByText('אין ערב עכשיו').waitFor({ timeout: 10000 });
  await ip.waitForTimeout(400);
  assert(!(await ip.locator('.card-invite').count()), 'card invite: back after לעצב + reload');
  // Again with a clean flag: "אחר כך".
  await ip.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith('kochot:card-invite:')).forEach((k) => localStorage.removeItem(k)));
  await ip.reload();
  await invite.waitFor({ timeout: 5000 }).catch(() => errors.push('card invite: not shown again with a clean flag'));
  await invite.getByRole('button', { name: 'אחר כך' }).click();
  assert(!(await ip.locator('.card-invite').count()), 'card invite: אחר כך hides it');
  await ip.reload();
  await ip.getByText('אין ערב עכשיו').waitFor({ timeout: 10000 });
  await ip.waitForTimeout(400);
  assert(!(await ip.locator('.card-invite').count()), 'card invite: back after אחר כך + reload');
  console.log('card invite: shown, opens the maker, אחר כך sticks');
  await ic.close();
}

// 20b. Keeper order (rotating keepers): the team cards are plain lists; "סדר שוערים" never opens by
// itself: a small note at the top offers it ("כן" opens a centered modal). Dragging the handle or
// tapping two swaps them, a "לא בשער" player isn't in it, and one can be taken out of goal and back.
// Toasts sit at the top, light, never over the dock.
{
  const kc = await browser.newContext({ viewport: { width: 390, height: 844 }, gkIntro: true });
  const kp = await kc.newPage();
  kp.on('pageerror', (e) => errors.push(`gk order: ${e.message}`));
  const stored = () => kp.evaluate(() => JSON.parse(localStorage.getItem(`kochot:group:${JSON.parse(localStorage.getItem('kochot:groups')).currentId}`)));
  await kp.goto(base);
  await kp.getByRole('button', { name: 'לנסות עם סגל לדוגמה' }).click();
  const out = (await stored()).players[0];
  await kp.goto(base + '#players');
  await kp.locator('.roster li', { hasText: out.name }).first().locator('.swipe-content > button').click();
  await kp.locator('.sheet').getByRole('button', { name: 'לא בשער' }).click();
  await kp.locator('.sheet').getByRole('button', { name: 'שמירה' }).click();
  assert(!(await kp.locator('.toast.show').count()), 'gk order: no "נשמר" toast after editing a player');
  const saved = (await stored()).players.find((x) => x.id === out.id);
  assert(saved.noGK === true && saved.canGK === false, `gk order: "לא בשער" saved ${JSON.stringify(saved)}`);
  await kp.goto(base + '#home');
  if (!(await kp.getByRole('button', { name: 'עושים כוחות' }).isEnabled())) await kp.getByRole('button', { name: /^כולם$/ }).click();
  const st = await stored();
  if (!st.presentIds.includes(out.id)) await kp.locator('ul.attend label', { hasText: out.name }).first().click();
  await kp.getByRole('button', { name: 'עושים כוחות' }).click(); await teamsLogin(kp);
  await kp.waitForSelector('.team');
  const sheet = kp.getByRole('dialog', { name: 'סדר שוערים' });
  const offer = kp.locator('.toast.show', { hasText: 'סדר שוערים' });
  await offer.waitFor({ timeout: 4000 }).catch(() => errors.push('gk order: no offer note after making teams'));
  assert((await sheet.count()) === 0, 'gk order: never opens by itself');
  // The note: at the top under the bar, light, not over "יאללה, למשחק".
  const tb = await kp.locator('.toast').boundingBox();
  const bar = await kp.locator('.topbar').boundingBox();
  const dock = await kp.getByRole('button', { name: /יאללה, למשחק/ }).boundingBox();
  assert(tb && bar && tb.y >= bar.y + bar.height - 4 && tb.y < 140, `toast: at the top ${JSON.stringify(tb)}`);
  assert(!dock || tb.y + tb.height < dock.y, 'toast: not over the start button');
  const bg = await kp.locator('.toast').evaluate((e) => getComputedStyle(e).backgroundColor);
  const btnBg = await kp.getByRole('button', { name: /יאללה, למשחק/ }).evaluate((e) => getComputedStyle(e).backgroundColor);
  assert(bg !== btnBg, `toast: doesn't look like the main button ${bg}`);
  assert((await kp.locator('.team .slot').count()) === 0 && !(await kp.locator('.team-grid').innerText()).includes('🧤'), 'gk order: team cards have no 🧤 or numbers');
  await offer.getByRole('button', { name: 'כן' }).click();
  await sheet.waitFor({ timeout: 2000 }).catch(() => errors.push('gk order: "כן" did not open it'));
  assert(await kp.locator('.sheet-backdrop.center .sheet-center', { has: kp.locator('.gk-teams') }).isVisible(), 'gk order: a centered modal');
  assert((await sheet.getByText('מתחלפים כל גול').count()) === 1, 'gk order: says how they switch');
  const r = (await stored()).result;
  const t = r.assignment[r.playerIds.indexOf(out.id)];
  assert(t >= 0, 'gk order: the "לא בשער" player is on a team');
  const listsOf = () => sheet.locator('.gk-team').evaluateAll((cs) => cs.map((c) => [...c.querySelectorAll('ol .name')].map((n) => n.textContent)));
  const lists = await listsOf();
  assert(lists.length === r.numTeams && !lists.flat().includes(out.name), `gk order: "לא בשער" not in the order ${JSON.stringify(lists)}`);
  assert((await sheet.locator('.gk-team').nth(t).locator('.gk-out').innerText()).includes(out.name), 'gk order: listed as "לא בשער"');
  assert(JSON.stringify((await sheet.locator('.gk-team').first().locator('ol .slot').allInnerTexts()).slice(0, 3)) === '["1","2","3"]', 'gk order: numbered 1, 2, 3');
  // Tap two to swap: the order is saved in result.gkOrder.
  const [n1, n2] = lists[0];
  await sheet.locator('.gk-team').first().getByRole('button', { name: n1 }).click();
  await sheet.locator('.gk-team').first().getByRole('button', { name: n2 }).click();
  const after = await sheet.locator('.gk-team').first().locator('ol .name').allInnerTexts();
  assert(after[0] === n2 && after[1] === n1, `gk order: swapped on screen ${after}`);
  const nameOf = new Map((await stored()).players.map((x) => [x.id, x.name]));
  const gkNames = async (team) => (await stored()).result.gkOrder[team].map((id) => nameOf.get(id));
  const g0 = await gkNames(0);
  assert(g0[0] === n2 && g0[1] === n1, `gk order: swap saved ${g0}`);
  // Drag the handle of #1 onto #3: they swap places.
  {
    const rows = sheet.locator('.gk-team').first().locator('ol li');
    const third = await rows.nth(2).locator('.name').innerText();
    const from = await rows.nth(0).locator('.gk-grip').boundingBox();
    const to = await rows.nth(2).boundingBox();
    await kp.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
    await kp.mouse.down();
    await kp.mouse.move(from.x + from.width / 2, to.y + to.height / 2 - 10, { steps: 6 });
    await kp.mouse.move(from.x + from.width / 2, to.y + to.height / 2, { steps: 2 });
    await kp.mouse.up();
    const dragged = await sheet.locator('.gk-team').first().locator('ol .name').allInnerTexts();
    assert(dragged[0] === third && dragged[2] === n2, `gk order: drag swapped on screen ${dragged}`);
    const g = await gkNames(0);
    assert(g[0] === third && g[2] === n2, `gk order: drag saved ${g}`);
  }
  // Take one out of goal (this evening only: result.outGK, not his "לא בשער"), back, and out again.
  let who;
  {
    const team = sheet.locator('.gk-team').first();
    who = (await team.locator('ol .name').allInnerTexts())[1];
    const takeOut = async () => {
      await team.getByRole('button', { name: who }).click();
      await team.getByRole('button', { name: `להוציא את ${who} מהשער` }).click();
    };
    await takeOut();
    assert(!(await team.locator('ol .name').allInnerTexts()).includes(who) && (await team.locator('.gk-out').innerText()).includes(who), 'gk order: taken out of goal');
    const st = await stored();
    const p = st.players.find((x) => x.name === who);
    assert(st.result.outGK?.includes(p.id) && !p.noGK, `gk order: out of goal for tonight only ${JSON.stringify(st.result.outGK)} ${p.noGK}`);
    await team.getByRole('button', { name: `להחזיר את ${who} לשער` }).click();
    assert((await team.locator('ol .name').allInnerTexts()).includes(who), 'gk order: put back in goal');
    assert(!(await stored()).result.outGK, 'gk order: back in goal saved');
    await takeOut();
    if (process.env.GK_SHOTS) await kp.waitForTimeout(300).then(() => kp.screenshot({ path: `${process.env.GK_SHOTS}/gk-out-tonight.png` }));
  }
  const order0 = (await gkNames(0)).filter((n) => n !== out.name && n !== who);
  await sheet.getByRole('button', { name: 'סגירה' }).click();
  await kp.reload();
  await kp.waitForSelector('.team');
  await kp.waitForTimeout(1500);
  assert((await kp.getByRole('dialog', { name: 'סדר שוערים' }).count()) === 0 && !(await kp.locator('.toast.show').count()), 'gk order: no offer once opened');
  await kp.getByRole('button', { name: '🧤 סדר שוערים' }).click();
  assert(await kp.getByRole('dialog', { name: 'סדר שוערים' }).isVisible(), 'gk order: the 🧤 button opens it');
  assert(!(await kp.getByRole('dialog', { name: 'סדר שוערים' }).locator('.gk-team').first().locator('ol .name').allInnerTexts()).includes(who), 'gk order: still out of goal after a reload');
  // The match screen: who is in goal now and who is next; never a "לא בשער" player.
  await kp.getByRole('dialog', { name: 'סדר שוערים' }).getByRole('button', { name: 'סגירה' }).click();
  await kp.getByRole('button', { name: /יאללה, למשחק/ }).click();
  const keepers = await kp.locator('.side .keeper').allInnerTexts();
  assert(keepers[0] === `🧤 ${order0[0]}` && !keepers.some((k) => k.includes(out.name) || k.includes(who)), `gk order: keeper on the match screen ${keepers} ${order0}`);
  assert((await kp.locator('.side .keeper-next').first().innerText()) === `הבא: ${order0[1]}`, 'gk order: next keeper shown (skips tonight\'s out)');
  // The evening ends: next evening he is back in the order; the player's own "לא בשער" stays.
  const tonightAt = (await stored()).result.createdAt;
  await kp.getByRole('button', { name: 'סיום הערב' }).click();
  await kp.locator('.sheet').getByRole('button', { name: 'סיום הערב' }).click();
  await kp.locator('.sheet').waitFor({ state: 'detached', timeout: 5000 }).catch(() => {});
  await kp.waitForTimeout(500);
  assert(!(await stored()).result?.outGK, 'gk order: the evening ended, out-of-goal cleared');
  await kp.goto(base + '#home');
  await kp.getByRole('button', { name: 'עושים כוחות' }).click();
  const again = kp.locator('.sheet').getByRole('button', { name: /כוחות חדשים|עושים/ });
  if (await again.count()) await again.first().click();
  await kp.waitForSelector('.team');
  await kp.getByRole('button', { name: '🧤 סדר שוערים' }).click();
  {
    const d = kp.getByRole('dialog', { name: 'סדר שוערים' });
    const inOrder = (await d.locator('ol .name').allInnerTexts());
    const outs = (await d.locator('.gk-out').allInnerTexts()).join(' ');
    assert(inOrder.includes(who) && !outs.includes(who), `gk order: next evening ${who} is in the order again ${inOrder}`);
    assert(!inOrder.includes(out.name) && outs.includes(out.name), 'gk order: the permanent "לא בשער" is unaffected');
    const st = await stored();
    assert(st.result.createdAt !== tonightAt, 'gk order: new teams for the next evening');
    assert(!st.result.outGK && st.players.find((x) => x.id === out.id).noGK === true, 'gk order: new evening starts clean, flag kept');
  }
  await kc.close();
}

// 20c. Keepers: tapping the keeper picks who is in goal (the order stays). v46: keepers rotate on
// their own, so after "סיום משחק" nothing asks "להחליף שוערים?".
{
  const gc = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const gp = await gc.newPage();
  gp.on('pageerror', (e) => errors.push(`gk shift: ${e.message}`));
  const stored = () => gp.evaluate(() => JSON.parse(localStorage.getItem(`kochot:group:${JSON.parse(localStorage.getItem('kochot:groups')).currentId}`)));
  await gp.goto(base);
  await gp.getByRole('button', { name: 'לנסות עם סגל לדוגמה' }).click();
  await gp.goto(base + '#home');
  if (!(await gp.getByRole('button', { name: 'עושים כוחות' }).isEnabled())) await gp.getByRole('button', { name: /^כולם$/ }).click();
  await gp.getByRole('button', { name: 'עושים כוחות' }).click(); await teamsLogin(gp);
  await gp.waitForSelector('.team');
  await gp.getByRole('button', { name: /יאללה, למשחק/ }).click();
  const keepers = () => gp.locator('.side .keeper').allInnerTexts();
  const order0 = JSON.stringify((await stored()).result.gkOrder);
  // Pick: tap team 1's keeper, choose the second one in the list.
  const [k0] = await keepers();
  await gp.locator('.side .keeper').first().click();
  const pick = gp.getByRole('dialog', { name: /^מי בשער אצל/ });
  await pick.waitFor();
  const names = await pick.locator('.pick-list .name').allInnerTexts();
  assert(names.length > 1 && `🧤 ${names[0]}` === k0, `gk shift: pick list starts with the keeper ${names} / ${k0}`);
  await pick.getByRole('button', { name: names[1] }).click();
  assert((await gp.getByRole('dialog', { name: /^מי בשער אצל/ }).count()) === 0, 'gk shift: one tap closes the pick');
  assert((await keepers())[0] === `🧤 ${names[1]}`, `gk shift: picked keeper shown ${await keepers()}`);
  assert(JSON.stringify((await stored()).result.gkOrder) === order0, 'gk shift: picking keeps the order');
  assert((await stored()).match.gkShift[0] === 1, `gk shift: saved ${JSON.stringify((await stored()).match.gkShift)}`);
  // End a match (team 1 wins 1–0): no keeper question after it (v46).
  await gp.getByRole('button', { name: '+ גול' }).first().click();
  await gp.getByRole('dialog').getByRole('button', { name: 'דילוג' }).click();
  await endMatch(gp);
  await gp.waitForTimeout(300);
  assert((await gp.locator('.notice', { hasText: 'להחליף שוערים?' }).count()) === 0, 'gk shift: no "להחליף שוערים?" after the match');
  await gc.close();
}

// My page (v17): the avatar opens "הדף שלי"; groups with role and who I am; an organizer claims
// himself; numbers from both groups' history; a recent evening opens in its group; logging out.
if (SB_URL) {
  const { ctx: mctx, page: mp, db } = await playerContext(browser, { me: 'p3', canRate: false, live: false, google: true, org: true, orgMe: null });
  mp.on('pageerror', (e) => errors.push(`me: ${e.message}`));
  await mp.goto(base);
  const avatar = mp.getByRole('button', { name: 'הדף שלי' });
  await avatar.waitFor({ timeout: 10000 });
  const img = avatar.locator('img');
  assert((await img.getAttribute('referrerpolicy')) === 'no-referrer' && (await img.getAttribute('loading')) === 'lazy', 'me: avatar image no-referrer + lazy');
  await mp.waitForFunction(() => document.querySelector('.avatar-btn img')?.complete);
  await avatar.click();
  // v46: the top says who I am in the group (the claimed "גיל"), not the account name.
  await mp.getByRole('heading', { name: 'גיל', exact: true }).waitFor();
  assert(!(await mp.getByRole('heading', { name: 'גיל כהן' }).count()), 'me: claimed name at the top, not the account name');
  const text = async () => (await mp.locator('.me').innerText()).replace(/\s+/g, ' ');
  let t = await text();
  assert(/כדורגל בשכונה שחקן אני: גיל/.test(t) && /שישי בבוקר מארגן/.test(t) && /מחובר עם Google/.test(t), `me: groups/roles (${t.slice(0, 200)})`);
  const row = (name) => mp.locator('.me-table tbody tr', { hasText: name }).innerText().then((x) => x.replace(/\s+/g, ' ').trim());
  assert((await row('כדורגל בשכונה')) === 'כדורגל בשכונה 1 3 2 2', `me: player group stats ${await row('כדורגל בשכונה')}`);
  assert(!(await mp.locator('.me-table tbody tr', { hasText: 'שישי בבוקר' }).count()), 'me: no stats before claiming in the organizer group');
  // The organizer claims "גיל" in his own group (claim_player), "רון" is taken by another organizer.
  await mp.getByRole('button', { name: 'עוד לא בחרת מי אתה' }).click();
  const sheet = mp.getByRole('dialog', { name: 'מי אתה?' });
  assert(await sheet.getByRole('button', { name: 'רון' }).isDisabled(), 'me: a claimed name is greyed');
  await sheet.getByRole('button', { name: 'גיל' }).click();
  await sheet.waitFor({ state: 'detached' });
  assert(db.orgMe === 'o1', 'me: organizer claim sent');
  t = await text();
  assert(/שישי בבוקר מארגן אני: גיל/.test(t), 'me: organizer group shows the claim');
  assert((await row('שישי בבוקר')) === 'שישי בבוקר 2 6 3 (50%) 4' && (await row('סה״כ')) === 'סה״כ 3 9 5 (56%) 6', `me: org + total stats ${await row('שישי בבוקר')} / ${await row('סה״כ')}`);
  // v44: game history moved from the top bar into "הדף שלי": a group picker (the home group first and
  // ticked), then that group's history; "back" returns here.
  await mp.getByRole('button', { name: 'חזרה' }).click();
  await mp.locator('.top-actions').waitFor();
  assert(!(await mp.locator('.top-actions').getByRole('button', { name: 'היסטוריית משחקים' }).count()), 'me: no history icon in the top bar when logged in');
  const homeGid = await mp.evaluate(() => JSON.parse(localStorage.getItem('kochot:groups')).currentId);
  await mp.getByRole('button', { name: 'הדף שלי' }).click();
  await mp.getByRole('button', { name: 'היסטוריית משחקים' }).click();
  const pickH = mp.getByRole('dialog', { name: 'היסטוריה של איזו קבוצה?' });
  await pickH.waitFor();
  const pickRows = pickH.locator('li button');
  assert((await pickRows.count()) === 2, `me: history picker lists both groups (${await pickRows.count()})`);
  assert((await pickRows.first().getAttribute('aria-current')) === 'true' && /כדורגל בשכונה/.test(await pickRows.first().innerText()), `me: the home group is first and ticked (${await pickRows.first().innerText()})`);
  await pickRows.nth(1).click();
  await mp.waitForFunction(() => location.hash === '#history');
  assert((await mp.evaluate(() => JSON.parse(localStorage.getItem('kochot:groups')).currentId)) === ORG_GID && homeGid !== ORG_GID, "me: picking a group opens that group's history");
  assert((await mp.locator('.history .ev-list li').count()) === 2, `me: organizer group history (${await mp.locator('.history .ev-list li').count()})`);
  await mp.getByRole('button', { name: 'חזרה' }).click();
  await mp.waitForFunction(() => location.hash === '#me');
  await mp.getByRole('heading', { name: 'גיל', exact: true }).waitFor();
  const recent = await mp.locator('.me .ev-list').last().locator('li').allInnerTexts();
  assert(recent.length === 3 && /שישי בבוקר/.test(recent[0]) && /כדורגל בשכונה/.test(recent[1]), `me: recent evenings ${JSON.stringify(recent)}`);
  // Tap the newest (organizer group): it opens, on that evening.
  await mp.locator('.me .ev-list').last().locator('li button').first().click();
  await mp.waitForFunction(() => location.hash === '#evening/org-ev2');
  const idx = await mp.evaluate(() => JSON.parse(localStorage.getItem('kochot:groups')).currentId);
  assert(idx === ORG_GID, 'me: the evening switched to its group');
  assert(await mp.getByRole('heading', { name: 'סיכום הערב' }).isVisible(), 'me: evening summary open');
  // Settings: "לדף שלי" instead of logging out there.
  await mp.goto(`${base}#settings`);
  assert(!(await mp.getByRole('button', { name: 'יציאה מהחשבון' }).count()), 'me: no logout in settings');
  await mp.getByRole('button', { name: 'לדף שלי' }).click();
  await mp.getByRole('button', { name: 'יציאה מהחשבון' }).click();
  await mp.waitForFunction(() => location.hash === '#home');
  assert(!(await mp.getByRole('button', { name: 'הדף שלי' }).count()), 'me: no avatar after logout');
  await mp.goto(`${base}#me`);
  await mp.waitForTimeout(300);
  assert(!(await mp.locator('.me').count()), 'me: #me logged out falls back home');
  await mctx.close();

  // A picture that fails to load → the first letter.
  const { ctx: bctx, page: bp } = await playerContext(browser, { me: 'p3', canRate: false, live: false, google: true, avatar: 'data:image/png;base64,AAAA' });
  await bp.goto(base);
  await bp.locator('.avatar-btn .avatar-letter').waitFor({ timeout: 10000 }).catch(() => errors.push('me: broken picture shows no letter'));
  assert((await bp.locator('.avatar-btn').innerText()) === 'ג', 'me: letter from the name');
  await bctx.close();
  console.log('my page: avatar, groups, organizer claim, stats, recent evening, logout');
}

// 21. "הזמנת חברים" on the players screen: logged out it asks to log in (with its own reason);
// the group menu has the same single button. A new version shows one "רענון" screen.
{
  const ic = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const ip = await ic.newPage();
  ip.on('pageerror', (e) => errors.push(e.message));
  await ip.goto(base);
  await ip.getByRole('button', { name: 'לנסות עם סגל לדוגמה' }).click();
  await ip.getByRole('button', { name: 'השחקנים' }).click();
  await ip.getByRole('button', { name: /הזמנת חברים/ }).click();
  assert(await ip.getByText('כדי לשלוח קישור לחברים צריך להתחבר').isVisible(), 'invite: logged out asks to log in');
  await ip.keyboard.press('Escape');
  await ip.waitForTimeout(300);
  await ip.goto(base + '#home');
  await ip.getByRole('button', { name: /החלפת קבוצה/ }).click();
  assert((await ip.locator('.sheet').getByRole('button', { name: /הזמנת חברים/ }).count()) === 1, 'invite: one button in the group menu');
  assert((await ip.locator('.sheet').getByRole('button', { name: /הזמנת מארגן|סנכרון בין טלפונים/ }).count()) === 0, 'invite: old buttons gone');
  await ip.evaluate(() => window.dispatchEvent(new Event('kochot:update-ready')));
  await ip.locator('.update-gate').getByRole('button', { name: 'רענון' }).waitFor({ timeout: 3000 }).catch(() => errors.push('update: a reload screen when a new version is ready'));
  await ic.close();
}

// 22. "אני לא ברשימה" (v19): an organizer's group with nobody in it; a player opens the link → the
// join form right away, prefilled with his Google name → he's in the roster and claimed → the
// organizer's phone shows him after a sync; an organizer edit (with another join landing right
// before the push) keeps everyone. A name already in the list → "השם כבר ברשימה" → "זה אני".
if (SB_URL) {
  const cloud2 = cloudServer();
  const octx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  await cloudRoutes(octx, cloud2);
  const op = await octx.newPage();
  op.on('pageerror', (e) => errors.push(`self-join org: ${e.message}`));
  await op.goto(base);
  await signInOrganizer(op);
  const { gid } = await groupState(op);
  cloud2.groups.set(gid, { name: 'שישי בשכונה', data: { v: 1, players: [], constraints: { together: [], apart: [] } }, version: 1 });
  await op.reload();
  await op.waitForTimeout(800);

  const { ctx: jctx, page: jp, db } = await playerContext(browser, { roster: [], live: false, google: true, onJoin: (id, name) => joinOnServer(cloud2, gid, id, name) });
  jp.on('pageerror', (e) => errors.push(`self-join: ${e.message}`));
  await jp.goto(base);
  const nameField = jp.getByLabel('השם שלך');
  await nameField.waitFor({ timeout: 10000 }).catch(() => errors.push('self-join: empty roster shows no join form'));
  assert((await nameField.inputValue()) === 'גיל כהן', `self-join: name prefilled (${await nameField.inputValue()})`);
  assert(!(await jp.locator('.claim-grid').count()), 'self-join: no empty grid');
  await jp.getByRole('button', { name: 'הצטרפות' }).click();
  await jp.getByText('אין ערב עכשיו').waitFor({ timeout: 5000 }).catch(() => errors.push('self-join: not home after joining'));
  assert(db.joined.length === 1 && db.joined[0].name === 'גיל כהן' && db.me === db.joined[0].id, `self-join: joined ${JSON.stringify(db.joined)}`);
  await jp.reload();
  await jp.getByText('אין ערב עכשיו').waitFor({ timeout: 5000 }).catch(() => errors.push('self-join: claim screen again after reload'));
  await jctx.close();

  // The organizer's phone comes back to the screen → pulls → he's in the list.
  await op.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await op.goto(base + '#players');
  await op.locator('.roster li', { hasText: 'גיל כהן' }).waitFor({ timeout: 5000 }).catch(() => errors.push("self-join: the organizer doesn't see him"));
  // Organizer adds a player; another player joins on the server right before that push lands.
  cloud2.beforePush = () => joinOnServer(cloud2, gid, 'n9', 'רון');
  await openAdd(op);
  await op.getByPlaceholder('איך קוראים לו?').fill('אבי');
  await op.getByRole('button', { name: /^הוספה$/ }).click();
  const names = () => (cloud2.groups.get(gid).data.players ?? []).map((p) => p.name).sort().join(',');
  for (let i = 0; i < 50 && names() !== ['אבי', 'גיל כהן', 'רון'].sort().join(','); i++) await op.waitForTimeout(100);
  assert(names() === ['אבי', 'גיל כהן', 'רון'].sort().join(','), `self-join: server roster after the organizer's edit: ${names()}`);
  assert(cloud2.beforePush === null, 'self-join: the join did not land before the push');
  await op.locator('.roster li', { hasText: 'רון' }).waitFor({ timeout: 5000 }).catch(() => errors.push('self-join: the organizer misses the second joiner'));
  assert((await op.locator('.roster li').count()) === 3, `self-join: organizer roster ${await op.locator('.roster li').count()}`);
  await octx.close();

  // A name that's already in the list: say so, offer to pick it.
  const { ctx: dctx, page: dp, db: ddb } = await playerContext(browser, { live: false });
  dp.on('pageerror', (e) => errors.push(`self-join dup: ${e.message}`));
  await dp.goto(base);
  await dp.getByRole('button', { name: 'אני לא ברשימה' }).click();
  await dp.getByLabel('השם שלך').fill(' דנ י ');
  assert(await dp.getByText('השם כבר ברשימה').isVisible(), 'self-join: duplicate name not flagged');
  assert(await dp.getByRole('button', { name: 'הצטרפות' }).isDisabled(), 'self-join: duplicate can be submitted');
  await dp.getByRole('button', { name: 'זה אני' }).click();
  await dp.getByText('אין ערב עכשיו').waitFor({ timeout: 5000 }).catch(() => errors.push('self-join: "זה אני" did not claim'));
  assert(ddb.me === 'p4' && ddb.joined.length === 0, `self-join: picked the existing name (${ddb.me})`);
  await dctx.close();
  console.log('self-join: empty roster → form → joined → organizer sees him; edit + concurrent join keep all; duplicate → pick');
}

// 23. A player starts an evening (v20), on a mocked Supabase whose split-teams answer comes from the
// real bundled handler (core.js) on a doc with levels: nothing live → "ערב חדש" → who's here + size →
// teams from the server with one total per team, and no level anywhere on his phone → re-roll →
// start (first write without a rev makes him the runner) → a goal, end of match → "סיום הערב" →
// end_evening with the record → its summary. The organizer's phone then has it in its history.
if (SB_URL) {
  const { ctx: nctx, page: np, db } = await playerContext(browser, { me: 'p3', canRate: false, live: false });
  np.on('pageerror', (e) => errors.push(`player evening: ${e.message}`));
  const waitFor = async (fn, what) => {
    for (let i = 0; i < 50 && !fn(); i++) await np.waitForTimeout(100);
    assert(fn(), `player evening: ${what}`);
  };
  await np.goto(base);
  await np.getByText('אין ערב עכשיו').waitFor({ timeout: 10000 });
  await np.getByRole('button', { name: 'ערב חדש' }).click();
  await np.getByRole('button', { name: 'כולם' }).click();
  for (const n of ['כפיר', 'ליאור', 'מתן']) await np.locator('.attend label', { hasText: n }).click();
  await np.getByRole('radio', { name: '5' }).click();
  assert((await np.locator('.plan').textContent()).includes('5 נגד 5'), `player evening: plan ${await np.locator('.plan').textContent()}`);
  await np.getByRole('button', { name: 'עושים כוחות' }).click(); await teamsLogin(np);
  await np.locator('.team-grid .team').first().waitFor({ timeout: 5000 }).catch(() => errors.push('player evening: no teams'));
  assert(db.splits.length === 1 && db.splits[0].status === 200, `player evening: split ${JSON.stringify(db.splits.map((x) => x.status))}`);
  assert(db.splits[0].req.present.length === 10 && db.splits[0].req.teamSize === 5, `player evening: request ${JSON.stringify(db.splits[0].req)}`);
  const reply = db.splits[0].body;
  assert(!/attrs|overall|levelVotes|cards|weights|"name"/.test(JSON.stringify(reply)), 'player evening: the reply carries ratings or player data');
  // v44: no team strength on screen (and two playing teams need no line).
  assert(!(await np.locator('.team .team-sub').count()), `player evening: team lines ${await np.locator('.team .team-sub').allTextContents()}`);
  // The reply's totals are still the levels the server knows (every attribute = level in the mock doc).
  const sum = (t) => reply.playerIds.reduce((a, id, i) => a + (reply.assignment[i] === t ? LEVELS[Number(id.slice(1)) - 1] : 0), 0);
  assert(reply.totals[0] === sum(0) && reply.totals[1] === sum(1), `player evening: totals ${reply.totals} ≠ ${sum(0)},${sum(1)}`);
  // No number next to any player, no level on the page or in the phone's storage.
  const members = await np.locator('.member').allTextContents();
  assert(members.length === 10 && members.every((t) => !/\d/.test(t)), `player evening: a number next to a player ${JSON.stringify(members)}`);
  assert(!(await np.getByText(/רמה|דירוג/).count()), 'player evening: level/rating words on the teams screen');
  // Every player object stored on the phone has the default attributes (5), and no votes.
  const storedLevels = () =>
    np.evaluate(() => {
      const seen = new Set();
      const walk = (v) => {
        if (!v || typeof v !== 'object') return;
        if (Array.isArray(v)) return v.forEach(walk);
        if (v.levelVotes) seen.add('votes');
        if (v.attrs && typeof v.attrs === 'object') Object.values(v.attrs).forEach((x) => seen.add(x));
        Object.values(v).forEach(walk);
      };
      for (const k of Object.keys(localStorage)) if (k.startsWith('kochot:')) try { walk(JSON.parse(localStorage.getItem(k))); } catch {}
      return [...seen];
    });
  const levels1 = await storedLevels();
  assert(levels1.length === 1 && levels1[0] === 5, `player evening: levels stored on the phone (${levels1})`);
  // Re-roll: same seed, the split already shown.
  await np.getByRole('button', { name: 'הגרלה מחדש' }).click();
  await waitFor(() => db.splits.length === 2, 're-roll did not ask the server');
  assert(db.splits[1].req.seed === reply.seed && db.splits[1].req.shown?.length === 1, `player evening: re-roll request ${JSON.stringify(db.splits[1].req)}`);
  await np.waitForTimeout(300);
  assert(!(await np.getByText(/כוח \d/).count()), 'player evening: totals after re-roll');
  // Start: he runs it.
  await np.getByRole('button', { name: 'יאללה, למשחק' }).click();
  await np.locator('.clock-ctrl').waitFor({ timeout: 5000 }).catch(() => errors.push('player evening: no match controls'));
  await waitFor(() => db.sets.length >= 1, 'the evening was not published');
  assert(db.sets[0].rev === undefined && db.runner === ME, `player evening: first write rev ${db.sets[0]?.rev}, runner ${db.runner}`);
  assert(db.data.teams.length === 2 && db.data.teams.every((t) => t.bib && t.ids.length === 5), `player evening: published teams ${JSON.stringify(db.data.teams)}`);
  assert(db.data.teams[0].bib === 'red' && db.data.rules?.matchMs === 7 * 60e3, `player evening: the group's rules ${JSON.stringify(db.data.rules)} ${db.data.teams[0].bib}`);
  assert(!/"(attrs|levelVotes|cards|overall|weaknesses)":/.test(JSON.stringify(db.data)), 'player evening: ratings in the snapshot');
  const levels2 = await storedLevels();
  assert(levels2.length === 1 && levels2[0] === 5, `player evening: levels stored while running (${levels2})`);
  await kick(np);
  await np.getByRole('button', { name: '+ גול' }).first().click();
  await np.locator('.sheet .pick-list button').first().click();
  await endMatch(np);
  await np.getByRole('button', { name: 'סיום הערב' }).click();
  await np.getByRole('dialog').getByRole('button', { name: 'סיום הערב' }).click();
  await waitFor(() => db.ended.length === 1, 'end_evening not called');
  const rec = db.ended[0];
  assert(rec?.id?.startsWith('ev-') && rec.matches.length === 1 && rec.matches[0].goals.length === 1 && rec.teams.length === 2, `player evening: record ${JSON.stringify(rec)?.slice(0, 200)}`);
  assert(!/attrs|overall|levelVotes/.test(JSON.stringify(rec)), 'player evening: ratings in the record');
  await np.waitForURL(/#evening\//, { timeout: 5000 }).catch(() => errors.push(`player evening: no summary after ending (${np.url()})`));
  assert((await np.evaluate((k) => localStorage.getItem(k), `kochot:runner:${GID}`)) === null, 'player evening: local evening kept after ending');
  console.log(`player evening: ${db.splits.length} splits (totals ${reply.totals.join(' מול ')}), ${db.sets.length} live writes, ended with ${rec.matches.length} match`);
  await nctx.close();

  // The organizer's phone: the evening the player ran is in the group's history after a sync.
  const cloud3 = cloudServer();
  const octx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  await cloudRoutes(octx, cloud3);
  const op = await octx.newPage();
  op.on('pageerror', (e) => errors.push(`player evening org: ${e.message}`));
  await op.goto(base);
  await signInOrganizer(op);
  const { gid } = await groupState(op);
  cloud3.groups.set(gid, { name: 'שישי בשכונה', data: { v: 1, players: [{ id: 'p1', name: 'אבי', attrs: { overall: 9, stamina: 9, passing: 9, dribbling: 9, shooting: 9, defense: 9, teamwork: 9, leadership: 9 }, canGK: false, cards: [] }], constraints: { together: [], apart: [] } }, version: 1 });
  await op.reload();
  await op.waitForTimeout(800);
  endEveningOnServer(cloud3, gid, rec);
  await op.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  const hist = async () => op.evaluate((g) => (JSON.parse(localStorage.getItem(`kochot:group:${g}`) ?? '{}').history ?? []).map((h) => h.id), gid);
  for (let i = 0; i < 50 && !(await hist()).includes(rec.id); i++) await op.waitForTimeout(100);
  assert((await hist()).includes(rec.id), `player evening: the organizer's history misses it (${await hist()})`);
  await op.goto(base + '#history');
  await op.getByText('היסטוריית משחקים').first().waitFor({ timeout: 3000 }).catch(() => {});
  console.log("player evening: in the organizer's history after a sync");
  await octx.close();
}

// 23b. Runner evening settings: a player who runs the evening sets tonight's rules himself. The sheet
// starts from the group's (public copy: 7 min) → 10 min, extra time 3, 4 a side → the split request
// carries them, the server's reply and the published snapshot use them, the clock shows 10:00 →
// "הגדרות הערב" on the match screen → 12 min reaches the snapshot. Nothing goes to groups.data.
if (SB_URL) {
  const { ctx: sctx, page: sp, db } = await playerContext(browser, { me: 'p3', canRate: false, live: false });
  sp.on('pageerror', (e) => errors.push(`runner settings: ${e.message}`));
  const waitFor = async (fn, what) => {
    for (let i = 0; i < 50 && !fn(); i++) await sp.waitForTimeout(100);
    assert(fn(), `runner settings: ${what}`);
  };
  await sp.goto(base);
  await sp.getByText('אין ערב עכשיו').waitFor({ timeout: 10000 });
  await sp.getByRole('button', { name: 'ערב חדש' }).click();
  await sp.getByRole('button', { name: 'כולם' }).click();
  await sp.getByRole('radio', { name: '4' }).click();
  await sp.getByRole('button', { name: 'הגדרות הערב' }).click();
  const sheet = sp.getByRole('dialog');
  const minutes = sheet.getByRole('group', { name: 'אורך משחק בדקות' });
  assert((await minutes.textContent()).includes('7'), `runner settings: starts from the group's 7 min (${await minutes.textContent()})`);
  for (let i = 0; i < 3; i++) await minutes.getByRole('button', { name: 'יותר' }).click();
  await sheet.getByRole('radiogroup', { name: 'תוספת זמן בתיקו' }).getByRole('radio', { name: '3' }).click();
  await sheet.getByRole('button', { name: 'אישור' }).click();
  await sp.getByRole('button', { name: 'עושים כוחות' }).click(); await teamsLogin(sp);
  await sp.locator('.team-grid .team').first().waitFor({ timeout: 5000 }).catch(() => errors.push('runner settings: no teams'));
  const req = db.splits[0]?.req;
  assert(req?.teamSize === 4 && req.rules?.matchMinutes === 10 && req.rules?.drawExtraMinutes === 3 && Object.keys(req.rules).length === 2, `runner settings: request ${JSON.stringify(req)}`);
  const reply = db.splits[0].body;
  assert(reply.teamSize === 4 && reply.rules.matchMinutes === 10 && reply.rules.drawExtraMinutes === 3, `runner settings: reply ${JSON.stringify(reply.rules)} ${reply.teamSize}`);
  await sp.getByRole('button', { name: 'הגרלה מחדש' }).click();
  await waitFor(() => db.splits.length === 2, 're-roll did not ask the server');
  assert(db.splits[1].req.rules?.matchMinutes === 10, `runner settings: re-roll keeps tonight's rules ${JSON.stringify(db.splits[1].req)}`);
  await sp.waitForTimeout(300);
  await sp.getByRole('button', { name: 'יאללה, למשחק' }).click();
  await sp.locator('.clock-ctrl').waitFor({ timeout: 5000 }).catch(() => errors.push('runner settings: no match controls'));
  await waitFor(() => db.sets.length >= 1, 'the evening was not published');
  assert(db.data.teamSize === 4 && db.data.teams.length === db.splits[1].body.sizes.length, `runner settings: published ${db.data.teamSize} / ${db.data.teams.length} teams`);
  assert(db.data.rules?.matchMs === 10 * 60e3 && db.data.rules.drawExtraMinutes === 3, `runner settings: snapshot rules ${JSON.stringify(db.data.rules)}`);
  // v46: the clock already runs from "יאללה, למשחק"; the match length is tonight's 10 minutes.
  assert(await sp.getByRole('button', { name: 'עצירה' }).isVisible(), 'runner settings: the start button starts the clock');
  assert((await sp.locator('.length-chip').textContent()).includes('10 דק׳'), `runner settings: length ${await sp.locator('.length-chip').textContent()}`);
  // During the evening: the same sheet from the match screen.
  const writes = db.sets.length;
  await sp.getByRole('button', { name: 'הגדרות הערב' }).click();
  await sp.getByRole('dialog').getByRole('group', { name: 'אורך משחק בדקות' }).getByRole('button', { name: 'יותר' }).click();
  await sp.getByRole('dialog').getByRole('button', { name: 'יותר' }).click();
  await sp.getByRole('dialog').getByRole('button', { name: 'אישור' }).click();
  await waitFor(() => db.sets.length > writes && db.data.rules?.matchMs === 12 * 60e3, `the change during the evening was not published (${JSON.stringify(db.data.rules)})`);
  assert((await sp.locator('.length-chip').textContent()).includes('12 דק׳'), `runner settings: length after the change ${await sp.locator('.length-chip').textContent()}`);
  assert(!db.calls.includes('groups') && !db.calls.some((c) => /group_(push|save|update)/.test(c)), `runner settings: wrote the group's doc (${db.calls})`);
  console.log(`runner settings: request ${JSON.stringify(req.rules)}, 4 a side, snapshot ${db.data.rules.matchMs / 60e3} min`);
  await sctx.close();
}

// 23c. Shuffle by a player running the evening: 2 wins in a row → "לעשות שאפל?" → "שאפל" → split-teams
// on the server with tonight's players, team size, his rules and the current teams to avoid →
// end_evening saves what was played (old teams) → the new teams go live at once (no rev, same night).
if (SB_URL) {
  const { ctx: hctx, page: hp, db } = await playerContext(browser, { me: 'p3', canRate: false, live: false });
  hp.on('pageerror', (e) => errors.push(`runner shuffle: ${e.message}`));
  const waitFor = async (fn, what) => {
    for (let i = 0; i < 50 && !fn(); i++) await hp.waitForTimeout(100);
    assert(fn(), `runner shuffle: ${what}`);
  };
  await hp.goto(base);
  await hp.getByText('אין ערב עכשיו').waitFor({ timeout: 10000 });
  await hp.getByRole('button', { name: 'ערב חדש' }).click();
  await hp.getByRole('button', { name: 'כולם' }).click();
  for (const n of ['כפיר', 'ליאור', 'מתן']) await hp.locator('.attend label', { hasText: n }).click();
  await hp.getByRole('radio', { name: '5' }).click();
  await hp.getByRole('button', { name: 'עושים כוחות' }).click(); await teamsLogin(hp);
  await hp.getByRole('button', { name: 'יאללה, למשחק' }).click();
  await hp.locator('.clock-ctrl').waitFor({ timeout: 5000 }).catch(() => errors.push('runner shuffle: no match controls'));
  for (let i = 0; i < 2; i++) {
    await kick(hp);
    await hp.getByRole('button', { name: '+ גול' }).first().click();
    await hp.getByRole('dialog').getByRole('button', { name: 'דילוג' }).click();
    await endMatch(hp);
  }
  await waitFor(() => db.sets.length > 0 && db.runner === ME && db.data?.match?.played?.length === 2, 'the matches were not published');
  const old = db.data;
  const writes = db.sets.length;
  const note = hp.locator('.notice', { hasText: 'לעשות שאפל?' });
  assert(/2 ברצף/.test(await note.innerText().catch(() => '')), 'runner shuffle: no streak suggestion');
  await note.getByRole('button', { name: 'שאפל' }).click();
  await waitFor(() => db.ended.length === 1 && db.sets.length > writes && db.runner === ME, 'end_evening + the new teams were not sent');
  const req = db.splits[db.splits.length - 1].req;
  const tonight = (d) => [...d.teams.flatMap((t) => t.ids), ...d.subs].sort().join(',');
  assert(req.present.slice().sort().join(',') === tonight(old) && req.teamSize === 5 && req.avoid?.length === 2 && req.rules?.matchMinutes === 7, `runner shuffle: request ${JSON.stringify(req)}`);
  const rec = db.ended[0];
  assert(rec.matches.length === 2 && rec.teams.map((t) => t.ids.join()).join('|') === old.teams.map((t) => t.ids.join()).join('|'), `runner shuffle: saved part ${JSON.stringify(rec).slice(0, 200)}`);
  const first = db.sets[writes];
  assert(first.rev === undefined && db.runner === ME, `runner shuffle: new teams written with rev ${first.rev}, runner ${db.runner}`);
  const part = (d) => d.teams.map((t) => [...t.ids].sort().join()).sort().join('|');
  assert(part(db.data) !== part(old) && tonight(db.data) === tonight(old), 'runner shuffle: the snapshot did not get new teams of the same players');
  assert(db.data.night === rec.id && !db.data.match?.played?.length, `runner shuffle: snapshot night ${db.data.night} / ${rec.id}`);
  assert(!/"(attrs|levelVotes|cards|overall|weaknesses)":/.test(JSON.stringify(db.data)), 'runner shuffle: ratings in the snapshot');
  await hp.getByRole('dialog', { name: 'קבוצות חדשות' }).getByRole('button', { name: 'יאללה' }).click();
  assert((await hp.locator('.match-no').innerText()) === 'משחק 1' && (await hp.locator('.clock-ctrl').isVisible()), 'runner shuffle: still running the next part');
  const members = await hp.locator('.ev-rosters').allTextContents();
  assert(members.every((t) => !/\d/.test(t)), 'runner shuffle: a number next to a player');
  console.log(`runner shuffle: server split with avoid, end_evening (${rec.matches.length} matches), new teams live (rev ${first.rev})`);
  await hctx.close();
}

// 23d. v39: a player edits the teams by hand. On his new evening's teams: the score comes from
// split-teams "evaluate" (the real bundled handler) → tap a player, then one from the other team →
// swapped, a new evaluate (debounced: two quick swaps = one call) and its score (no totals) on screen, no
// new split → "יאללה, למשחק" publishes the edited teams. As the runner: "עריכת קבוצות" between matches,
// gone while it runs, back after → the same tap-to-swap in a sheet → the swap goes live, with its score.
if (SB_URL) {
  const { ctx: wctx, page: wp, db } = await playerContext(browser, { me: 'p3', canRate: false, live: false });
  wp.on('pageerror', (e) => errors.push(`player swap: ${e.message}`));
  const waitFor = async (fn, what) => {
    for (let i = 0; i < 50 && !fn(); i++) await wp.waitForTimeout(100);
    assert(fn(), `player swap: ${what}`);
  };
  const teamOf = (id, b) => b.assignment[b.playerIds.indexOf(id)];
  const shownScore = async () => Number(await wp.locator('.score-num').first().textContent().catch(() => 'NaN'));
  const totalsShown = async () => (await wp.locator('.team .team-sub').allTextContents()).map((t) => Number(/כוח (\d+)/.exec(t)?.[1] ?? NaN));
  await wp.goto(base);
  await wp.getByText('אין ערב עכשיו').waitFor({ timeout: 10000 });
  await wp.getByRole('button', { name: 'ערב חדש' }).click();
  await wp.getByRole('button', { name: 'כולם' }).click();
  for (const n of ['כפיר', 'ליאור', 'מתן']) await wp.locator('.attend label', { hasText: n }).click();
  await wp.getByRole('radio', { name: '5' }).click();
  await wp.getByRole('button', { name: 'עושים כוחות' }).click(); await teamsLogin(wp);
  await wp.locator('.team-grid .team').first().waitFor({ timeout: 5000 }).catch(() => errors.push('player swap: no teams'));
  await waitFor(() => db.evals.length === 1, 'no evaluate for the first teams');
  const split = db.splits[0].body;
  const ev0 = db.evals[0];
  assert(ev0.status === 200 && ev0.req.mode === 'evaluate' && ev0.req.assignment.join() === split.assignment.join() && !('present' in ev0.req), `player swap: first evaluate ${JSON.stringify(ev0.req)}`);
  assert(JSON.stringify(Object.keys(ev0.body)) === '["score"]', `player swap: evaluate reply ${JSON.stringify(ev0.body)}`);
  assert(!(await wp.locator('.team .team-sub', { hasText: 'כוח' }).count()), `player swap: totals shown ${await totalsShown()}`);
  await wp.waitForTimeout(200);
  assert((await shownScore()) === ev0.body.score, `player swap: score ${await shownScore()} vs ${ev0.body.score}`);
  // Swap the first player of each team.
  const t0 = wp.locator('.team').nth(0).locator('.member').first();
  const t1 = wp.locator('.team').nth(1).locator('.member').first();
  const a = (await t0.innerText()).trim();
  const b = (await t1.innerText()).trim();
  await t0.click();
  assert((await t0.getAttribute('aria-pressed')) === 'true', 'player swap: tap does not select');
  await t1.click();
  await waitFor(() => db.evals.length === 2, 'no evaluate after the swap');
  const ev1 = db.evals[1];
  assert(ev1.req.assignment.join() !== split.assignment.join(), 'player swap: evaluate got the old teams');
  await wp.waitForTimeout(200);
  assert((await wp.locator('.team').nth(0).innerText()).includes(b) && (await wp.locator('.team').nth(1).innerText()).includes(a), `player swap: ${a} ⇄ ${b} not swapped on screen`);
  assert((await shownScore()) === ev1.body.score, `player swap: score after swap ${await shownScore()} vs ${ev1.body.score}`);
  assert(!(await wp.locator('.team .team-sub', { hasText: 'כוח' }).count()), `player swap: totals shown after a swap ${await totalsShown()}`);
  assert(db.splits.length === 1, `player swap: a swap asked for a new split (${db.splits.length})`);
  // Two quick swaps: one evaluate.
  const m = (t, i) => wp.locator('.team').nth(t).locator('.member').nth(i);
  await m(0, 1).click();
  await m(1, 1).click();
  await m(0, 2).click();
  await m(1, 2).click();
  await wp.waitForTimeout(1200);
  assert(db.evals.length === 3, `player swap: ${db.evals.length - 2} evaluate calls for two quick swaps`);
  const final = db.evals[2].req;
  const members = await wp.locator('.member').allTextContents();
  assert(members.length === 10 && members.every((t) => !/\d/.test(t)), `player swap: a number next to a player ${JSON.stringify(members)}`);
  // Start: the edited teams go live.
  await wp.getByRole('button', { name: 'יאללה, למשחק' }).click();
  await wp.locator('.clock-ctrl').waitFor({ timeout: 5000 }).catch(() => errors.push('player swap: no match controls'));
  await waitFor(() => db.sets.length >= 1, 'the evening was not published');
  const live = (d) => d.teams.map((t) => [...t.ids].sort().join()).join('|');
  const want = [0, 1].map((t) => final.playerIds.filter((_, i) => final.assignment[i] === t).sort().join()).join('|');
  assert(live(db.data) === want, `player swap: published ${live(db.data)} vs edited ${want}`);
  // Runner: not while a match runs (v46: the first one runs from "יאללה, למשחק"; swaps before it are
  // on the teams screen), back between matches.
  const editLink = wp.getByRole('button', { name: 'עריכת קבוצות' });
  assert(!(await editLink.isVisible()), 'player swap: "עריכת קבוצות" during a match');
  await wp.getByRole('button', { name: '+ גול' }).first().click();
  await wp.getByRole('dialog').getByRole('button', { name: 'דילוג' }).click();
  await endMatch(wp);
  await editLink.click();
  const sheet = wp.getByRole('dialog', { name: 'עריכת קבוצות' });
  await sheet.waitFor();
  const evals = db.evals.length;
  await waitFor(() => db.evals.length === evals + 1, 'no evaluate in the runner sheet');
  const before = db.data;
  const writes = db.sets.length;
  const s0 = sheet.locator('.team').nth(0).locator('.member').first();
  const s1 = sheet.locator('.team').nth(1).locator('.member').first();
  const sa = (await s0.innerText()).trim();
  await s0.click();
  await s1.click();
  await waitFor(() => db.sets.length > writes && live(db.data) !== live(before), 'the runner swap was not published');
  assert((await sheet.locator('.team').nth(1).innerText()).includes(sa), 'player swap: runner swap not on screen');
  await waitFor(() => db.evals.length === evals + 2, 'no evaluate after the runner swap');
  await wp.waitForTimeout(200);
  const evR = db.evals[db.evals.length - 1];
  assert(Number(await sheet.locator('.score-num').textContent()) === evR.body.score, 'player swap: runner sheet score');
  assert(!(await sheet.locator('.team-sub', { hasText: 'כוח' }).count()), 'player swap: totals in the runner sheet');
  assert(!/"(attrs|levelVotes|cards|overall|weaknesses)":/.test(JSON.stringify(db.data)), 'player swap: ratings in the snapshot');
  if (process.env.SHOT_DIR) await wp.screenshot({ path: `${process.env.SHOT_DIR}/p-swap-runner.png` });
  await sheet.getByRole('button', { name: 'סיום' }).click();
  assert((await wp.locator('.match-no').innerText()).includes('משחק 2'), 'player swap: not back on the match screen');
  console.log(`player swap: ${db.evals.length} evaluate calls (score ${ev0.body.score} → ${ev1.body.score}), edited teams published, runner swap live`);
  await wctx.close();
}

// v37: after-game review on a player's phone. No card before a recent evening → he runs one (8
// players) and ends it → "איך שיחקו הערב?" on his home → the sheet lists the 7 others with avatars →
// three chips → "שליחה" → review_evening with exactly those votes → reopened, his votes are back
// (my_review) → "אחר כך" hides the card for that evening, also after a reload.
if (SB_URL) {
  const { ctx: rctx, page: rp, db } = await playerContext(browser, { me: 'p3', canRate: false, live: false, reviews: true });
  rp.on('pageerror', (e) => errors.push(`review: ${e.message}`));
  const waitFor = async (fn, what) => {
    for (let i = 0; i < 50 && !fn(); i++) await rp.waitForTimeout(100);
    assert(fn(), `review: ${what}`);
  };
  const card = rp.locator('.review-card');
  await rp.goto(base);
  await rp.getByText('אין ערב עכשיו').waitFor({ timeout: 10000 });
  assert(!(await card.count()), 'review: a card before any recent evening');
  await rp.getByRole('button', { name: 'ערב חדש' }).click();
  await rp.getByRole('button', { name: 'כולם' }).click();
  for (const n of ['טל', 'יוסי', 'כפיר', 'ליאור', 'מתן']) await rp.locator('.attend label', { hasText: n }).click();
  await rp.getByRole('radio', { name: '4' }).click();
  await rp.getByRole('button', { name: 'עושים כוחות' }).click(); await teamsLogin(rp);
  await rp.locator('.team-grid .team').first().waitFor({ timeout: 5000 }).catch(() => errors.push('review: no teams'));
  await rp.getByRole('button', { name: 'יאללה, למשחק' }).click();
  await rp.locator('.clock-ctrl').waitFor({ timeout: 5000 }).catch(() => errors.push('review: no match controls'));
  await kick(rp);
  await rp.getByRole('button', { name: '+ גול' }).first().click();
  await rp.locator('.sheet .pick-list button').first().click();
  await endMatch(rp);
  await rp.getByRole('button', { name: 'סיום הערב' }).click();
  await rp.getByRole('dialog').getByRole('button', { name: 'סיום הערב' }).click();
  await waitFor(() => db.ended.length === 1, 'end_evening not called');
  const eid = db.ended[0]?.id;
  await rp.waitForURL(/#evening\//, { timeout: 5000 }).catch(() => {});
  await rp.goto(base);
  await card.waitFor({ timeout: 5000 }).catch(() => errors.push('review: no card after the evening'));
  assert((await card.innerText()).includes('איך שיחקו הערב?'), 'review: card text');
  await card.getByRole('button', { name: 'לדרג' }).click();
  const sheet = rp.getByRole('dialog', { name: 'איך שיחקו הערב?' });
  await sheet.waitFor();
  const rows = sheet.locator('.review-list li');
  assert((await rows.count()) === 7, `review: ${await rows.count()} players in the sheet`);
  assert((await sheet.locator('.review-list .p-avatar').count()) === 7, 'review: avatars');
  assert(!(await sheet.getByRole('radiogroup', { name: 'גיל', exact: true }).count()), 'review: himself in the list');
  const group = (n) => sheet.getByRole('radiogroup', { name: n, exact: true });
  assert((await group('אבי').getByRole('radio', { name: 'לא יודע' }).getAttribute('aria-checked')) === 'true', 'review: "לא יודע" is the default');
  await group('אבי').getByRole('radio', { name: 'יותר טוב' }).click();
  await group('בני').getByRole('radio', { name: 'פחות טוב' }).click();
  await group('דני').getByRole('radio', { name: 'כרגיל' }).click();
  await group('הדר').getByRole('radio', { name: 'יותר טוב' }).click();
  await group('הדר').getByRole('radio', { name: 'לא יודע' }).click();
  if (process.env.SHOT_DIR) await rp.screenshot({ path: `${process.env.SHOT_DIR}/review-sheet.png` });
  await sheet.getByRole('button', { name: 'שליחה' }).click();
  await waitFor(() => db.reviewCalls.length === 1, 'review_evening not called');
  const call = db.reviewCalls[0];
  const votes = [...(call?.p_votes ?? [])].sort((a, b) => a.player_id.localeCompare(b.player_id));
  assert(call?.p_group_id === GID && call?.p_evening_id === eid, `review: call ${JSON.stringify(call)}`);
  assert(JSON.stringify(votes) === JSON.stringify([{ player_id: 'p1', value: 1 }, { player_id: 'p2', value: -1 }, { player_id: 'p4', value: 0 }]), `review: votes ${JSON.stringify(votes)}`);
  await sheet.waitFor({ state: 'detached', timeout: 3000 }).catch(() => errors.push('review: the sheet stays open after sending'));
  await card.getByRole('button', { name: 'לעדכן' }).click();
  await sheet.waitFor();
  await rp.waitForTimeout(300);
  assert((await group('אבי').getByRole('radio', { name: 'יותר טוב' }).getAttribute('aria-checked')) === 'true', 'review: my votes are not back in the sheet');
  if (process.env.SHOT_DIR) await rp.screenshot({ path: `${process.env.SHOT_DIR}/review-sheet-again.png` });
  await rp.keyboard.press('Escape');
  if (process.env.SHOT_DIR) await rp.screenshot({ path: `${process.env.SHOT_DIR}/review-card.png` });
  await card.getByRole('button', { name: 'אחר כך' }).click();
  assert(!(await card.count()), 'review: "אחר כך" kept the card');
  await rp.reload();
  await rp.getByText('אין ערב עכשיו').waitFor({ timeout: 10000 });
  assert(!(await card.count()), 'review: the card is back after a reload');
  console.log(`review: card after the evening, ${votes.length} votes sent, "אחר כך" hides it`);
  await rctx.close();
}

// 23e. A reload for a new version keeps tonight (v39). A player makes teams (and changes tonight's
// length), re-rolls and swaps two players by hand → reload → the same teams → "יש גרסה חדשה" covers the app (nothing behind it takes a tap,
// Escape and back don't close it) → "רענון" → still the same teams → he starts, the clock runs → a new
// version again → "רענון" → the same match, the clock still running. A re-roll drops the swap.
if (SB_URL) {
  const { ctx: uctx, page: up, db } = await playerContext(browser, { me: 'p3', canRate: false, live: false });
  up.on('pageerror', (e) => errors.push(`update reload: ${e.message}`));
  const teamsNow = () => up.locator('.team-grid .team').evaluateAll((cs) => cs.map((c) => [...c.querySelectorAll('.member .name')].map((x) => x.textContent).join(',')));
  const gate = up.locator('.update-gate');
  const update = async (what) => {
    await up.evaluate(() => window.dispatchEvent(new Event('kochot:update-ready')));
    await gate.waitFor({ timeout: 3000 }).catch(() => errors.push(`update reload: no update screen (${what})`));
    assert((await gate.getByRole('button').count()) === 1, `update reload: one button only (${what})`);
    // Whatever is behind it can't be tapped: the point in the middle of the screen belongs to the gate.
    const covered = await up.evaluate(() => {
      const b = [...document.querySelectorAll('#root button')].find((x) => x.getBoundingClientRect().height > 0);
      if (!b) return 'no button';
      const r = b.getBoundingClientRect();
      const top = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
      return !!top?.closest('.update-gate') && document.getElementById('root').inert;
    });
    assert(covered === true, `update reload: the app behind is tappable (${what}: ${covered})`);
    await up.keyboard.press('Escape');
    await up.goBack().catch(() => {});
    await up.waitForTimeout(200);
    assert(await gate.isVisible(), `update reload: Escape/back closed it (${what})`);
    await gate.getByRole('button', { name: 'רענון' }).click();
    await up.waitForLoadState('load');
    await up.waitForTimeout(500);
    assert(!(await gate.count()), `update reload: still there after the reload (${what})`);
  };
  await up.goto(base);
  await up.getByText('אין ערב עכשיו').waitFor({ timeout: 10000 });
  await up.getByRole('button', { name: 'ערב חדש' }).click();
  await up.getByRole('button', { name: 'כולם' }).click();
  for (const n of ['כפיר', 'ליאור', 'מתן']) await up.locator('.attend label', { hasText: n }).click();
  await up.getByRole('radio', { name: '5' }).click();
  await up.getByRole('button', { name: 'הגדרות הערב' }).click();
  const minutes = up.getByRole('dialog').getByRole('group', { name: 'אורך משחק בדקות' });
  for (let i = 0; i < 3; i++) await minutes.getByRole('button', { name: 'יותר' }).click();
  await up.getByRole('dialog').getByRole('button', { name: 'אישור' }).click();
  await up.getByRole('button', { name: 'עושים כוחות' }).click(); await teamsLogin(up);
  await up.locator('.team-grid .team').first().waitFor({ timeout: 5000 });
  await up.getByRole('button', { name: 'הגרלה מחדש' }).click();
  for (let i = 0; i < 50 && db.splits.length < 2; i++) await up.waitForTimeout(100);
  await up.waitForTimeout(300);
  // v39: a swap by hand is part of the draft.
  const split2 = await teamsNow();
  await up.locator('.team').nth(0).locator('.member').first().click();
  await up.locator('.team').nth(1).locator('.member').first().click();
  await up.waitForTimeout(200);
  const before = await teamsNow();
  assert(JSON.stringify(before) !== JSON.stringify(split2), 'update reload: the swap did not change the teams');
  const stored = () => up.evaluate((g) => JSON.parse(localStorage.getItem(`kochot:new-evening:${g}`) ?? 'null'), GID);
  assert((await stored())?.teams?.edited?.assignment?.length === 10, `update reload: the swap is not in the draft ${JSON.stringify((await stored())?.teams?.edited)}`);
  await up.reload();
  await up.locator('.team-grid .team').first().waitFor({ timeout: 10000 }).catch(() => errors.push('update reload: the teams are gone after a reload'));
  assert(JSON.stringify(await teamsNow()) === JSON.stringify(before), `update reload: other teams after a reload ${JSON.stringify(await teamsNow())} vs ${JSON.stringify(before)}`);
  await update('teams');
  await up.locator('.team-grid .team').first().waitFor({ timeout: 10000 }).catch(() => errors.push('update reload: the teams are gone after "רענון"'));
  assert(JSON.stringify(await teamsNow()) === JSON.stringify(before), 'update reload: other teams after "רענון"');
  assert(!(await up.locator('.team .team-sub', { hasText: 'כוח' }).count()), 'update reload: totals shown for the swapped teams after reload');
  // A re-roll after the reload still knows what was shown (seed + both splits).
  await up.getByRole('button', { name: 'הגרלה מחדש' }).click();
  for (let i = 0; i < 50 && db.splits.length < 3; i++) await up.waitForTimeout(100);
  assert(db.splits[2]?.req.shown?.length === 2 && db.splits[2].req.seed === db.splits[0].body.seed, `update reload: re-roll after reload ${JSON.stringify(db.splits[2]?.req)}`);
  assert(db.splits[2]?.req.rules?.matchMinutes === 10, `update reload: tonight's length lost ${JSON.stringify(db.splits[2]?.req.rules)}`);
  await up.waitForTimeout(300);
  assert((await stored())?.teams && !(await stored()).teams.edited, 'update reload: the re-roll kept the old swap in the draft');
  await up.getByRole('button', { name: 'יאללה, למשחק' }).click();
  await up.locator('.clock-ctrl').waitFor({ timeout: 5000 });
  assert((await up.evaluate((g) => localStorage.getItem(`kochot:new-evening:${g}`), GID)) === null, 'update reload: the draft stays after the start');
  await kick(up);
  await up.getByRole('button', { name: '+ גול' }).first().click();
  await up.locator('.sheet .pick-list button').first().click();
  await up.waitForTimeout(1200);
  const clock1 = await up.locator('.clock').first().textContent();
  await update('match');
  await up.locator('.clock-ctrl').waitFor({ timeout: 10000 }).catch(() => errors.push('update reload: the match is gone after "רענון"'));
  await up.waitForTimeout(1200);
  const clock2 = await up.locator('.clock').first().textContent();
  const score = (await up.locator('.goals').allTextContents()).join('|');
  assert(clock2 && clock2 !== clock1, `update reload: the clock stopped (${clock1} → ${clock2})`);
  assert(/1/.test(score), `update reload: the goal is gone (${score})`);
  console.log(`update reload: teams (with a swap) kept over 2 reloads, blocking screen, match clock ${clock1} → ${clock2}`);
  await uctx.close();
}

// 24. The same login on a second phone, and an organizer is "me" in his group (v21). A fresh phone
// logs in → its organizer group (with him already in the roster) and its player group appear, the
// open group stays; a group created while logged in has him in the roster and "הדף שלי" doesn't ask
// "עוד לא בחרת מי אתה"; an existing synced group without his claim gets him on the next open.
if (SB_URL) {
  const ORG_G = 'aaaaaaaa-1111-4222-8333-444444444444';
  const PL_G = 'bbbbbbbb-1111-4222-8333-444444444444';
  const attrs = { overall: 7, stamina: 7, passing: 7, dribbling: 7, shooting: 7, defense: 7, teamwork: 7, leadership: 7 };
  const s = cloudServer();
  s.selfName = 'test';
  s.groups.set(ORG_G, { name: 'כדורגל בני עי״ש', data: { v: 1, players: [{ id: 'a1', name: 'אבי', attrs, canGK: false, cards: [] }], constraints: { together: [], apart: [] } }, version: 3 });
  s.mine = [
    { group_id: ORG_G, name: 'כדורגל בני עי״ש', role: 'organizer', player_id: null },
    { group_id: PL_G, name: 'שישי בשכונה', role: 'player', player_id: null },
  ];
  const fctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  await cloudRoutes(fctx, s);
  const fp = await fctx.newPage();
  fp.on('pageerror', (e) => errors.push(`second phone: ${e.message}`));
  await fp.goto(base + '#settings');
  const before = await fp.evaluate(() => JSON.parse(localStorage.getItem('kochot:groups')).currentId);
  await fp.getByRole('button', { name: 'התחברות', exact: true }).click();
  await loginInSheet(fp);
  const idx = () => fp.evaluate(() => JSON.parse(localStorage.getItem('kochot:groups')));
  for (let i = 0; i < 50 && (await idx()).groups.length < 3; i++) await fp.waitForTimeout(100);
  const ix = await idx();
  const og = ix.groups.find((x) => x.id === ORG_G);
  const pg2 = ix.groups.find((x) => x.id === PL_G);
  assert(og?.synced && !og.role && og.name === 'כדורגל בני עי״ש', `second phone: organizer group ${JSON.stringify(og)}`);
  assert(pg2?.synced && pg2.role === 'player' && pg2.name === 'שישי בשכונה', `second phone: player group ${JSON.stringify(pg2)}`);
  assert(ix.currentId === before && ix.groups.length === 3, `second phone: stays on the open group (${ix.groups.length} groups)`);
  const ogRoster = await fp.evaluate((g) => JSON.parse(localStorage.getItem(`kochot:group:${g}`)).players.map((p) => p.name), ORG_G);
  assert(JSON.stringify(ogRoster) === '["אבי","test"]', `second phone: organizer group's roster with me ${JSON.stringify(ogRoster)}`);
  assert(s.calls.filter((c) => c.rpc === 'claim_self' && c.body.p_group_id === ORG_G).length === 1, 'second phone: claim_self once');
  await fp.goto(base);
  await fp.getByRole('button', { name: /החלפת קבוצה/ }).click();
  assert((await fp.locator('.sheet').getByText('כדורגל בני עי״ש').count()) > 0 && (await fp.locator('.sheet').getByText('שישי בשכונה').count()) > 0, 'second phone: both groups in the switcher');
  await fp.keyboard.press('Escape');
  // Coming back to the screen again adds nothing twice.
  await fp.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await fp.waitForTimeout(300);
  assert((await idx()).groups.length === 3, 'second phone: no duplicates');
  await fctx.close();

  // A group created while logged in: I'm in its roster, and "הדף שלי" knows it's me.
  const s2 = cloudServer();
  s2.selfName = 'test';
  const nctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  await cloudRoutes(nctx, s2);
  const np = await nctx.newPage();
  np.on('pageerror', (e) => errors.push(`self in new group: ${e.message}`));
  await np.goto(base + '#settings');
  await np.getByRole('button', { name: 'התחברות', exact: true }).click();
  await loginInSheet(np);
  await np.goto(base);
  await np.getByRole('button', { name: /החלפת קבוצה/ }).click();
  await np.getByRole('button', { name: /קבוצה חדשה/ }).click();
  await np.getByLabel('שם הקבוצה').fill('בבסיס');
  await np.getByRole('button', { name: 'יצירה' }).click();
  const mine = () => np.evaluate(() => {
    const ix = JSON.parse(localStorage.getItem('kochot:groups'));
    return JSON.parse(localStorage.getItem(`kochot:group:${ix.currentId}`)).players.map((p) => p.name);
  });
  for (let i = 0; i < 50 && !(await mine()).includes('test'); i++) await np.waitForTimeout(100);
  assert(JSON.stringify(await mine()) === '["test"]', `self in new group: roster ${JSON.stringify(await mine())}`);
  const [gid2] = [...s2.groups.keys()];
  assert(s2.claims.get(gid2) && JSON.stringify(s2.groups.get(gid2).data.players.map((p) => p.name)) === '["test"]', 'self in new group: claimed on the server');
  await np.goto(base + '#me');
  await np.locator('.me-groups').waitFor({ timeout: 5000 });
  await np.waitForTimeout(300);
  const meText = (await np.locator('.me').innerText()).replace(/\s+/g, ' ');
  assert(/בבסיס מארגן אני: test/.test(meText), `self in new group: my page (${meText.slice(0, 160)})`);
  assert(!(await np.getByText('עוד לא בחרת מי אתה').count()), 'self in new group: not asked who I am');
  await nctx.close();

  // An existing synced group (the user's own, from before v21) gets me on the next open.
  const s3 = cloudServer();
  s3.selfName = 'אלי';
  const xctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  await cloudRoutes(xctx, s3);
  const xp = await xctx.newPage();
  xp.on('pageerror', (e) => errors.push(`self in old group: ${e.message}`));
  await xp.goto(base);
  await signInOrganizer(xp);
  const { gid: gid3 } = await groupState(xp);
  s3.groups.set(gid3, { name: 'שישי בשכונה', data: { v: 1, players: [{ id: 'a1', name: 'אבי', attrs, canGK: false, cards: [] }], constraints: { together: [], apart: [] } }, version: 2 });
  s3.mine = [{ group_id: gid3, name: 'שישי בשכונה', role: 'organizer', player_id: null }];
  // Open the app on the players screen (a hash change right after a reload can land before the app
  // listens for it, and the screen would stay home).
  await xp.goto(base + '#players');
  await xp.reload();
  await xp.locator('.roster li', { hasText: 'אלי' }).waitFor({ timeout: 5000 }).catch(() => errors.push('self in old group: not in the roster after opening'));
  assert((await xp.locator('.roster li').count()) === 2 && s3.groups.get(gid3).data.players.length === 2, 'self in old group: him and אבי, nothing lost');
  await xctx.close();

  // A player link: straight into the group under his login's name, no "מי אתה?". He renames
  // himself, then says he's the "יוסי" the organizer typed: the automatic entry goes away.
  const PL2 = 'cccccccc-1111-4222-8333-444444444444';
  const s4 = cloudServer();
  s4.selfName = 'test';
  s4.groups.set(PL2, { name: 'חמישי', data: { v: 1, players: [{ id: 'y1', name: 'יוסי', attrs, canGK: false, cards: [] }, { id: 'd1', name: 'test', attrs, canGK: false, cards: [] }], constraints: { together: [], apart: [] } }, version: 1 });
  s4.othersClaimed = { [PL2]: 'd1' }; // another "test" already claimed that one → "test 2"
  s4.invites = { PTOK: { gid: PL2, role: 'player' } };
  const jctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  await cloudRoutes(jctx, s4);
  const jp = await jctx.newPage();
  jp.on('pageerror', (e) => errors.push(`link join: ${e.message}`));
  await jp.goto(base + '#settings');
  await jp.getByRole('button', { name: 'התחברות', exact: true }).click();
  await loginInSheet(jp);
  await jp.goto(base + '#join=PTOK');
  await jp.reload();
  await jp.getByText('אין ערב עכשיו').waitFor({ timeout: 8000 }).catch(() => errors.push('link join: not straight on the group home'));
  assert(!(await jp.getByRole('heading', { name: 'מי אתה?' }).count()), 'link join: asked "מי אתה?"');
  const roster4 = () => s4.groups.get(PL2).data.players.map((p) => p.name).join(',');
  assert(roster4() === 'יוסי,test,test 2' && s4.claims.get(PL2) === s4.auto.get(PL2), `link join: in the roster as "test 2" (${roster4()})`);
  await jp.goto(base + '#me');
  await jp.getByRole('button', { name: 'השם שלי בקבוצה: test 2' }).click();
  const nameSheet = jp.getByRole('dialog', { name: 'השם שלי בקבוצה' });
  await nameSheet.getByLabel('השם שלי').fill('טסט');
  await nameSheet.getByRole('button', { name: 'שמירה' }).click();
  await nameSheet.waitFor({ state: 'detached', timeout: 5000 }).catch(() => errors.push('link join: rename sheet stays'));
  assert(roster4() === 'יוסי,test,טסט', `link join: renamed on the server (${roster4()})`);
  await jp.getByRole('button', { name: 'השם שלי בקבוצה: טסט' }).waitFor({ timeout: 3000 }).catch(() => errors.push('link join: new name not shown'));
  await jp.getByRole('button', { name: 'השם שלי בקבוצה: טסט' }).click();
  await nameSheet.getByRole('button', { name: 'אני ברשימה בשם אחר' }).click();
  assert(!(await nameSheet.getByRole('button', { name: 'test', exact: true }).count()), 'link join: a claimed name is not offered');
  await nameSheet.getByRole('button', { name: 'יוסי' }).click();
  await nameSheet.waitFor({ state: 'detached', timeout: 5000 }).catch(() => errors.push('link join: switch sheet stays'));
  assert(roster4() === 'יוסי,test' && s4.claims.get(PL2) === 'y1', `link join: switched, the automatic entry removed (${roster4()})`);
  await jp.getByRole('button', { name: 'השם שלי בקבוצה: יוסי' }).waitFor({ timeout: 3000 }).catch(() => errors.push('link join: "אני: יוסי" not shown'));
  await jctx.close();
  console.log('v21: second phone gets its groups; a new group has me; an old group gets me; a link puts me straight in; rename; switch');
}

// Player card in the app (v33): an organizer opens "הקלף" in the player's sheet → card maker (models
// blocked → enhanced crop, no cutout) → save → portrait uploaded, stale cutout removed, one version,
// the style saved; the round photo in the roster; a tap on it opens the card with the score.
if (SB_URL) {
  const attrs = { overall: 6, stamina: 6, passing: 6, dribbling: 6, shooting: 6, defense: 6, teamwork: 6, leadership: 6 };
  const ps = cloudServer();
  const pctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  await cloudRoutes(pctx, ps);
  await pctx.route(/cdn\.jsdelivr\.net|storage\.googleapis\.com/, (r) => r.abort());
  const pp = await pctx.newPage();
  pp.on('pageerror', (e) => errors.push(`photos: ${e.message}`));
  await pp.goto(base);
  await signInOrganizer(pp);
  const { gid } = await groupState(pp);
  ps.groups.set(gid, { name: 'שישי בשכונה', data: { v: 1, players: [{ id: 'a1', name: 'אבי', attrs, canGK: false, cards: [], positions: ['att'] }, { id: 'b1', name: 'בני', attrs, canGK: false, cards: [] }], constraints: { together: [], apart: [] } }, version: 2 });
  await pp.goto(base + '#players');
  await pp.reload();
  const row = pp.locator('.roster li', { hasText: 'אבי' });
  await row.waitFor({ timeout: 5000 }).catch(() => errors.push('photos: roster not loaded'));
  assert(!(await pp.locator('.roster img.p-avatar').count()), 'photos: a photo before any was set');
  await row.locator('.name').click();
  const sheet = pp.getByRole('dialog', { name: 'אבי' });
  await sheet.getByRole('button', { name: 'הקלף' }).click();
  const maker = pp.locator('.sheet', { has: pp.locator('.card-maker') });
  await maker.locator('.card-maker').waitFor({ timeout: 8000 }).catch(() => errors.push('photos: no card maker'));
  assert(await maker.locator('input[type=file][capture]').count() === 1 && await maker.locator('input[type=file]:not([capture])').count() === 1, 'photos: camera + gallery inputs');
  await maker.locator('input[type=file]:not([capture])').setInputFiles(new URL('../public/icon-512.png', import.meta.url).pathname);
  await maker.getByRole('button', { name: 'שמירה' }).waitFor({ timeout: 40000 }).catch(() => errors.push('photos: no card preview'));
  if (process.env.SHOTS) await pp.screenshot({ path: `${process.env.SHOTS}/wire-organizer-maker.png` });
  // v34: zoom with the slider, then drag the photo inside the card; "איפוס" comes alive; save still uploads.
  const frameOf = () => maker.locator('.card-maker-card').getAttribute('data-frame');
  const fr0 = await frameOf();
  assert(await maker.getByRole('button', { name: 'איפוס' }).isDisabled(), 'position: reset enabled before any move');
  await maker.getByRole('slider', { name: 'הגדלה' }).fill('0.7');
  const fr1 = await frameOf();
  const [, , s0] = (fr0 ?? '').split(',').map(Number);
  const [, , s1] = (fr1 ?? '').split(',').map(Number);
  assert(s0 > 0 && Math.abs(s0 / s1 - 2) < 0.1, `position: slider zoom ${fr0} → ${fr1}`);
  const cb = await maker.locator('.card-maker-card svg').boundingBox();
  await pp.mouse.move(cb.x + cb.width / 2, cb.y + cb.height * 0.4);
  await pp.mouse.down();
  await pp.mouse.move(cb.x + cb.width / 2 + 50, cb.y + cb.height * 0.4 + 30, { steps: 6 });
  await pp.mouse.up();
  const fr2 = await frameOf();
  const [x1, y1] = fr1.split(',').map(Number);
  const [x2, y2] = (fr2 ?? '').split(',').map(Number);
  assert(x2 < x1 && y2 < y1, `position: drag moves the photo ${fr1} → ${fr2}`);
  assert(!(await maker.getByRole('button', { name: 'איפוס' }).isDisabled()), 'position: reset stays disabled after a move');
  assert(!(await pp.locator('.card-style').count()), 'position: dragging opened the shirt sheet');
  if (process.env.SHOTS) await maker.screenshot({ path: `${process.env.SHOTS}/av-position.png` });
  await maker.getByRole('button', { name: 'שמירה' }).click();
  await maker.locator('.card-maker').waitFor({ state: 'detached', timeout: 8000 }).catch(() => errors.push('photos: card maker stays open'));
  await pp.keyboard.press('Escape');
  await row.locator('img.p-avatar').waitFor({ timeout: 8000 }).catch(() => errors.push('photos: no photo in the roster'));
  const set = ps.calls.filter((c) => c.rpc === 'set_player_photo');
  const card = ps.calls.filter((c) => c.rpc === 'set_my_card');
  const file = ps.photos.get(`${gid}/a1.webp`);
  assert(set.length === 1 && set[0].body.p_player_id === 'a1' && /^[0-9a-z]+$/.test(set[0].body.p_version ?? ''), `photos: set_player_photo ${JSON.stringify(set)}`);
  assert(card.length === 1 && card[0].body.p_card?.shirt === 'red', `photos: set_my_card ${JSON.stringify(card)}`);
  assert(file && /^image\/(webp|jpeg)$/.test(file.type) && file.body.length > 100 && file.body.length <= 125000, `photos: uploaded file ${file?.type} ${file?.body.length}`);
  assert(ps.calls.some((c) => c.storage === 'DELETE') && !ps.photos.has(`${gid}/a1-cut.webp`), 'photos: no cutout → the stale one removed');
  assert(ps.groups.get(gid).data.players[0].photo === set[0]?.body.p_version, 'photos: roster points at the photo');
  const src = await row.locator('img.p-avatar').getAttribute('src').catch(() => '');
  assert(src?.startsWith('blob:'), `photos: img src ${src}`);
  assert((await pp.locator('.roster li', { hasText: 'בני' }).locator('img').count()) === 0, 'photos: another player got a photo');
  await row.getByRole('button', { name: 'הקלף של אבי', exact: true }).click();
  const view = pp.getByRole('dialog', { name: 'אבי' });
  await view.locator('.card-view .player-card:not(.card-back)').waitFor({ timeout: 8000 }).catch(() => errors.push('photos: card sheet not shown'));
  const cardText = await view.locator('.card-view').textContent().catch(() => '');
  assert(cardText.includes('86') && cardText.includes('התקפה'), `photos: card score/position (${cardText})`);
  assert(await view.locator('.card-view image').count() === 1, 'photos: the card shows his photo');
  assert(!(await pp.locator('.player-form').count()), 'photos: the avatar tap opened the edit sheet');
  if (process.env.SHOTS) await pp.screenshot({ path: `${process.env.SHOTS}/wire-organizer-card.png` });
  await view.getByRole('button', { name: 'שיתוף' }).waitFor({ timeout: 3000 }).catch(() => errors.push('photos: no share'));
  if (process.env.SHOTS) {
    // v35: his gold card leaning mid-drag, then the back.
    await spinCard(pp, view, `${process.env.SHOTS}/tilt-front.png`);
    await view.locator('.card-spin[data-side="back"]').waitFor({ timeout: 4000 }).catch(() => errors.push('photos: card did not spin'));
    await pp.mouse.move(5, 5);
    await pp.waitForTimeout(800);
    await view.screenshot({ path: `${process.env.SHOTS}/tilt-back.png` });
  }
  await pp.keyboard.press('Escape');
  await pp.getByRole('button', { name: 'הקלפים', exact: true }).click();
  const oGrid = pp.getByRole('dialog', { name: 'הקלפים' });
  await oGrid.locator('.cards-tile').first().waitFor({ timeout: 8000 }).catch(() => errors.push('photos: organizer has no cards grid'));
  assert((await oGrid.locator('.cards-tile').count()) === 2 && (await oGrid.locator('.cards-tile').first().textContent()).includes('86'), 'photos: organizer grid, אבי first with his score');
  await pctx.close();
  console.log('photos: organizer makes a card (fallback path), the roster shows the photo, a tap opens the card');
}

// A player's phone: tapping a teammate's round photo in tonight's teams opens his card with the score
// from the public copy (never a level); "שיתוף" makes a ≤720-wide picture.
if (SB_URL) {
  const roster = [
    { id: 'p1', name: 'אבי', positions: ['att'], photo: 'v1', card: { shirt: 'yellow-blue', pattern: 'stripes', number: 9 }, score: 91 },
    ...['בני', 'גיל', 'דני', 'הדר', 'ורד', 'זיו', 'חן', 'טל', 'יוסי', 'כפיר', 'ליאור', 'מתן'].map((name, i) => ({ id: `p${i + 2}`, name, score: 75 })),
  ];
  const { ctx: kctx, page: kp } = await playerContext(browser, { me: 'p3', canRate: false, roster });
  const pic = readFileSync(new URL('../public/icon-512.png', import.meta.url));
  await kctx.route(/\/storage\/v1\/object\/player-photos\//, (r) =>
    /p1\.webp/.test(r.request().url()) ? r.fulfill({ status: 200, contentType: 'image/png', body: pic }) : r.fulfill({ status: 400, contentType: 'application/json', body: '{"statusCode":"404","error":"not_found","message":"Object not found"}' }),
  );
  kp.on('pageerror', (e) => errors.push(`player card: ${e.message}`));
  await kp.goto(base);
  const tap = kp.getByRole('button', { name: 'הקלף של אבי', exact: true });
  await tap.waitFor({ timeout: 10000 }).catch(() => errors.push('player card: no tappable photo in the teams'));
  await tap.click();
  const view = kp.getByRole('dialog', { name: 'אבי' });
  await view.locator('.card-view image').waitFor({ timeout: 8000 }).catch(() => errors.push('player card: no photo on the card'));
  const t = await view.locator('.card-view').textContent().catch(() => '');
  assert(t.includes('91') && t.includes('התקפה') && !/\b9\.|רמה/.test(t), `player card: text ${t}`);
  if (process.env.SHOTS) await kp.screenshot({ path: `${process.env.SHOTS}/wire-player-card.png` });
  await kp.evaluate(() => {
    window.__shared = null;
    navigator.canShare = () => true;
    navigator.share = async ({ files }) => {
      const f = files[0];
      const im = new Image();
      im.src = URL.createObjectURL(f);
      await im.decode();
      window.__shared = { type: f.type, size: f.size, w: im.naturalWidth, h: im.naturalHeight };
    };
  });
  await view.getByRole('button', { name: 'שיתוף' }).click();
  await kp.waitForFunction(() => window.__shared, null, { timeout: 15000 }).catch(() => errors.push('player card: nothing shared'));
  const sh = await kp.evaluate(() => window.__shared);
  assert(sh && sh.w === 720 && sh.h === 1008 && sh.size <= 700000 && /image\/(png|jpeg)/.test(sh.type), `player card: shared ${JSON.stringify(sh)}`);
  await kctx.close();
  console.log('player card: tap a photo in the teams → his card with the public score; share 720 px');
}

/** v35: drag the big card sideways with the mouse (optionally a screenshot halfway). */
async function spinCard(page, dialog, shot) {
  const box = await dialog.locator('.card-spin').boundingBox();
  const x = box.x + box.width * 0.3;
  const y = box.y + box.height * 0.35;
  await page.mouse.move(x, y);
  await page.mouse.down();
  for (let i = 1; i <= 8; i++) {
    await page.mouse.move(x + i * 22, y + i * 2);
    await page.waitForTimeout(16);
    if (shot && i === 2) await dialog.screenshot({ path: shot });
  }
  await page.mouse.up();
}

// v34: round photos where a person is picked: the rating survey (one player and "כל השחקנים") and
// "מי אתה?" on a first visit. אבי has a photo, the rest show their initial.
if (SB_URL) {
  const roster = [{ id: 'p1', name: 'אבי', photo: 'v1' }, ...['בני', 'גיל', 'דני', 'הדר', 'ורד'].map((name, i) => ({ id: `p${i + 2}`, name }))];
  const pic = readFileSync(new URL('../public/icon-512.png', import.meta.url));
  const photoRoute = (r) =>
    /p1\.webp/.test(r.request().url()) ? r.fulfill({ status: 200, contentType: 'image/png', body: pic }) : r.fulfill({ status: 400, contentType: 'application/json', body: '{"statusCode":"404","error":"not_found","message":"Object not found"}' });
  const { ctx: actx, page: ap } = await playerContext(browser, { me: 'p3', canRate: true, live: false, roster });
  await actx.route(/\/storage\/v1\/object\/player-photos\//, photoRoute);
  ap.on('pageerror', (e) => errors.push(`thumbnails: ${e.message}`));
  await ap.goto(base + '#rate');
  await ap.locator('.rate-name').waitFor({ timeout: 10000 });
  assert((await ap.locator('.rate-name').textContent()) === 'אבי', 'thumbnails: survey starts with אבי');
  await ap.locator('.rate img.p-avatar').waitFor({ timeout: 8000 }).catch(() => errors.push('thumbnails: no photo on the survey'));
  await ap.getByRole('button', { name: 'כל השחקנים' }).click();
  const avi = ap.locator('.rate-all li', { hasText: 'אבי' });
  await avi.locator('img.p-avatar').waitFor({ timeout: 8000 }).catch(() => errors.push('thumbnails: no photo in "כל השחקנים"'));
  assert((await ap.locator('.rate-all li', { hasText: 'בני' }).locator('.avatar-letter').textContent()) === 'ב', 'thumbnails: initial for a player without a photo');
  if (process.env.SHOTS) await ap.screenshot({ path: `${process.env.SHOTS}/av-rate-all.png` });
  // "הקלפים": everyone's cards, the ones with a photo first; a tap opens it large with שיתוף.
  await ap.goto(base);
  await ap.getByRole('button', { name: 'הקלפים', exact: true }).click();
  const grid = ap.getByRole('dialog', { name: 'הקלפים' });
  await grid.locator('.cards-grid li').first().waitFor({ timeout: 8000 }).catch(() => errors.push('cards: no grid'));
  assert((await grid.locator('.cards-grid li').count()) === roster.length, `cards: ${await grid.locator('.cards-grid li').count()} tiles`);
  // v38: my own card first, marked ✎; then the ones with a photo.
  assert((await grid.locator('.cards-tile').first().getAttribute('aria-label')) === 'הקלף שלי', 'cards: my own card first');
  assert((await grid.locator('.cards-tile-mine').count()) === 1, 'cards: one card marked as mine');
  assert((await grid.locator('.cards-tile').nth(1).getAttribute('aria-label')) === 'הקלף של אבי', 'cards: then the one with a photo');
  await grid.locator('.cards-tile').nth(1).locator('image').waitFor({ timeout: 8000 }).catch(() => errors.push('cards: no photo on אבי\'s tile'));
  if (process.env.SHOTS) await ap.screenshot({ path: `${process.env.SHOTS}/av-cards.png` });
  await grid.getByRole('button', { name: 'הקלף של בני' }).click();
  const big = ap.getByRole('dialog', { name: 'בני' });
  await big.locator('.card-view .player-card:not(.card-back)').waitFor({ timeout: 8000 }).catch(() => errors.push('cards: tile did not open the card'));
  await big.getByRole('button', { name: 'שיתוף' }).waitFor({ timeout: 3000 }).catch(() => errors.push('cards: no share on the big card'));
  assert((await big.getByRole('button', { name: 'עריכת הקלף' }).count()) === 0, 'cards: edit on someone else\'s card');
  // v35: a sideways drag spins the card to its back (his record), another one back to the front.
  await spinCard(ap, big);
  await big.locator('.card-spin[data-side="back"]').waitFor({ timeout: 4000 }).catch(() => errors.push('cards: the drag did not turn the card over'));
  const backLabel = (await big.locator('.card-back').getAttribute('aria-label').catch(() => '')) ?? '';
  assert(backLabel.includes('משחקים') && backLabel.includes('ערבים'), `cards: the back shows the record (${backLabel})`);
  assert((await big.locator('.card-spin-face.is-back').getAttribute('aria-hidden')) === 'false', 'cards: the back is the face shown');
  await spinCard(ap, big);
  await big.locator('.card-spin[data-side="front"]').waitFor({ timeout: 4000 }).catch(() => errors.push('cards: the second drag did not turn it back'));
  // v38: my own card → "עריכת הקלף" → the card maker (photo + "עיצוב הקלף").
  await ap.keyboard.press('Escape');
  await ap.waitForTimeout(300);
  if (!(await grid.isVisible())) await ap.getByRole('button', { name: 'הקלפים', exact: true }).click();
  await grid.getByRole('button', { name: 'הקלף שלי' }).click();
  const mineBig = ap.getByRole('dialog', { name: 'גיל' });
  await mineBig.getByRole('button', { name: 'עריכת הקלף' }).click({ timeout: 5000 }).catch(() => errors.push('cards: no edit on my own card'));
  await ap.getByRole('button', { name: 'עיצוב הקלף' }).waitFor({ timeout: 8000 }).catch(() => errors.push('cards: edit did not open the card maker'));
  await ap.getByRole('button', { name: 'צילום' }).first().waitFor({ timeout: 3000 }).catch(() => errors.push('cards: no photo button in the maker'));
  await actx.close();

  const { ctx: cctx, page: cp } = await playerContext(browser, { me: null, canRate: true, live: true, roster });
  await cctx.route(/\/storage\/v1\/object\/player-photos\//, photoRoute);
  cp.on('pageerror', (e) => errors.push(`thumbnails claim: ${e.message}`));
  await cp.goto(base);
  await cp.locator('.claim-grid').waitFor({ timeout: 10000 }).catch(() => errors.push('thumbnails: no claim list'));
  await cp.locator('.claim-grid .member', { hasText: 'אבי' }).locator('img.p-avatar').waitFor({ timeout: 8000 }).catch(() => errors.push('thumbnails: no photo in "מי אתה?"'));
  if (process.env.SHOTS) await cp.screenshot({ path: `${process.env.SHOTS}/av-claim.png` });
  await cctx.close();
  console.log('thumbnails: photos in the rating survey and "מי אתה?"');
}

// v46: during a live match the score and clock come first; the rate card is one quiet row under tonight.
{
  const { ctx: lctx, page: lp } = await playerContext(browser, { me: 'p3', canRate: true, live: true });
  lp.on('pageerror', (e) => errors.push(`live order: ${e.message}`));
  await lp.goto(base);
  await lp.locator('.live .clock').waitFor({ timeout: 10000 });
  await lp.locator('.rate-card').waitFor({ timeout: 10000 });
  const order = await lp.evaluate(() => {
    const live = document.querySelector('.live');
    const card = document.querySelector('.rate-card');
    return !!(live.compareDocumentPosition(card) & Node.DOCUMENT_POSITION_FOLLOWING);
  });
  assert(order, 'live: the match comes before the rate card');
  assert(!(await lp.locator('.rate-card.big').count()), 'live: the rate card is the small row');
  assert((await lp.locator('.rate-card').count()) === 1, 'live: one nudge at most');
  await lctx.close();
}

// Rating survey: "הקודם" goes back, "כל השחקנים" lists my votes and jumps.
{
  const { ctx: vctx, page: vp, db } = await playerContext(browser, { me: 'p3', canRate: true, live: false });
  vp.on('pageerror', (e) => errors.push(`rate: ${e.message}`));
  // v46: no evening on → rating is the home's main thing; "ערב חדש" a small link under it.
  await vp.goto(base);
  const rc = vp.locator('.rate-card');
  await rc.waitFor({ timeout: 10000 });
  assert(await rc.evaluate((e) => e.classList.contains('big')), 'player home: the rate card is the big one with no evening');
  assert((await rc.locator('strong').innerText()) === 'רוצה לדרג את החברים?', `player home: rate title ${await rc.locator('strong').innerText()}`);
  const ne = vp.getByRole('button', { name: 'ערב חדש' });
  assert((await ne.getAttribute('class')).includes('text-btn'), 'player home: "ערב חדש" is a small link');
  assert(await rc.locator('.btn-primary').isVisible(), 'player home: "לדרג" is the primary button');
  await vp.goto(base + '#rate');
  const name = () => vp.locator('.rate-name').textContent();
  await vp.locator('.rate-name').waitFor({ timeout: 10000 });
  assert(await vp.getByRole('button', { name: 'הקודם' }).isDisabled(), 'rate: "הקודם" enabled on the first');
  const first = await name();
  await vp.getByRole('radio', { name: '7', exact: true }).click();
  assert((await name()) !== first, 'rate: a tap moves on');
  await vp.getByRole('button', { name: 'הקודם' }).click();
  assert((await name()) === first && (await vp.getByRole('radio', { name: '7', exact: true }).getAttribute('aria-checked')) === 'true', 'rate: back shows my 7');
  await vp.getByRole('button', { name: 'כל השחקנים' }).click();
  const row = vp.locator('.rate-all li').filter({ hasText: first });
  assert((await row.locator('.level').textContent()) === '7', 'rate: list shows my vote');
  await vp.locator('.rate-all li').nth(2).getByRole('button').click();
  assert((await vp.locator('.rate-progress').textContent()).startsWith('3/'), 'rate: list jumps to the tapped player');
  assert(Object.values(db.votes).includes(7), 'rate: vote sent');
  // Back home: how far I got and what's left, never a level.
  await vp.goto(base);
  await rc.getByText(/^דירגת \d/).waitFor({ timeout: 10000 }).catch(() => {});
  const rated = Object.keys(db.votes).length;
  const t = (await rc.innerText()).replace(/\s+/g, ' ');
  const m = /דירגת (\d+) מתוך (\d+) עוד (\S+) והכוחות יהיו מדויקים יותר/.exec(t);
  assert(m && Number(m[1]) === rated && (Number(m[2]) - rated === 1 ? m[3] === 'אחד' : Number(m[3]) === Number(m[2]) - rated), `player home: progress line (${t})`);
  assert(!/\b[1-9]\.5\b|רמה/.test(t), 'player home: no level on the card');
  assert(await rc.getByRole('progressbar').isVisible(), 'player home: progress bar');
  assert((await rc.getByRole('button').innerText()) === 'להמשיך', 'player home: "להמשיך"');
  await vctx.close();
  console.log('rate: back + all players');
}

// Leaving as the last organizer: players remain, so pick who takes over (leave_group_to), or delete
// the group for everyone (delete_group). Never a plain leave_group.
{
  const hctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const hs = cloudServer();
  await cloudRoutes(hctx, hs);
  const hp = await hctx.newPage();
  hp.on('pageerror', (e) => errors.push(`handoff: ${e.message}`));
  const idx = () => hp.evaluate(() => JSON.parse(localStorage.getItem('kochot:groups')));
  const row = (user_id, display_name, role, is_me = false) => ({ user_id, display_name, role, player_id: null, can_rate: null, joined_at: '2026-10-21T10:00:00Z', is_me });
  const newCloudGroup = async (name) => {
    await hp.getByRole('button', { name: /החלפת קבוצה/ }).click();
    await hp.getByRole('button', { name: /קבוצה חדשה/ }).click();
    if (await hp.getByRole('dialog', { name: 'התחברות' }).count()) await loginInSheet(hp);
    await hp.getByLabel('שם הקבוצה').fill(name);
    await hp.getByRole('button', { name: 'יצירה' }).click();
    await hp.waitForFunction((n) => JSON.parse(localStorage.getItem('kochot:groups')).groups.some((g) => g.name === n && g.synced), name, { timeout: 5000 }).catch(() => {});
    const gid = (await idx()).currentId;
    hs.members.set(gid, [row(CLOUD_ME, 'test', 'organizer', true), row('u-yossi', 'יוסי', 'player'), row('u-dani', 'דני', 'player')]);
    await hp.getByRole('button', { name: /החלפת קבוצה/ }).click();
    await hp.getByRole('button', { name: 'יציאה', exact: true }).click();
    return gid;
  };
  await hp.goto(base);

  const g1 = await newCloudGroup('בבסיס');
  const pickSheet = hp.getByRole('dialog', { name: 'מי יהיה המארגן?' });
  await pickSheet.getByRole('button', { name: 'יוסי' }).click();
  await pickSheet.getByRole('button', { name: 'יציאה מהקבוצה' }).click();
  await hp.getByRole('dialog', { name: 'הקבוצות שלי' }).waitFor({ timeout: 5000 }).catch(() => errors.push('handoff: still on the pick sheet'));
  const to = hs.calls.filter((c) => c.rpc === 'leave_group_to');
  assert(to.length === 1 && to[0].body.p_group_id === g1 && to[0].body.p_successor === 'u-yossi', `handoff: leave_group_to(${JSON.stringify(to)})`);
  assert(!(await idx()).groups.some((g) => g.id === g1), 'handoff: the group is gone from this phone');
  await hp.keyboard.press('Escape');

  const g2 = await newCloudGroup('משרד');
  await hp.getByRole('dialog', { name: 'מי יהיה המארגן?' }).getByRole('button', { name: 'למחוק את הקבוצה לכולם' }).click();
  await hp.getByRole('dialog', { name: 'למחוק את הקבוצה לכולם?' }).getByRole('button', { name: 'למחוק את הקבוצה לכולם' }).click();
  await hp.getByRole('dialog', { name: 'הקבוצות שלי' }).waitFor({ timeout: 5000 }).catch(() => errors.push('handoff: still on the delete sheet'));
  const del = hs.calls.filter((c) => c.rpc === 'delete_group');
  assert(del.length === 1 && del[0].body.p_group_id === g2, `handoff: delete_group(${JSON.stringify(del)})`);
  assert(!(await idx()).groups.some((g) => g.id === g2), 'handoff: the deleted group is gone from this phone');
  assert(!hs.calls.some((c) => c.rpc === 'leave_group'), 'handoff: a plain leave_group was sent');
  await hctx.close();
  console.log('handoff: last organizer picks a successor; delete for everyone');
}

// Player card lab (#card-lab): offline (the models can't load) → enhanced centre crop, no cutout, card preview, save, PNG.
{
  const cctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  await cctx.route(/cdn\.jsdelivr\.net|storage\.googleapis\.com/, (r) => r.abort());
  const cp = await cctx.newPage();
  cp.on('pageerror', (e) => errors.push(`card lab: ${e.message}`));
  await cp.goto(`${base}#card-lab`);
  const photo = await cp.evaluate(() => {
    const c = document.createElement('canvas');
    c.width = 900;
    c.height = 1200;
    const g = c.getContext('2d');
    g.fillStyle = '#3a3128';
    g.fillRect(0, 0, 900, 1200);
    g.fillStyle = '#6b4f3c';
    g.beginPath();
    g.ellipse(450, 420, 150, 190, 0, 0, Math.PI * 2);
    g.fill();
    g.fillStyle = '#1d2d5c';
    g.fillRect(150, 700, 600, 500);
    return c.toDataURL('image/png').split(',')[1];
  });
  await cp.locator('input[type=file]:not([capture])').setInputFiles({ name: 'me.png', mimeType: 'image/png', buffer: Buffer.from(photo, 'base64') });
  await cp.getByRole('button', { name: 'שמירה' }).waitFor({ timeout: 40000 }).catch(() => errors.push('card lab: no preview after the photo'));
  await cp.locator('.card-maker .player-card image').first().waitFor({ state: 'attached', timeout: 5000 }).catch(() => {});
  assert(await cp.locator('.card-maker .player-card image').count() === 1, 'card lab: the preview card shows the photo');
  await cp.getByRole('button', { name: 'שמירה' }).click();
  const saved = await cp.evaluate(() => window.__cardLab?.saved);
  assert(saved && saved.portrait > 1000 && saved.portrait <= 125000 && saved.cutout === null, `card lab: saved ${JSON.stringify(saved)}`);
  await cp.getByRole('button', { name: 'עיצוב הקלף' }).click();
  await cp.getByRole('radio', { name: 'תכלת', exact: true }).click();
  await cp.getByRole('radio', { name: 'פסים', exact: true }).click();
  await cp.getByRole('dialog', { name: 'עיצוב הקלף' }).getByRole('button', { name: 'שמירה' }).click();
  await cp.getByRole('button', { name: 'שמירה' }).click();
  const st = await cp.evaluate(() => window.__cardLab?.saved?.style);
  assert(st?.shirt === 'sky' && st?.pattern === 'stripes' && st?.number === 10, `card lab: style ${JSON.stringify(st)}`);
  await cp.getByRole('button', { name: 'PNG' }).click();
  await cp.waitForFunction(() => window.__cardLab?.png, null, { timeout: 15000 }).catch(() => errors.push('card lab: no PNG'));
  const png = await cp.evaluate(() => window.__cardLab?.png);
  assert(png?.width === 900 && png?.height === 1260, `card lab: PNG ${JSON.stringify(png)}`);
  await cctx.close();
  console.log('card lab: offline photo → card, style, save, PNG');
}

// The big card turns with a finger (real touch events, as on a phone — the mouse path missed a touch-only bug).
{
  const tctx = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  const tp = await tctx.newPage();
  tp.on('pageerror', (e) => errors.push(e.message));
  await tp.goto(base + '#card-lab');
  const spin = tp.locator('.spin-lab .card-spin');
  await spin.waitFor();
  await tp.waitForTimeout(1500); // after the one-time nudge
  const box = await spin.boundingBox();
  const cdp = await tctx.newCDPSession(tp);
  const y = box.y + box.height / 2;
  const x0 = box.x + box.width * 0.8;
  const touch = (type, x) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y: y + (x0 - x) * 0.15 }] });
  await touch('touchStart', x0);
  for (let i = 1; i <= 12; i++) {
    await touch('touchMove', x0 - i * 15);
    await tp.waitForTimeout(16);
  }
  await touch('touchEnd');
  await tp.waitForFunction(() => document.querySelector('.spin-lab .card-spin')?.getAttribute('data-side') === 'back', null, { timeout: 3000 }).catch(() => errors.push('spin: a finger swipe does not turn the card'));
  await tctx.close();
  console.log('spin: a finger swipe turns the card');
}

// Settings "משחק" + "שוערים" (v42): "בלי טיימר" hides the length and draw-extra rows; keepers switch
// every goal / every 2 goals / every match. Every match: a goal doesn't move the keeper, the match end does
// (and "להחליף שוערים?" isn't asked).
{
  const sc = await browser.newContext({ viewport: { width: 390, height: 844 }, colorScheme: 'light' });
  const sp = await sc.newPage();
  sp.on('pageerror', (e) => errors.push(`gk every game: ${e.message}`));
  const stored = () => sp.evaluate(() => JSON.parse(localStorage.getItem(`kochot:group:${JSON.parse(localStorage.getItem('kochot:groups')).currentId}`)));
  await sp.goto(base);
  await sp.getByRole('button', { name: 'לנסות עם סגל לדוגמה' }).click();
  await sp.goto(base + '#settings');
  const game = sp.locator('#set-game');
  const noTimer = game.locator('label.toggle', { hasText: 'בלי טיימר' });
  await noTimer.click();
  assert(!(await game.getByText('אורך משחק').count()) && !(await game.getByText('תוספת זמן בתיקו').count()), 'no timer: length and draw extra hidden');
  await noTimer.click();
  assert(await game.getByText('אורך משחק').isVisible(), 'timer back: length shown');
  await sp.locator('summary', { hasText: 'שוערים' }).click();
  const every = sp.getByRole('radiogroup', { name: 'מתחלפים כל' });
  assert(JSON.stringify(await every.getByRole('radio').allInnerTexts()) === '["כל גול","כל 2 גולים","כל משחק"]', `gk every: options ${await every.getByRole('radio').allInnerTexts()}`);
  await every.getByRole('radio', { name: 'כל משחק' }).click();
  assert((await stored()).settings.gkSwitchGoals === 0, 'gk every: every match saved as 0');
  assert((await every.getByRole('radio', { name: 'כל משחק' }).getAttribute('aria-checked')) === 'true', 'gk every: every match picked');
  assert(/מתחלפים כל משחק/.test(await sp.locator('summary', { hasText: 'שוערים' }).innerText()), 'gk every: summary says every match');
  if (process.env.TOUR_SHOTS) {
    await sp.waitForTimeout(500);
    await sp.evaluate(() => document.getElementById('set-game').scrollIntoView({ block: 'start' }));
    await sp.screenshot({ path: `${process.env.TOUR_SHOTS}/settings-game-gk.png` });
  }
  await sp.goto(base + '#home');
  if (!(await sp.getByRole('button', { name: 'עושים כוחות' }).isEnabled())) await sp.getByRole('button', { name: /^כולם$/ }).click();
  await sp.getByRole('button', { name: 'עושים כוחות' }).click(); await teamsLogin(sp);
  await sp.waitForSelector('.team');
  await sp.getByRole('button', { name: /יאללה, למשחק/ }).click();
  const keepers = () => sp.locator('.side .keeper').allInnerTexts();
  const k0 = await keepers();
  await kick(sp);
  await sp.getByRole('button', { name: '+ גול' }).last().click();
  await sp.getByRole('dialog').getByRole('button', { name: 'דילוג' }).click();
  assert(JSON.stringify(await keepers()) === JSON.stringify(k0), `gk every game: a goal doesn't move the keeper ${k0} → ${await keepers()}`);
  await endMatch(sp);
  await sp.waitForTimeout(300);
  assert(!(await sp.locator('.notice', { hasText: 'להחליף שוערים?' }).count()), 'gk every game: no "להחליף שוערים?"');
  // Side 1 (team 2) won and stays: its next match starts with the next keeper.
  const k1 = await keepers();
  assert(k1[1] !== k0[1], `gk every game: the winner's keeper changed for the next match ${k0} → ${k1}`);
  await sc.close();
}

// v46 match flow: "יאללה, למשחק" starts the clock; the result moment says who won, who stays and who
// comes on, and goes by itself (or on a tap); a goal on the next match's idle clock starts it, so the
// match can always be ended; a draw says who leaves. Light/dark and a small Android, reduced motion.
for (const look of [
  { name: 'light', viewport: { width: 390, height: 844 }, colorScheme: 'light' },
  { name: 'dark', viewport: { width: 390, height: 844 }, colorScheme: 'dark' },
  { name: 'small', viewport: { width: 360, height: 740 }, colorScheme: 'light', reducedMotion: 'reduce' },
]) {
  const vc = await browser.newContext({ viewport: look.viewport, colorScheme: look.colorScheme, reducedMotion: look.reducedMotion, locale: 'he-IL' });
  const vp = await vc.newPage();
  const tag = `match flow ${look.name}`;
  vp.on('pageerror', (e) => errors.push(`${tag}: ${e.message}`));
  const shots = process.env.MATCH_SHOTS;
  await vp.goto(base);
  await vp.getByRole('button', { name: 'לנסות עם סגל לדוגמה' }).click();
  await vp.goto(base + '#home');
  if (!(await vp.getByRole('button', { name: 'עושים כוחות' }).isEnabled())) await vp.getByRole('button', { name: /^כולם$/ }).click();
  await vp.getByRole('button', { name: 'עושים כוחות' }).click(); await teamsLogin(vp);
  await vp.waitForSelector('.team');
  await vp.getByRole('button', { name: 'יאללה, למשחק' }).click();
  assert(await vp.getByRole('button', { name: 'עצירה' }).isVisible(), `${tag}: the start button starts the clock`);
  const t0 = await vp.locator('.clock').innerText();
  await vp.waitForTimeout(1300);
  assert((await vp.locator('.clock').innerText()) !== t0, `${tag}: the clock runs (${t0})`);
  await vp.getByRole('button', { name: '+ גול' }).first().click();
  assert(await vp.getByRole('dialog', { name: /^מי הבקיע/ }).isVisible(), `${tag}: "מי הבקיע?" after a goal`);
  await vp.getByRole('dialog').getByRole('button', { name: 'דילוג' }).click();
  await vp.getByRole('button', { name: '+ גול' }).first().click();
  await vp.getByRole('dialog').getByRole('button', { name: 'דילוג' }).click();
  if (shots) {
    await vp.waitForTimeout(2200); // the goal burst is gone
    await vp.screenshot({ path: `${shots}/match-${look.name}.png` });
  }
  const three = (await vp.locator('.dock .hint').count()) > 0; // someone waits outside
  await vp.getByRole('button', { name: 'סיום משחק' }).click();
  const mo = vp.locator('.result-moment');
  assert(await mo.isVisible(), `${tag}: result moment after the match`);
  const title = await mo.locator('.result-title').innerText();
  assert(/ניצח(ו|ה)$/.test(title), `${tag}: winner title "${title}"`);
  assert((await mo.locator('.result-score').innerText()) === '2:0', `${tag}: score winner-first "${await mo.locator('.result-score').innerText()}"`);
  const sub = three ? await mo.locator('.result-sub').innerText() : '';
  if (three) assert(/^נשאר(ים|ת) · נכנס(ים|ת): .+/.test(sub), `${tag}: stays / comes on "${sub}"`);
  const box = await mo.locator('.result-card').boundingBox();
  assert(box && box.x >= 0 && box.x + box.width <= look.viewport.width, `${tag}: the card fits the screen`);
  if (shots) {
    await vp.waitForTimeout(400);
    await vp.screenshot({ path: `${shots}/result-${look.name}.png` });
  }
  await mo.waitFor({ state: 'detached', timeout: 4000 }).catch(() => errors.push(`${tag}: the result moment did not go by itself`));
  assert((await vp.locator('.match-no').innerText()) === 'משחק 2', `${tag}: on to the next match`);
  assert(!(await vp.locator('.notice', { hasText: 'להחליף שוערים?' }).count()), `${tag}: no keeper question`);
  // The next match waits for "יאללה"; a goal on its idle clock starts it, and it can be ended.
  assert(await vp.locator('.clock-ctrl').getByRole('button', { name: 'יאללה' }).isVisible(), `${tag}: next match starts with "יאללה"`);
  if (shots && look.name === 'light') await vp.screenshot({ path: `${shots}/next-${look.name}.png` });
  await vp.getByRole('button', { name: '+ גול' }).first().click();
  await vp.getByRole('dialog').getByRole('button', { name: 'דילוג' }).click();
  assert(await vp.getByRole('button', { name: 'עצירה' }).isVisible(), `${tag}: a goal on an idle clock starts it`);
  await vp.getByRole('button', { name: 'ביטול גול אחרון' }).click();
  // 0:0 — a draw: the tap closes the moment at once.
  await vp.getByRole('button', { name: 'סיום משחק' }).click();
  const pens = vp.getByRole('dialog', { name: 'תיקו. מי ניצחה בפנדלים?' });
  await pens.getByRole('button', { name: 'בלי פנדלים, תיקו' }).click();
  const leave = vp.getByRole('dialog', { name: 'תיקו. מי יוצא?' });
  if (three) {
    await leave.waitFor({ timeout: 2000 }).catch(() => errors.push(`${tag}: no "מי יוצא?" on a draw`));
    await leave.locator('.stack button').first().click();
  }
  await mo.waitFor({ timeout: 1000 }).catch(() => errors.push(`${tag}: no result moment on a draw`));
  assert((await mo.locator('.result-title').innerText()) === 'תיקו' && (await mo.locator('.result-score').innerText()) === '0:0', `${tag}: draw moment`);
  if (three) assert(/ יוצא(ים|ת) · נכנס(ים|ת): /.test(await mo.locator('.result-sub').innerText()), `${tag}: draw says who leaves`);
  if (shots && look.name === 'light') {
    await vp.waitForTimeout(400);
    await vp.screenshot({ path: `${shots}/draw-${look.name}.png` });
  }
  await mo.click();
  assert(!(await mo.count()), `${tag}: a tap closes the result moment`);
  assert((await vp.locator('.match-no').innerText()) === 'משחק 3', `${tag}: on to match 3`);
  await vc.close();
}

// v46 match fixes (owner, live site): (A) "יאללה, למשחק" from the teams screen must start the clock
// also when a session is already there but its match never started (the next match, a shuffle's
// session); "חזרה למשחק" only while a game is on. (B) the result card shows after every finished
// game, for 3 s — also on a phone that watches the evening, and when the match is ended from the
// re-split confirm. (C) a goal on a paused clock resumes it. (D) a re-split while a game is on asks
// first ("קודם מסיימים את המשחק", with the score) and leads to ending it.
{
  const shots = process.env.MATCHFIX_SHOTS;
  const state = (pg) => pg.evaluate(() => JSON.parse(localStorage.getItem(`kochot:group:${JSON.parse(localStorage.getItem('kochot:groups')).currentId}`)));
  const goal = async (pg, i = 0) => {
    await pg.getByRole('button', { name: '+ גול' }).nth(i).click();
    await pg.getByRole('dialog').getByRole('button', { name: 'דילוג' }).click();
  };
  const evening = async (size) => {
    const c = await browser.newContext({ viewport: { width: 390, height: 844 }, colorScheme: 'light', locale: 'he-IL' });
    const p = await c.newPage();
    p.on('pageerror', (e) => errors.push(`v46 ${size}: ${e.message}`));
    await p.goto(base);
    await p.getByRole('button', { name: 'לנסות עם סגל לדוגמה' }).click();
    await p.goto(base + '#home');
    if (!(await p.getByRole('button', { name: 'עושים כוחות' }).isEnabled())) await p.getByRole('button', { name: /^כולם$/ }).click();
    await p.getByRole('radiogroup', { name: 'כמה בקבוצה' }).getByRole('radio', { name: String(size) }).click();
    await p.getByRole('button', { name: 'עושים כוחות' }).click();
    await teamsLogin(p);
    await p.waitForSelector('.team');
    return { c, p };
  };

  // Three teams (14 players, 5 a side).
  {
    const { c, p } = await evening(5);
    const tag = 'v46 3 teams';
    assert((await p.locator('.team').count()) === 3, `${tag}: three teams`);
    await p.getByRole('button', { name: 'יאללה, למשחק' }).click();
    await goal(p);
    // D: a game is on → back on the teams screen, "הגרלה מחדש" asks first, with the score.
    await p.getByRole('button', { name: 'לקבוצות' }).click();
    assert(await p.getByRole('button', { name: 'חזרה למשחק' }).isVisible(), `${tag}: "חזרה למשחק" while a game is on`);
    const split0 = JSON.stringify((await state(p)).result.assignment);
    await p.getByRole('button', { name: 'הגרלה מחדש' }).click();
    const on = p.getByRole('dialog', { name: 'קודם מסיימים את המשחק' });
    await on.waitFor({ timeout: 2000 }).catch(() => errors.push(`${tag}: no "קודם מסיימים את המשחק" on a re-split mid-game`));
    assert((await on.locator('.game-on-goals').allInnerTexts()).join() === '1,0', `${tag}: the confirm shows the score (${await on.locator('.game-on-goals').allInnerTexts()})`);
    if (shots) {
      await p.waitForTimeout(400);
      await p.screenshot({ path: `${shots}/reshuffle-confirm.png` });
    }
    await on.getByRole('button', { name: 'ביטול' }).click();
    let st = await state(p);
    assert(JSON.stringify(st.result.assignment) === split0 && st.match.goals.length === 1 && st.match.clock.running, `${tag}: "ביטול" keeps the teams and the game`);
    // The stale-teams notice and home's "חלוקה מחדש" ask the same.
    await p.goto(base + '#home');
    await p.getByRole('button', { name: 'חלוקה מחדש' }).click();
    assert(await on.isVisible(), `${tag}: home "חלוקה מחדש" mid-game asks to end the game first`);
    await on.getByRole('button', { name: 'ביטול' }).click();
    await p.goto(base + '#teams');
    await p.getByRole('button', { name: 'הגרלה מחדש' }).click();
    await on.getByRole('button', { name: 'לסיום המשחק' }).click();
    // B: straight to the end of the game, and its result card (3 s, then it goes by itself).
    const mo = p.locator('.result-moment');
    await mo.waitFor({ timeout: 2000 }).catch(() => errors.push(`${tag}: "לסיום המשחק" didn't end the game with its result`));
    const t0 = Date.now();
    assert((await mo.locator('.result-score').innerText()) === '1:0' && /ניצח(ו|ה)$/.test(await mo.locator('.result-title').innerText()), `${tag}: the result card`);
    assert(/^נשאר(ים|ת) · נכנס(ים|ת): /.test(await mo.locator('.result-sub').innerText()), `${tag}: stays / comes on`);
    if (shots) {
      await p.waitForTimeout(400);
      await p.screenshot({ path: `${shots}/result-3-teams.png` });
    }
    await p.waitForTimeout(Math.max(0, 2500 - (Date.now() - t0)));
    assert(await mo.isVisible(), `${tag}: the result card is still there after 2.5 s`);
    await mo.waitFor({ state: 'detached', timeout: 2500 }).catch(() => errors.push(`${tag}: the result card did not go by itself`));
    st = await state(p);
    assert(st.match.history.length === 1 && st.match.history[0].goalsA + st.match.history[0].goalsB === 1, `${tag}: the score was saved as a finished game`);
    assert(JSON.stringify(st.result.assignment) === split0, `${tag}: ending the game didn't reshuffle`);
    // A: between games, the teams screen kicks the next match off (it used to say "חזרה למשחק" and only go back).
    await p.getByRole('button', { name: 'לקבוצות' }).click();
    assert(!(await p.getByRole('button', { name: 'חזרה למשחק' }).count()), `${tag}: no "חזרה למשחק" before the next match started`);
    await p.getByRole('button', { name: 'יאללה, למשחק' }).click();
    await p.getByRole('button', { name: 'עצירה' }).waitFor({ timeout: 2000 }).catch(() => errors.push(`${tag}: "יאללה, למשחק" between games didn't start the clock`));
    assert((await p.locator('.match-no').innerText()) === 'משחק 2', `${tag}: on to match 2`);
    // C: a goal on a paused clock resumes it.
    await p.getByRole('button', { name: 'עצירה' }).click();
    assert(await p.getByRole('button', { name: 'המשך' }).isVisible(), `${tag}: paused`);
    await goal(p, 1);
    assert(await p.getByRole('button', { name: 'עצירה' }).isVisible(), `${tag}: a goal on a paused clock resumes it`);
    // A shuffle's new session: "יאללה" under the new teams kicks off.
    await endMatch(p);
    const link = p.locator('.match-links').getByRole('button', { name: 'שאפל' });
    if (await link.isVisible()) {
      await link.click();
      await p.getByRole('dialog', { name: 'לעשות שאפל?' }).getByRole('button', { name: 'שאפל' }).click();
    } else await p.locator('.notice').getByRole('button', { name: 'שאפל' }).click();
    const fresh = p.getByRole('dialog', { name: 'קבוצות חדשות' });
    await fresh.waitFor({ timeout: 5000 });
    await fresh.getByRole('button', { name: 'יאללה' }).click();
    assert(await p.getByRole('button', { name: 'עצירה' }).isVisible(), `${tag}: "יאללה" under the new teams starts the clock`);
    // And a shuffle's session never started → from the teams screen "יאללה, למשחק" starts it.
    await p.getByRole('button', { name: 'עצירה' }).click();
    await p.locator('.clock-ctrl').getByRole('button', { name: 'איפוס שעון' }).click();
    await p.getByRole('button', { name: 'לקבוצות' }).click();
    await p.getByRole('button', { name: 'יאללה, למשחק' }).click();
    assert(await p.getByRole('button', { name: 'עצירה' }).isVisible(), `${tag}: a reset match starts from the teams screen`);
    // Reload mid-game, then end: the card still shows.
    await p.reload();
    await goal(p);
    await p.getByRole('button', { name: 'סיום משחק' }).click();
    await mo.waitFor({ timeout: 1500 }).catch(() => errors.push(`${tag}: no result card after a reload`));
    await c.close();
  }

  // Two teams (14 players, 7 a side): the card is just the result; a draw on penalties too.
  {
    const { c, p } = await evening(7);
    const tag = 'v46 2 teams';
    assert((await p.locator('.team').count()) === 2, `${tag}: two teams`);
    await p.getByRole('button', { name: 'יאללה, למשחק' }).click();
    await goal(p, 1);
    await goal(p, 1);
    await goal(p, 0);
    await p.waitForTimeout(1800); // the goal burst is gone
    await p.getByRole('button', { name: 'סיום משחק' }).click();
    const mo = p.locator('.result-moment');
    await mo.waitFor({ timeout: 1500 }).catch(() => errors.push(`${tag}: no result card`));
    assert((await mo.locator('.result-score').innerText()) === '2:1' && !(await mo.locator('.result-sub').count()), `${tag}: winner-first score, no "comes on" line`);
    if (shots) {
      await p.waitForTimeout(400);
      await p.screenshot({ path: `${shots}/result-2-teams.png` });
    }
    await mo.click();
    await goal(p);
    await p.getByRole('button', { name: 'ביטול גול אחרון' }).click();
    await p.getByRole('button', { name: 'סיום משחק' }).click();
    const pens = p.getByRole('dialog', { name: 'תיקו. מי ניצחה בפנדלים?' });
    await pens.locator('.pens-team').first().click();
    await mo.waitFor({ timeout: 1500 }).catch(() => errors.push(`${tag}: no result card after penalties`));
    assert(/בפנדלים$/.test(await mo.locator('.result-title').innerText()), `${tag}: penalties title`);
    await c.close();
  }

  // A player's phone that watches the evening: a match that ends on the running phone shows its card here too.
  if (SB_URL) {
    const { ctx: wc, page: wp, db } = await playerContext(browser, { me: 'p3', canRate: false });
    wp.on('pageerror', (e) => errors.push(`v46 watcher: ${e.message}`));
    await wp.goto(base);
    await wp.waitForSelector('.live');
    await wp.waitForTimeout(500);
    assert(!(await wp.locator('.result-moment').count()), 'v46 watcher: no card on the first sight of the evening');
    const m = db.data.match;
    m.played.push({ a: 0, b: 1, goalsA: 2, goalsB: 1, out: 1, endedAt: Date.now() });
    Object.assign(m, { n: m.n + 1, onPitch: [0, 2], queue: [1], score: [0, 0], goals: [], clock: { running: false, startedAt: null, elapsedMs: 0, lengthMs: m.clock.lengthMs } });
    db.data.at = Date.now();
    db.rev++;
    await wp.evaluate(() => window.dispatchEvent(new Event('online')));
    const mo = wp.locator('.result-moment');
    await mo.waitFor({ timeout: 3000 }).catch(() => errors.push('v46 watcher: no result card when a match ended on the running phone'));
    if (await mo.count()) assert((await mo.locator('.result-score').innerText()) === '2:1' && /^נשאר(ים|ת) · נכנס(ים|ת): /.test(await mo.locator('.result-sub').innerText()), 'v46 watcher: the card');
    await wc.close();
  }
}

console.log(`split 22 players in ${dt}ms`);
await browser.close();
if (errors.length) {
  console.error(errors.join('\n'));
  process.exit(1);
}
console.log('ok');

/** "סיום משחק" shows only once the match started: start the clock first when it hasn't. Then the
 * result moment (v46) is tapped away so the next step isn't waiting for it. */
async function endMatch(page) {
  const end = page.getByRole('button', { name: 'סיום משחק' });
  if (!(await end.isVisible())) await kick(page);
  await end.click();
  const mo = page.locator('.result-moment');
  await mo.waitFor({ timeout: 600 }).then(() => mo.click()).catch(() => {});
}

/** v46: the next match starts with "יאללה" (the first one already runs from "יאללה, למשחק"). */
async function kick(page) {
  const go = page.locator('.clock-ctrl').getByRole('button', { name: 'יאללה' });
  if (await go.isVisible()) await go.click();
}
