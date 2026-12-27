// A re-split while a game is on (v46). Owner: a running game must not be reshuffled silently —
// say there's a game (with its score), and lead to the match screen to end it there (the score is
// kept as a finished game and the result shows); only then can the teams change.
import { score } from '../match/match';
import { teamLook } from '../state/model';
import { useStore } from '../state/store';
import { useUi } from './App';
import { Sheet } from './components';

let endRequestedAt = 0;

/** The match screen opened right after this runs its "סיום משחק" flow at once. */
export function requestEndMatch(): void {
  endRequestedAt = Date.now();
}

/** Called by the match screen as it opens: true once per request, and only right after it (never a stale one). */
export function takeEndRequest(): boolean {
  const fresh = Date.now() - endRequestedAt < 2000;
  endRequestedAt = 0;
  return fresh;
}

/** "קודם מסיימים את המשחק": the score on the pitch, "לסיום המשחק" (to the match screen, ending it) or "ביטול". */
export function GameOnSheet({ onClose }: { onClose: () => void }) {
  const { state } = useStore();
  const { go } = useUi();
  const m = state.match;
  if (!m) return null;
  const goals = score(m);
  return (
    <Sheet title="קודם מסיימים את המשחק" onClose={onClose}>
      <div className="game-on" role="group" aria-label="המשחק עכשיו">
        {m.onPitch.map((t, side) => {
          const look = teamLook(state.settings, t);
          return (
            <div key={t} className="game-on-side" style={{ '--team': look.color } as React.CSSProperties}>
              <span className="game-on-name">
                <span className="dot" aria-hidden="true" /> {look.name}
              </span>
              <span className="game-on-goals">{goals[side]}</span>
            </div>
          );
        })}
      </div>
      <div className="stack">
        <button
          type="button"
          className="btn btn-primary btn-block"
          onClick={() => {
            onClose();
            requestEndMatch();
            go('match');
          }}
        >
          לסיום המשחק
        </button>
        <button type="button" className="btn btn-quiet btn-block" onClick={onClose}>
          ביטול
        </button>
      </div>
    </Sheet>
  );
}
