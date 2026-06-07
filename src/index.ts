// Shared root metadata for the External Agent adapter.
//
// Imported by all consumers (server module, plugin loader). Keep this file
// dependency-free apart from the re-export of createServerAdapter, which the
// plugin loader resolves from the package root by convention.

export const type = "external";
export const label = "External Agent (bring-your-own-compute)";

// No server-side model: this adapter never runs a model. An empty models list
// keeps supportsModelProfiles off and signals "compute is external".
export const models: { id: string; label: string }[] = [];

export const agentConfigurationDoc = `# external agent configuration

Adapter: external

Cost-safe, bring-your-own-compute adapter. On wake it runs NO model server-side
and records NO server cost. Work is done by an external runner — typically a
local Claude Code embodiment session, or a self-hosted webhook worker.

It declares the authoring capabilities a local adapter has (managed instructions
bundle + skills + local agent JWT) so you can author instructions and skills in
the Paperclip UI and authenticate write-backs as the agent — without ever running
a model on the Paperclip server.

Skills you attach here are NOT materialized by the adapter. The external runner
(the local embodiment session, or your webhook worker) fetches the desired skill
set over the Paperclip API and materializes it itself.

Runner fields (model/effort/maxTurnsPerRun/workspaceStrategy) are honored by the
external runner — the Paperclip server never reads or runs them. They exist so an
external agent matches a local adapter's per-agent model/effort/turn-cap surface
while keeping all compute outside the server.

Core fields:
- mode ("noop" | "webhook" | "bridged", optional): wake behavior. Default "noop".
    - "noop":    return exitCode 0 instantly. The external embodiment session is
                 the only thing that ever does work. Minimal and safest.
    - "webhook": POST a wake notification to \`url\` (http-style body), then
                 return instantly (fire-and-forget). For BYO remote workers.
    - "bridged": POST the wake to \`url\`, then keep the run alive and stream the
                 local session's progress into the run transcript by polling the
                 relay return channel (\`<origin>/progress/:runId\`), returning only
                 when the session POSTs \`<origin>/complete/:runId\`. Makes the
                 server-side run mirror the local work (live indicator + transcript
                 + clean finalize) — still runs NO model server-side.
- url (string, required in webhook/bridged mode): endpoint to notify on wake.
- method (string, optional): webhook HTTP method. Default POST.
- headers (object, optional): webhook request headers (e.g. a shared secret).
- payloadTemplate (object, optional): extra fields merged into the webhook body.
- timeoutMs (number, optional): wake-delivery request timeout in milliseconds.
- claimGraceMs (number, optional, bridged): how long to wait for a local drainer
    to claim the wake (first progress/completion) before returning fire-and-forget
    (webhook-style). No drainer → no hang. Default 12000 (12s).
- bridgedTimeoutMs (number, optional, bridged): once claimed, max SILENCE (no new
    progress) before finalizing benignly; reset on each event so active work stays
    live. Default 600000 (10 min).
- bridgedMaxMs (number, optional, bridged): absolute lifetime cap. Default
    3600000 (1 h).
- pollIntervalMs (number, optional, bridged): relay return-channel poll cadence.
    Default 1500 (1.5s).

Runner fields (read by the external runner, never the Paperclip server):
- model (string, optional): model the external runner should use.
- effort (string, optional): reasoning effort (low|medium|high).
- maxTurnsPerRun (number, optional): turn cap the runner enforces per run.
- workspaceStrategy (object, optional): execution workspace, e.g.
    { "type": "git_worktree" }; realized by the external runner.

Managed fields:
- instructionsFilePath (string): instructions-bundle entry-file pointer. Set by
  the Paperclip instructions editor — do not edit by hand.
`;

// Required by the plugin-loader convention — the loader calls
// createServerAdapter() from the package root export (".").
export { createServerAdapter } from "./server/index.js";
