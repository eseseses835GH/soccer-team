import { describe, expect, it } from 'vitest';
import { addGoal, endMatch, endOnPenalties, kickOff, pauseClock, startSession, undoGoal } from '../match/match';
import { bibLook } from '../state/model';
import { resultText } from './resultText';

const numbered = (t: number) => bibLook(undefined, t);
const rec = (m: ReturnType<typeof startSession>) => m.history[m.history.length - 1];
const comer = (m: ReturnType<typeof startSession>) => {
  const h = rec(m);
  return m.onPitch.find((t) => t !== h.a && t !== h.b) ?? null;
};

describe('result moment text (v46)', () => {
  it('a win with a team waiting: winner, score winner-first, stays, who comes on', () => {
    let m = kickOff(3, 0);
    m = addGoal(addGoal(addGoal(m, 1, 1), 0, 2), 1, 3); // 1:2 for team 2
    const next = endMatch(m, 0, 4);
    expect(resultText(rec(next), comer(next), numbered)).toEqual({ winner: 1, title: 'קבוצה 2 ניצחה', score: '2:1', sub: 'נשארת · נכנסת: קבוצה 3' });
  });
  it('plural bibs agree', () => {
    const red = bibLook('red', 0);
    const m = endMatch(addGoal(kickOff(3, 0), 0, 1), 1, 2);
    const t = resultText(rec(m), comer(m), (x) => (x === 0 ? red : numbered(x)));
    expect(t.title).toBe(`${red.the} ניצחו`);
    expect(t.sub).toBe('נשארים · נכנסת: קבוצה 3');
  });
  it('two teams only: no stay/come line', () => {
    const m = endMatch(addGoal(kickOff(2, 0), 0, 1), 1, 2);
    expect(resultText(rec(m), comer(m), numbered)).toMatchObject({ title: 'קבוצה 1 ניצחה', score: '1:0', sub: '' });
  });
  it('a plain draw: who leaves and who comes on', () => {
    const m = endMatch(addGoal(addGoal(kickOff(3, 0), 0, 1), 1, 2), 0, 3);
    expect(resultText(rec(m), comer(m), numbered)).toEqual({ winner: null, title: 'תיקו', score: '1:1', sub: 'קבוצה 1 יוצאת · נכנסת: קבוצה 3' });
  });
  it('a draw with two teams says just the draw', () => {
    const m = endMatch(kickOff(2, 0), 0, 3);
    expect(resultText(rec(m), comer(m), numbered)).toMatchObject({ title: 'תיקו', score: '0:0', sub: '' });
  });
  it('won on penalties', () => {
    const m = endOnPenalties(addGoal(addGoal(kickOff(3, 0), 0, 1), 1, 2), 1, 3);
    expect(resultText(rec(m), comer(m), numbered)).toEqual({ winner: 1, title: 'קבוצה 2 ניצחה בפנדלים', score: '1:1', sub: 'נשארת · נכנסת: קבוצה 3' });
  });
});

describe('the clock and goals (v46)', () => {
  it('kickOff starts the first match with the clock running', () => {
    const m = kickOff(3, 100);
    expect(m.clock).toEqual({ running: true, startedAt: 100, elapsedMs: 0 });
    expect(m.goals).toEqual([]);
  });
  it('a goal on a clock that never started starts it', () => {
    const m = addGoal(startSession(2), 0, 500);
    expect(m.clock).toEqual({ running: true, startedAt: 500, elapsedMs: 0 });
  });
  it('a goal on a paused clock leaves it paused; a running clock is untouched', () => {
    const paused = pauseClock(kickOff(2, 0), 1000);
    expect(addGoal(paused, 0, 2000).clock).toEqual(paused.clock);
    const run = kickOff(2, 0);
    expect(addGoal(run, 1, 10).clock).toBe(run.clock);
  });
  it('undoing that goal keeps the match on (it can still be ended)', () => {
    const m = undoGoal(addGoal(startSession(2), 0, 500));
    expect(m.clock.running).toBe(true);
  });
  it('the next match after an end waits for its own start', () => {
    const m = endMatch(addGoal(kickOff(3, 0), 0, 1), 1, 2);
    expect(m.clock).toEqual({ running: false, startedAt: null, elapsedMs: 0 });
  });
});
