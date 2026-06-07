// Declarative config schema for the External Agent adapter.
//
// Lets the Paperclip UI render adapter-specific form fields without shipping
// React — same mechanism the local adapters use (acpx/cursor_cloud). Two field
// groups:
//
//   - "Wake" — how `execute()` behaves on a heartbeat (noop/webhook). These are
//     the only fields the adapter itself reads.
//   - "Runner" — model / effort / max turns / workspace strategy. The adapter
//     NEVER reads or runs these; they exist so the EXTERNAL runner (the
//     run-paperclip embodiment session, which reads them from
//     `GET /api/agents/:id/configuration`) can honor the founder's choice. This
//     is "exact functionality of claude_local/codex_local, but the compute is
//     outside" — hence `models` stays empty (no server-side model advertised)
//     while the model is still selectable as plain config.

import type { AdapterConfigSchema } from "@paperclipai/adapter-utils";

export function getConfigSchema(): AdapterConfigSchema {
  return {
    fields: [
      // --- Wake behavior (read by execute) ---------------------------------
      {
        key: "mode",
        label: "Wake mode",
        type: "select",
        default: "noop",
        group: "Wake",
        options: [
          { value: "noop", label: "No-op (embodiment-only)" },
          { value: "webhook", label: "Webhook (notify a remote runner)" },
          { value: "bridged", label: "Bridged (live run mirrors the local session)" },
        ],
        hint: "noop: wake returns instantly. webhook: POST a wake notification, return instantly (fire-and-forget). bridged: POST the wake then keep the run alive, streaming the local session's progress into the transcript until it completes. None runs a model server-side.",
      },
      {
        key: "url",
        label: "Webhook URL",
        type: "text",
        group: "Wake",
        hint: "Required in webhook mode. Absolute http(s) endpoint notified on wake.",
        meta: { visibleWhen: { key: "mode", values: ["webhook","bridged"] } },
      },
      {
        key: "method",
        label: "Webhook method",
        type: "text",
        default: "POST",
        group: "Wake",
        meta: { visibleWhen: { key: "mode", values: ["webhook","bridged"] } },
      },
      {
        key: "headers",
        label: "Webhook headers (JSON)",
        type: "textarea",
        group: "Wake",
        hint: "JSON object of request headers, e.g. a shared-secret Authorization header.",
        meta: { visibleWhen: { key: "mode", values: ["webhook","bridged"] } },
      },
      {
        key: "payloadTemplate",
        label: "Webhook payload template (JSON)",
        type: "textarea",
        group: "Wake",
        hint: "JSON object merged into the wake body alongside agentId/runId/context.",
        meta: { visibleWhen: { key: "mode", values: ["webhook","bridged"] } },
      },
      {
        key: "timeoutMs",
        label: "Webhook timeout (ms)",
        type: "number",
        default: 0,
        group: "Wake",
        hint: "0 disables the timeout. (In bridged mode this bounds only the wake delivery, not the run.)",
        meta: { visibleWhen: { key: "mode", values: ["webhook","bridged"] } },
      },
      {
        key: "claimGraceMs",
        label: "Bridged claim grace (ms)",
        type: "number",
        default: 12000,
        group: "Wake",
        hint: "How long to wait for a local drainer to claim the wake before returning fire-and-forget (webhook-style). No drainer → no hang. Default 12s.",
        meta: { visibleWhen: { key: "mode", values: ["bridged"] } },
      },
      {
        key: "bridgedTimeoutMs",
        label: "Bridged idle timeout (ms)",
        type: "number",
        default: 600000,
        group: "Wake",
        hint: "Once claimed, max SILENCE (no new progress) before finalizing; reset on each event so active work stays live. Default 10 minutes.",
        meta: { visibleWhen: { key: "mode", values: ["bridged"] } },
      },
      {
        key: "pollIntervalMs",
        label: "Bridged poll interval (ms)",
        type: "number",
        default: 1500,
        group: "Wake",
        hint: "How often the run polls the relay return channel for progress. Default 1.5s.",
        meta: { visibleWhen: { key: "mode", values: ["bridged"] } },
      },

      // --- Runner config (read by the external runner, never the adapter) ---
      {
        key: "model",
        label: "Model",
        type: "text",
        group: "Runner",
        hint: "Honored by the external runner (e.g. the run-paperclip embodiment session). The Paperclip server never runs this model.",
      },
      {
        key: "effort",
        label: "Reasoning effort",
        type: "select",
        group: "Runner",
        options: [
          { value: "low", label: "Low" },
          { value: "medium", label: "Medium" },
          { value: "high", label: "High" },
        ],
        hint: "Applied by the external runner as a behavioral constraint.",
      },
      {
        key: "maxTurnsPerRun",
        label: "Max turns per run",
        type: "number",
        group: "Runner",
        hint: "Turn cap the external runner enforces for one run.",
      },
      {
        key: "workspaceStrategy",
        label: "Workspace strategy (JSON)",
        type: "textarea",
        group: "Runner",
        hint: 'Execution workspace, e.g. {"type":"git_worktree"}. Realized by the external runner.',
      },
    ],
  };
}
