import type {
  AdapterExecutionContext,
  AdapterExecutionResult,
} from "@paperclipai/adapter-utils";
import { asString, asNumber, parseObject } from "@paperclipai/adapter-utils/server-utils";

/**
 * Cost-safe wake executor.
 *
 * INVARIANT: this function NEVER runs a model and returns NO `usage`/`costUsd`,
 * so the heartbeat records no server cost. Three modes, selected by `config.mode`:
 *
 *   - "noop" (default): return exitCode 0 immediately. The external embodiment
 *     session is the only thing that ever does work.
 *   - "webhook": POST a wake notification (http-style body) to `config.url`,
 *     then return instantly (fire-and-forget). A self-hosted runner receives the
 *     ping and pulls the bundle + task context over the Paperclip API.
 *   - "bridged": POST the wake to `config.url`, then STAY ALIVE and stream the
 *     local session's progress into the run transcript (`ctx.onLog`) by polling
 *     the relay return channel (`<origin>/progress/:runId`), returning only when
 *     the local session signals `POST /complete/:runId`. This makes the
 *     server-side run mirror the local work — the claude_local-equivalent
 *     experience (live "on a run" indicator + streamed transcript + clean
 *     finalize, no instant-block) — WITHOUT ever running a model server-side.
 *     GRACEFUL DEGRADATION: bridged only commits to holding the run open if a
 *     local drainer "claims" the wake (first progress/completion) within
 *     `claimGraceMs`. No drainer (idle/unmonitored company) → it returns
 *     fire-and-forget exactly like webhook, so it NEVER hangs. Once claimed, an
 *     idle timeout (`bridgedTimeoutMs` of silence, reset on each event) and an
 *     absolute cap (`bridgedMaxMs`) bound the lifetime; both finalize benignly
 *     (empty_response, never a hard failure). This is what makes bridged safe to
 *     use as the default cost-safe mode.
 *
 * SUMMARY INVARIANT (noop/webhook): the result `summary` MUST be empty. The
 * server posts a non-empty run summary as an issue comment
 * (heartbeat-run-summary.ts) — clutter that also leaks the relay URL — AND the
 * run-liveness classifier (run-liveness.ts) counts any non-empty summary as
 * "useful output", flipping a wake-only run from the benign `empty_response`
 * state to `needs_followup` (the stale-disposition warning + corrective handoff).
 * A fire-and-forget wake produced NO real output, so it reports none. (Bridged
 * mode DID do real work and the issue is disposed by the time it returns, so it
 * may carry a real summary from the completion signal.)
 */
