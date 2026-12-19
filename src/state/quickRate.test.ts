import { describe, expect, it } from 'vitest';
import { applyCards } from './cards';
import { INITIAL_STATE, sanitizePlayer, type Player } from './model';
import { makeBackup, parseBackup, parseRoster } from './io';
import { cardScore } from '../photos/style';
import { nextStep, prevStep, rateStep, roundDone, startRound, stepStart } from './quickRate';

const ME = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';
const fresh = (id: string, name = id): Player => ({ id, name, attrs: applyCards(5, []), canGK: false, cards: [] });

describe('quick rating round', () => {
  it('walks the new players one by one, passing over one deleted meanwhile', () => {
    const roster = [fresh('a'), fresh('c')];
    let r = startRound(['a', 'b', 'c']);
    expect(r.at).toBe(0);
    r = nextStep(r, roster);
    expect(r.at).toBe(2); // 'b' is gone
    expect(roundDone(r)).toBe(false);
    r = nextStep(r, roster);
    expect(roundDone(r)).toBe(true);
  });

  it('a level tap sets the level and the chips; skip leaves 5 and nothing marked', () => {
    const p = rateStep(fresh('a'), 8, true, ['att'], null, []);
    expect(p.attrs).toEqual(applyCards(8, []));
    expect(p.canGK).toBe(true);
    expect(p.positions).toEqual(['att']);
    expect(p.levelVotes).toBeUndefined();
    const skipped = fresh('b');
    expect(skipped.attrs.overall).toBe(5);
    expect(rateStep(fresh('c'), 3, false, [], null, []).positions).toBeUndefined();
  });

  it("in a synced group the tap is the organizer's vote, averaged like the edit sheet", () => {
    const p = rateStep({ ...fresh('a'), levelVotes: { [OTHER]: 4 } }, 8, false, [], ME, []);
    expect(p.levelVotes).toEqual({ [OTHER]: 4, [ME]: 8 });
    expect(p.attrs.overall).toBe(6);
    // Players allowed to rate count too (v10), from MIN_RATERS voters (v18).
    expect(rateStep(fresh('b'), 9, false, [], ME, [{ playerId: 'b', rater: OTHER, level: 5 }]).attrs.overall).toBe(9);
    const P2 = '00000000-0000-4000-8000-0000000000c2';
    expect(rateStep(fresh('b'), 9, false, [], ME, [{ playerId: 'b', rater: OTHER, level: 5 }, { playerId: 'b', rater: P2, level: 4 }]).attrs.overall).toBe(6);
  });
});

describe('going back in the quick rating (v42)', () => {
  it('"חזרה" steps back over deleted players; none before the first', () => {
    const roster = [fresh('a'), fresh('c'), fresh('d')];
    const r = { ids: ['a', 'b', 'c', 'd'], at: 2 };
    expect(prevStep(r, roster).at).toBe(0); // 'b' is gone
    const first = startRound(['a', 'c']);
    expect(prevStep(first, roster)).toBe(first);
    // back then forward lands on the same next player — nobody doubled or lost
    expect(nextStep(prevStep({ ids: ['a', 'c', 'd'], at: 2 }, roster), roster).at).toBe(2);
  });
  it('a step opens with what was saved: level, keeper, positions, cards (my vote in a synced group)', () => {
    const rated = rateStep({ ...fresh('a'), cards: ['beast'] }, 8.5, true, ['def'], null, []);
    expect(stepStart(rated, null)).toEqual({ level: 8.5, gk: true, positions: ['def'], cards: ['beast'] });
    expect(stepStart(fresh('b'), null)).toEqual({ level: 5, gk: false, positions: [], cards: [] });
    const synced = rateStep({ ...fresh('c'), levelVotes: { [OTHER]: 4 } }, 8, false, [], ME, []);
    expect(stepStart(synced, ME).level).toBe(8);
    expect(stepStart(synced, null).level).toBe(6);
  });
  it('re-rating after going back replaces, not adds: cards can be cleared', () => {
    const rated = rateStep({ ...fresh('a'), cards: ['beast'] }, 8, false, ['att'], null, []);
    const again = rateStep({ ...rated, cards: [] }, 6, false, [], null, []);
    expect(again.cards).toEqual([]);
    expect(again.attrs).toEqual(applyCards(6, []));
    expect(again.positions).toBeUndefined();
  });
});

describe('half levels (v40)', () => {
  it('applyCards keeps the half; card attributes land on halves', () => {
    expect(applyCards(8.5, []).overall).toBe(8.5);
    const a = applyCards(8.5, ['beast']);
    expect([a.overall, a.defense, a.stamina, a.dribbling]).toEqual([8.5, 10, 10, 7.5]);
    expect(Object.values(applyCards(7, ['beast'])).every(Number.isInteger)).toBe(true); // whole levels as before
  });
  it('a stored or backed-up player keeps 8.5; anything else snaps to the nearest half', () => {
    expect(sanitizePlayer({ id: 'x', name: 'X', attrs: applyCards(8.5, []) })?.attrs.overall).toBe(8.5);
    expect(sanitizePlayer({ id: 'x', name: 'X', attrs: { overall: 8.3 } })?.attrs.overall).toBe(8.5);
    expect(sanitizePlayer({ id: 'x', name: 'X', attrs: { overall: 6.2 } })?.attrs.overall).toBe(6);
    const b = parseBackup(JSON.parse(JSON.stringify(makeBackup([fresh('a'), { ...fresh('b'), attrs: applyCards(3.5, []) }], { together: [], apart: [] }, INITIAL_STATE.settings))));
    expect(b?.players.map((p) => p.attrs.overall)).toEqual([5, 3.5]);
  });
  it('a pasted list reads "אבי 8.5" and "דני, 7.5, שוער"', () => {
    const r = parseRoster('אבי 8.5\nדני, 7.5, שוער\nיוסי 9');
    expect(r.players.map((p) => [p.name, p.attrs.overall])).toEqual([
      ['אבי', 8.5],
      ['דני', 7.5],
      ['יוסי', 9],
    ]);
    expect(r.leveled).toHaveLength(3);
  });
  it('the quick rating saves 8.5: logged out the level, synced the vote (and the level follows)', () => {
    expect(rateStep(fresh('a'), 8.5, false, [], null, []).attrs.overall).toBe(8.5);
    const synced = rateStep(fresh('a'), 8.5, false, [], ME, []);
    expect(synced.levelVotes).toEqual({ [ME]: 8.5 });
    expect(synced.attrs.overall).toBe(8.5);
    const two = rateStep({ ...fresh('a'), levelVotes: { [OTHER]: 6 } }, 8.5, false, [], ME, []);
    expect(two.attrs.overall).toBe(7.5); // (6 + 8.5) / 2 = 7.25 → 7.5
  });
  it('the card score (70–99) takes halves', () => {
    expect([cardScore(1), cardScore(8.5), cardScore(10)]).toEqual([70, 94, 99]);
  });
});
