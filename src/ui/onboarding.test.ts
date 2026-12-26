import { describe, expect, it } from 'vitest';
import { availableSteps, holeBox, NEW_GROUP_MS, ORG_STEPS, PLAYER_STEPS, placeNote, shouldInviteCard, shouldRunPlayerTour, type CardInviteContext } from './onboarding';

describe('shouldRunPlayerTour', () => {
  const p = { seen: false, matchOn: false, groupAge: 60_000 };
  it('a player in a group he just got, once', () => {
    expect(shouldRunPlayerTour(p)).toBe(true);
    expect(shouldRunPlayerTour({ ...p, seen: true })).toBe(false);
  });
  it('not an old group, never during a match', () => {
    expect(shouldRunPlayerTour({ ...p, groupAge: NEW_GROUP_MS + 1 })).toBe(false);
    expect(shouldRunPlayerTour({ ...p, matchOn: true })).toBe(false);
  });
});

describe('shouldInviteCard', () => {
  const c: CardInviteContext = { synced: true, playerId: 'p1', hasPhoto: false, answered: false, tourSession: false, matchOn: false };
  it('a claimed player without a photo in a cloud group', () => {
    expect(shouldInviteCard(c)).toBe(true);
  });
  it.each<[string, Partial<CardInviteContext>]>([
    ['local group', { synced: false }],
    ['no claim', { playerId: null }],
    ['claim unknown', { playerId: undefined }],
    ['has a photo', { hasPhoto: true }],
    ['answered before', { answered: true }],
    ['tour in this session', { tourSession: true }],
    ['match running', { matchOn: true }],
  ])('not when: %s', (_, x) => {
    expect(shouldInviteCard({ ...c, ...x })).toBe(false);
  });
});

describe('steps', () => {
  it('the organizer tour walks home → teams → match → home', () => {
    expect(ORG_STEPS.map((s) => s.route)).toEqual(['home', 'home', 'teams', 'match', 'home']);
    expect(ORG_STEPS[ORG_STEPS.length - 1].sel).toContain('[data-tour="players"]');
  });
  it('keeps only the steps on the page, in order', () => {
    const on = new Set(['[data-tour="tonight"]', '[data-tour="me"]']);
    expect(availableSteps(PLAYER_STEPS, (s) => on.has(s)).map((s) => s.sel![0])).toEqual(['[data-tour="tonight"]', '[data-tour="me"]']);
    expect(availableSteps([{ route: 'home', text: 'x' }], () => false)).toHaveLength(1);
  });
  it('player: one "run it from your phone" step, whichever control is there, and never a level', () => {
    const run = PLAYER_STEPS.filter((s) => s.text.startsWith('גם אתה יכול לנהל'));
    expect(run).toHaveLength(2);
    const noEvening = new Set(['[data-tour="tonight"]', '[data-tour="tonight"] .empty .btn-primary', '[data-tour="me"]']);
    expect(availableSteps(PLAYER_STEPS, (s) => noEvening.has(s)).filter((s) => run.includes(s))).toHaveLength(1);
    expect(PLAYER_STEPS.find((s) => s.sel?.[0] === '[data-tour="cards"]')!.text).toContain('מעצבים');
    for (const s of PLAYER_STEPS) expect(s.text).not.toMatch(/רמה|רמות/);
  });
  it('short notes: at most two lines', () => {
    for (const s of [...ORG_STEPS, ...PLAYER_STEPS]) {
      const lines = s.text.split('\n');
      expect(lines.length).toBeLessThanOrEqual(2);
      for (const l of lines) expect(l.length).toBeLessThanOrEqual(24);
    }
  });
});

describe('placement', () => {
  it('the hole wraps every target, stays on screen and at most 55% high', () => {
    const b = holeBox(
      [
        { top: 100, left: 20, width: 50, height: 40 },
        { top: 300, left: 200, width: 100, height: 60 },
      ],
      360,
      800,
    )!;
    expect(b).toEqual({ x: 12, y: 92, w: 296, h: 276 });
    const tall = holeBox([{ top: -50, left: -10, width: 500, height: 2000 }], 360, 800)!;
    expect(tall.y).toBeGreaterThanOrEqual(0);
    expect(tall.x + tall.w).toBeLessThanOrEqual(360);
    expect(tall.h).toBeLessThanOrEqual(800 * 0.55);
    expect(holeBox([], 360, 800)).toBeNull();
  });
  it('the note goes on the roomier side with an arrow, and stays on a small phone', () => {
    const top = placeNote({ x: 300, y: 10, w: 44, h: 44 }, 360, 640, 150);
    expect(top.top).toBeGreaterThan(54);
    expect(top.arrow).toMatch(/^M /);
    const bottom = placeNote({ x: 20, y: 520, w: 320, h: 70 }, 360, 640, 150);
    expect(bottom.top + 150).toBeLessThan(520);
    expect(bottom.arrow).toMatch(/^M /);
    // A hole that fills the screen: the note sits on it, kept inside, no arrow.
    const full = placeNote({ x: 10, y: 20, w: 340, h: 600 }, 360, 640, 150);
    expect(full.top).toBeGreaterThanOrEqual(10);
    expect(full.top + 150).toBeLessThanOrEqual(630);
    expect(full.arrow).toBeNull();
  });
  it('no target: a note in the middle', () => {
    expect(placeNote(null, 360, 640, 140)).toEqual({ top: 250, arrow: null });
  });
});
