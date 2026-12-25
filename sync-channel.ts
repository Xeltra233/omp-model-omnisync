import { Database } from "bun:sqlite";
import { join } from "node:path";

// The profile owns one last-value register, not a queue of commands.
export function openSelectionChannel(directory: string, replayLatest = false) {
  const db = new Database(join(directory, "model-omnisync.db"), { create: true });
  try {
    db.run("PRAGMA busy_timeout = 100");
    db.run(`CREATE TABLE IF NOT EXISTS selection (
      slot INTEGER PRIMARY KEY CHECK (slot = 1), revision INTEGER NOT NULL, model TEXT NOT NULL
    )`);
    const read = db.query<{ revision: number; model: string }, [number]>(
      "SELECT revision, model FROM selection WHERE slot = 1 AND revision > ?",
    );
    const write = db.query<{ revision: number }, [string]>(`
      INSERT INTO selection VALUES (1, 1, ?)
      ON CONFLICT(slot) DO UPDATE SET revision = revision + 1, model = excluded.model
      RETURNING revision`);
    let seen = replayLatest ? 0 : (read.get(0)?.revision ?? 0);
    return {
      publish(model: string) {
        seen = write.get(model)!.revision;
      },
      receive() {
        return read.get(seen);
      },
      acknowledge(revision: number) {
        seen = Math.max(seen, revision);
      },
      close: () => db.close(),
    };
  } catch (error) {
    db.close();
    throw error;
  }
}
