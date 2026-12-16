// Before the app reloads itself for a new version (v39): send what still waits (a debounced live
// write, a pending sync round) for a moment. Everything is already on the phone (localStorage writes
// are synchronous), so this only helps the other phones see it sooner; it never blocks the reload.
type Task = () => Promise<unknown> | unknown;
const tasks = new Set<Task>();

export function onBeforeReload(task: Task): () => void {
  tasks.add(task);
  return () => void tasks.delete(task);
}

export async function flushBeforeReload(ms = 1500): Promise<void> {
  const all = Promise.allSettled(
    [...tasks].map((t) => {
      try {
        return Promise.resolve(t());
      } catch {
        return Promise.resolve();
      }
    }),
  );
  await Promise.race([all, new Promise((r) => setTimeout(r, ms))]);
}
