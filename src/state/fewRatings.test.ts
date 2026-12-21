import { describe, expect, it } from 'vitest';
import { defaultAttrs, type Player } from './model';
import { fewRatings, isUnrated } from './fewRatings';

const p = (id: string, extra: Partial<Player> = {}): Player => ({ id, name: id, attrs: defaultAttrs(5), canGK: false, cards: [], ...extra });

describe('fewRatings', () => {
  it('a default 5 with nothing set is unrated; any level, vote, card, position or keeper mark is rated', () => {
    expect(isUnrated(p('a'), [])).toBe(true);
    expect(isUnrated(p('a', { attrs: defaultAttrs(7) }), [])).toBe(false);
    expect(isUnrated(p('a', { levelVotes: { u1: 5 } }), [])).toBe(false);
    expect(isUnrated(p('a', { cards: ['playmaker' as never] }), [])).toBe(false);
    expect(isUnrated(p('a', { positions: ['def'] }), [])).toBe(false);
    expect(isUnrated(p('a', { canGK: true }), [])).toBe(false);
    expect(isUnrated(p('a', { attrs: { ...defaultAttrs(5), shooting: 6 } }), [])).toBe(false);
  });

  it('asks when more than half of tonight’s regulars are unrated (guests left out, 4+ regulars)', () => {
    const rated = (id: string) => p(id, { attrs: defaultAttrs(8) });
    expect(fewRatings([p('a'), p('b'), p('c'), rated('d')], [])).toEqual(['a', 'b', 'c']);
    expect(fewRatings([p('a'), p('b'), rated('c'), rated('d')], [])).toBeNull(); // exactly half rated
    expect(fewRatings([p('a'), p('b'), p('c')], [])).toBeNull(); // too few to matter
    expect(fewRatings([p('a'), p('b'), rated('c'), rated('d'), p('g1', { occasional: true }), p('g2', { occasional: true })], [])).toBeNull();
  });
});