export async function execute(
  ctx: AdapterExecutionContext,
): Promise<AdapterExecutionResult> {
  const { config, runId, agent, context, onLog } = ctx;

  const mode = asString(config.mode, "noop").trim().toLowerCase();

  // Pure no-op wake — the safest, minimal mode (embodiment-only companies).
  // No summary (see INVARIANT above): keeps the issue free of wake-noise comments
  // and classifies the run as `empty_response`, not `needs_followup`.
  if (mode === "noop" || (mode !== "webhook" && mode !== "bridged")) {
    return { exitCode: 0, signal: null, timedOut: false };
  }

  // Both webhook and bridged deliver the wake first.
  const url = asString(config.url, "");
  if (!url) throw new Error(`external adapter (${mode} mode) missing url`);
  const method = asString(config.method, "POST");
  const headers = parseObject(config.headers) as Record<string, string>;
  const payloadTemplate = parseObject(config.payloadTemplate);
  // Mirror the http adapter body shape so existing webhook workers are reusable.
  const body = { ...payloadTemplate, agentId: agent.id, runId, context };

  if (mode === "bridged") {
    return executeBridged({ url, method, headers, body, config, runId, onLog });
  }

  // --- webhook (fire-and-forget) -------------------------------------------
  const timeoutMs = asNumber(config.timeoutMs, 0);
  const controller = new AbortController();
  const timer = timeoutMs > 0 ? setTimeout(() => controller.abort(), timeoutMs) : null;
  try {
    const res = await fetch(url, {
      method,
      headers: { "content-type": "application/json", ...headers },
      body: JSON.stringify(body),
      ...(timer ? { signal: controller.signal } : {}),
    });
    if (!res.ok) throw new Error(`external webhook failed with status ${res.status}`);
    // No summary (see SUMMARY INVARIANT) — the webhook was delivered; the run
    // produced no real output, so it reports none.
    return { exitCode: 0, signal: null, timedOut: false };
  } catch (err) {
    if (timer && err instanceof Error && err.name === "AbortError") {
      return {
        exitCode: null,
        signal: null,
        timedOut: true,
        errorMessage: `external webhook ${method} ${url} timed out after ${timeoutMs}ms`,
        errorCode: "timeout",
      };
    }
    throw err;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/**
 * Bridged wake: deliver the wake, then keep the run alive and stream the local
 * session's progress (relay return channel) into the transcript via onLog,
 * finalizing only when the local session POSTs /complete. Still runs no model.
 */
async function executeBridged(args: {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: Record<string, unknown>;
  config: Record<string, unknown>;
  runId: string;
  onLog: AdapterExecutionContext["onLog"];
}): Promise<AdapterExecutionResult> {
  const { url, method, headers, body, config, runId, onLog } = args;

  // The relay return channel lives on the same origin as the wake URL.
  const origin = new URL(url).origin;
  const pollIntervalMs = Math.max(250, asNumber(config.pollIntervalMs, 1500));
  const deliverTimeoutMs = Math.max(1000, asNumber(config.timeoutMs, 5000));
  // Claim grace: how long to wait for a local drainer to "claim" this wake (its
  // first progress event, or a completion) before giving up and returning
  // fire-and-forget. This is what makes bridged SAFE when idle/unmonitored — no
  // drainer → no hang, it degrades to plain webhook behavior.
  const claimGraceMs = Math.max(1000, asNumber(config.claimGraceMs, 12_000));
  // Idle timeout: once claimed, how long to tolerate SILENCE (no new progress)
  // before finalizing. Reset on every event, so a continuously-streaming local
  // session keeps the run alive as long as it is actually working (like
  // claude_local). An absolute cap backstops a runaway streamer.
  const idleTimeoutMs = Math.max(5_000, asNumber(config.bridgedTimeoutMs, 600_000));
  const absoluteCapMs = Math.max(idleTimeoutMs, asNumber(config.bridgedMaxMs, 3_600_000));

  // 1. Deliver the wake (forward channel).
  const dc = new AbortController();
  const dt = setTimeout(() => dc.abort(), deliverTimeoutMs);
  try {
    const res = await fetch(url, {
      method,
      headers: { "content-type": "application/json", ...headers },
      body: JSON.stringify(body),
      signal: dc.signal,
    });
    if (!res.ok) throw new Error(`external bridged wake failed with status ${res.status}`);
  } catch (err) {
    return {
      exitCode: null,
      signal: null,
      timedOut: false,
      errorMessage: `external bridged wake ${method} ${url} failed: ${err instanceof Error ? err.message : String(err)}`,
      errorCode: "wake_delivery_failed",
    };
  } finally {
    clearTimeout(dt);
  }

  await onLog("stdout", `[external] wake delivered; awaiting local session for run ${runId}…\n`);

  // Benign fire-and-forget result — identical shape to webhook mode (empty
  // summary → run classifies as empty_response, NOT a failure). Used when no
  // drainer claims the wake, and when a claimed run later goes silent.
  const fireAndForget = (): AdapterExecutionResult => ({ exitCode: 0, signal: null, timedOut: false });

  const progressUrl = `${origin}/progress/${encodeURIComponent(runId)}`;
  const startedAt = Date.now();
  let after = 0;
  let claimed = false;
  let lastActivity = Date.now();
  let transientErrors = 0;

  while (true) {
    // Bound the total lifetime; idle-out an un/under-active run.
    const now = Date.now();
    if (now - startedAt > absoluteCapMs) {
      await onLog("stderr", `[external] absolute cap ${absoluteCapMs}ms reached; finalizing.\n`);
      return fireAndForget();
    }
    if (!claimed && now - startedAt > claimGraceMs) {
      // No drainer claimed this wake in time → return like a plain webhook.
      await onLog("stdout", `[external] no local session claimed this wake within ${claimGraceMs}ms; returning (webhook-style, no model).\n`);
      return fireAndForget();
    }
    if (claimed && now - lastActivity > idleTimeoutMs) {
      await onLog("stderr", `[external] local session went silent for ${idleTimeoutMs}ms; finalizing.\n`);
      return fireAndForget();
    }

    try {
      const res = await fetch(`${progressUrl}?after=${after}`, { headers: { ...headers } });
      if (!res.ok) throw new Error(`progress poll status ${res.status}`);
      const data = (await res.json()) as {
        events?: Array<{ seq: number; chunk: string }>;
        done?: boolean;
        result?: Record<string, unknown> | null;
      };
      transientErrors = 0;
      const events = data.events ?? [];
      if (events.length > 0 || data.done) {
        if (!claimed) {
          claimed = true;
          await onLog("stdout", `[external] local session claimed run ${runId}; streaming progress.\n`);
        }
        lastActivity = Date.now();
      }
      for (const ev of events) {
        if (ev.chunk) await onLog("stdout", ev.chunk.endsWith("\n") ? ev.chunk : ev.chunk + "\n");
        if (typeof ev.seq === "number" && ev.seq > after) after = ev.seq;
      }
      if (data.done) {
        const result = data.result ?? {};
        const exitCode = typeof result.exitCode === "number" ? result.exitCode : 0;
        const summary = typeof result.summary === "string" && result.summary.trim().length > 0
          ? result.summary
          : undefined;
        await onLog("stdout", `[external] local session complete (exit ${exitCode}).\n`);
        return {
          exitCode,
          signal: null,
          timedOut: false,
          ...(summary ? { summary } : {}),
          resultJson: { ...result, bridged: true },
        };
      }
    } catch (err) {
      // Tolerate transient relay blips; only give up if they persist.
      transientErrors += 1;
      if (transientErrors >= 10) {
        await onLog("stderr", `[external] lost the relay return channel at ${origin}; finalizing.\n`);
        return fireAndForget();
      }
    }
    await sleep(pollIntervalMs);
  }
}
