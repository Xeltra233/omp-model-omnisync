import type { ExtensionAPI, ExtensionContext } from "@oh-my-pi/pi-coding-agent";
import { formatModelStringWithRouting, resolveExactModelIdentity } from "@oh-my-pi/pi-coding-agent/config/model-resolver";
import { openSelectionChannel } from "./sync-channel";
import { shouldApplyToRole } from "./sync-policy";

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
    const changes = openSelectionChannel(pi.pi.getAgentDir(), shouldReplayLatest(event, history));
    let cursor = history.getLeafId();
    let applying = false;
    let closed = false;
    let warnedRevision: number | undefined;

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

      // setModel writes the default role. Never let a broadcast replace a
      // session that is currently using a named role such as slow or smol.
      const currentRole = lastChange(history, null)?.role;
      if (!shouldApplyToRole(currentRole)) return;

      // Leave the revision unread while streaming or on a named role, so only
      // the newest selection wins when this session can safely apply it.
      if (!ctx.isIdle()) return;
      const selection = changes.receive();
      if (!selection) return;
      const { revision, model: selector } = selection;
      const active = ctx.models.current();
      if (active && formatModelStringWithRouting(active) === selector) {
        changes.acknowledge(revision);
        return;
      }
      const target = resolveExactModelIdentity(selector, ctx.modelRegistry);
      if (!target) {
        if (warnedRevision !== revision) {
          warn(`当前会话找不到可用模型 ${selector}，未切换；模型目录更新后会重试。`);
          warnedRevision = revision;
        }
        return;
      }

      applying = true;
      try {
        if (await pi.setModel(target)) changes.acknowledge(revision);
        else if (!closed && warnedRevision !== revision) {
          warn(`当前会话无法使用 ${selector}；会保留原模型并重试。`);
          warnedRevision = revision;
        }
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
