import { loadJSON, saveJSON } from '../state/storage';
import { PENDING_JOIN } from '../sync/SyncProvider';
import { PENDING_ADD } from '../sync/pendingAdd';
import { Sheet } from './components';

/** Per phone: the first-visit "פעם ראשונה בכוחות?" was seen. */
const SEEN_KEY = 'kochot:welcomed';

/** First visit only: an empty roster, never seen, and not arriving through an invite. */
export function shouldWelcome(players: number, hash = location.hash): boolean {
  if (players > 0 || loadJSON<boolean>(SEEN_KEY)) return false;
  // …nor coming back from a login with names waiting to be added (ResumeAdd).
  if (hash.startsWith('#join') || loadJSON<string>(PENDING_JOIN) || loadJSON(PENDING_ADD)) return false;
  return true;
}

export function markWelcomed() {
  saveJSON(SEEN_KEY, true);
}

/** Three steps, two buttons: the tour (v39) or straight to the paste flow. */
export function Welcome({ onStart, onTour, onClose }: { onStart: () => void; onTour: () => void; onClose: () => void }) {
  const done = (fn: () => void) => () => {
    markWelcomed();
    fn();
  };
  return (
    <Sheet title="פעם ראשונה בכוחות? 👋" onClose={done(onClose)} center>
      <ol className="welcome-steps">
        <li>
          <strong>מדביקים את השמות</strong> ונותנים לכל אחד רמה מ־1 עד 10.
        </li>
        <li>
          <strong>בכל ערב מסמנים מי הגיע.</strong>
        </li>
        <li>
          <strong>לוחצים ״עושים כוחות״</strong> ומקבלים קבוצות שוות, עם טיימר ו״מנצחת נשארת״.
        </li>
      </ol>
      <div className="row-2">
        <button type="button" className="btn btn-primary" onClick={done(onTour)}>
          סיור קצר
        </button>
        <button type="button" className="btn btn-quiet" onClick={done(onStart)}>
          בואו נתחיל
        </button>
      </div>
    </Sheet>
  );
}
