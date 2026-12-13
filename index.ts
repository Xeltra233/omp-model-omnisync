import { Database } from "bun:sqlite";
import { join } from "node:path";
import type { ExtensionAPI, ExtensionContext } from "@oh-my-pi/pi-coding-agent";
import { formatModelStringWithRouting, resolveExactModelIdentity } from "@oh-my-pi/pi-coding-agent/config/model-resolver";

const POLL_MS = 350;

type History = ExtensionContext["sessionManager"];

// Read only the newly appended part of the active branch. A restore is not a selection.
function lastChange(history: History, previous: string | null) {
  let change;
  let id = history.getLeafId();
  while (id !== previous) {
    if (id === null) return;
    const entry = history.getEntry(id);
    if (!entry) return;
    if (!change && entry.type === "model_change") change = entry;
    id = entry.parentId;
  }
  return change;
}
function shouldReplayLatest(event: unknown, history: History): boolean {
  if (typeof event !== "object" || event === null || !("type" in event)) return false;
  if (event.type === "session_switch") return "reason" in event && event.reason === "resume";
  if (event.type !== "session_start") return false;

  let id = history.getLeafId();
  while (id !== null) {
    const entry = history.getEntry(id);
    if (!entry) return false;
    if (entry.type === "message") return true;
    id = entry.parentId;
  }
  return false;
}

// The profile owns one last-value register, not a queue of commands. SQLite orders
// competing writes; only a resumed transcript replays the latest selection.
function channel(directory: string, replayLatest = false) {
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
        const next = read.get(seen);
        if (!next) return;
        seen = next.revision;
        return next.model;
      },
      close: () => db.close(),
    };
  } catch (error) {
    db.close();
    throw error;
  }
}

// OMP hot-reloads modelRoles, retry.fallbackChains and task.agentModelOverrides.
// Only a live session's active model needs an explicit, non-persisting switch.
export default function omnisync(pi: ExtensionAPI) {
  let stop: (() => void) | undefined;

  function start(event: unknown, ctx: ExtensionContext) {
    stop?.();
    stop = undefined;
    if (ctx.agent.kind !== "main" || (ctx.mode !== "tui" && ctx.mode !== "rpc")) return;

    const history = ctx.sessionManager;
    const session = history.getSessionId();
    const changes = channel(pi.pi.getAgentDir(), shouldReplayLatest(event, history));
    let cursor = history.getLeafId();
    let applying = false;
    let closed = false;

    function warn(message: string) {
      if (ctx.hasUI) ctx.ui.notify(`OmniSync: ${message}`, "warning");
      else pi.logger.warn(`OmniSync: ${message}`);
    }

    const timer = ctx.setInterval(async () => {
      if (closed || applying || history.getSessionId() !== session) return;
      const leaf = history.getLeafId();
      if (cursor !== leaf) {
        const change = lastChange(history, cursor);
        cursor = leaf;
        // /switch, prewalk, context promotion and retry hops are local, even
        // when the retry records the original configured role.
        if (change?.role === "default" && !change.resolvedModelIsFallback && !change.fallback) {
          const active = ctx.models.current();
          if (active && formatModelStringWithRouting(active) === change.model) {
            changes.publish(change.model);
            return;
          }
        }
      }

      // Leave the revision unread while streaming, so only the newest selection wins.
      if (!ctx.isIdle()) return;
      const selector = changes.receive();
      if (!selector) return;
      const active = ctx.models.current();
      if (active && formatModelStringWithRouting(active) === selector) return;
      const target = resolveExactModelIdentity(selector, ctx.modelRegistry);
      if (!target) return warn(`当前会话找不到可用模型 ${selector}，未切换。`);

      applying = true;
      try {
        if (!(await pi.setModel(target)) && !closed) warn(`当前会话无法使用 ${selector}。`);
      } finally {
        applying = false;
        // setModel appends its own default-role entry. Consume that echo, but
        // leave a concurrent, different user selection for the next poll.
        if (!closed && history.getSessionId() === session && lastChange(history, cursor)?.model === selector) {
          cursor = history.getLeafId();
        }
      }
    }, POLL_MS);

    stop = () => {
      closed = true;
      ctx.clearTimer(timer);
      changes.close();
    };
  }

  pi.on("session_start", start);
  pi.on("session_switch", start);
  pi.on("session_branch", start);
  pi.on("session_tree", start);
  pi.on("session_clear", start);
  pi.on("session_shutdown", () => {
    stop?.();
    stop = undefined;
  });
}
