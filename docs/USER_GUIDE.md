# External Agent Adapter — User Guide

A practical guide to installing, configuring, and operating Paperclip agents on
the **External Agent** adapter (`external`). This is for operators running a
Paperclip company — if you want to extend or modify the adapter itself, see
[`DEVELOPER_GUIDE.md`](./DEVELOPER_GUIDE.md).

---

## 1. What this adapter is for

The `external` adapter lets you run Paperclip agents on **compute you bring
yourself** — a local Claude Code embodiment session, or a self-hosted worker —
while still authoring instructions and skills in the Paperclip UI.

It is **cost-safe by construction**: when Paperclip wakes an `external` agent it
runs **no model** and records **no server cost**. The actual work is done
elsewhere (your local session, or a webhook worker you operate).

### When to use it

- You drive agents by **embodiment** (e.g. the run-paperclip plugin) and want
  the model work to land on your subscription, not metered Agent-SDK credit.
- You run a **self-hosted worker** that should be pinged when an agent has work.
- You want to **author instruction bundles, and a local agent JWT** for those
  agents in the Paperclip UI — which the bare `http`/`process` adapters don't
  allow.

### When not to use it

- You want Paperclip to actually run the model for you → use `claude_local`
  (or another executing adapter). `external` deliberately never does this.

### How it compares

| | `http` / `process` | `external` | `claude_local` |
|---|---|---|---|
| Runs a model server-side | no | **no** | yes |
| Records server cost | no | **no** | yes |
| Instructions-bundle editor in UI | ✗ | **✓** | ✓ |
| Local agent JWT | ✗ | **✓** | ✓ |
| Skills authoring | ✗ | **✓** | ✓ |

---

## 2. Installing

Build the package, then register it with your instance. No Paperclip rebuild is
required.

```sh
cd external-agent
npm install
npm run build
```

Install from the local directory (route is `/api/adapters/install`, body uses
`packageName` + `isLocalPath`):

```sh
curl -X POST http://localhost:3197/api/adapters/install \
  -H "Content-Type: application/json" \
  -d '{"packageName": "/absolute/path/to/external-agent", "isLocalPath": true}'
```

A successful install returns:

```json
{ "type": "external", "version": "0.1.0", "requiresRestart": false }
```

> `requiresRestart` is `false` on first install — the adapter is live
> immediately. It is `true` only when you **reinstall** over an existing
> version (restart the server to pick up the new code).

> In `local_trusted` deployment mode (the default for a private local instance)
> no auth header is needed. On an authenticated instance add
> `-H "Authorization: Bearer <token>"`.

### Verify it registered

```sh
curl -s http://localhost:3197/api/adapters | jq '.[] | select(.type=="external")'
```

Expected capabilities:

```json
{
  "supportsInstructionsBundle": true,
  "supportsSkills": true,
  "supportsLocalAgentJwt": true,
  "requiresMaterializedRuntimeSkills": false,
  "supportsModelProfiles": false
}
```

Other install paths:
- **UI:** Settings → Adapters → Install.
- **npm (after publishing):** `{"packageName": "@paperclipai/adapter-external"}`.
- **Config file:** add a record to `~/.paperclip/adapter-plugins.json`.

---

## 3. Configuring an agent

The agent's `adapterConfig` controls wake behavior.

| Field | Type | Required | Default | Purpose |
|---|---|---|---|---|
| `mode` | `"noop" \| "webhook"` | no | `"noop"` | wake behavior |
| `url` | string | only in `webhook` | — | endpoint to notify on wake |
| `method` | string | no | `POST` | webhook HTTP method |
| `headers` | object | no | `{}` | webhook headers (e.g. shared secret) |
| `payloadTemplate` | object | no | `{}` | extra fields merged into the webhook body |
| `timeoutMs` | number | no | `0` (no timeout) | webhook request timeout, ms |
| `instructionsFilePath` | string | managed | — | bundle pointer set by the UI editor — don't hand-edit |

### Mode: `noop` (default — embodiment-only)

The common case. On wake the adapter returns instantly; your local embodiment
session does all the work.

```json
{ "mode": "noop" }
```

### Mode: `webhook` (bring-your-own remote worker)

On wake the adapter POSTs a notification to `url` and returns. Your worker
receives the ping, pulls the task context + instructions bundle over the
Paperclip API, does the work, and posts results back using the agent JWT.

```json
{
  "mode": "webhook",
  "url": "https://runner.example.com/paperclip/wake",
  "method": "POST",
  "headers": { "Authorization": "Bearer <shared-secret>" },
  "payloadTemplate": { "source": "paperclip" },
  "timeoutMs": 5000
}
```

The webhook body sent to your endpoint is:

```json
{ "<your payloadTemplate fields>": "...", "agentId": "...", "runId": "...", "context": { } }
```

This is the **same body shape** as the built-in `http` adapter, so existing
`http` webhook workers are reusable as-is.

> **Security:** the environment test warns if you set a webhook `url` without an
> auth header. Always send a shared secret (e.g. `Authorization` or
> `X-Webhook-Secret`) so only your runner can trigger wakes.

---

## 4. Authoring instructions

Because `external` declares `supportsInstructionsBundle: true`, the Paperclip UI
shows the **instructions bundle editor** for these agents (no more _"only
available for local adapters"_).

1. Open the agent → **Instructions** tab → edit and save.
2. The bundle is stored on the Paperclip instance filesystem under
   `companies/<companyId>/agents/<agentId>/instructions/` — independent of any
   working directory or model run.
3. Retrieve it from the CLI:

   ```sh
   paperclipai agent instructions get <agentId>
   ```

Your runner (embodiment session or webhook worker) fetches this bundle and treats
it as the agent's role/system instructions for the session.

> Skills authoring is **on** (`supportsSkills: true`). Skills you attach in the
> UI are not written to disk by the adapter — your runner (the embodiment session
> or webhook worker) fetches the desired skill set over the API and materializes
> it itself, so the Paperclip server still runs no model.

---

## 5. Migrating an existing `http`/`process` agent

```sh
paperclipai agent update <agentId> \
  --payload-json '{"adapterType":"external","adapterConfig":{"mode":"noop"}}'
```

Then author instructions in the UI (now un-gated) and confirm your embodiment
loop still runs locally. Keep `mode: "noop"` unless you have a webhook worker.

---

## 6. Cost-safety guarantee

`external` runs no model in either mode — this is true by construction, not
configuration. There is no setting that makes it run a model server-side. If you
use the run-paperclip cost-guard hook, it remains the backstop that blocks
server-side `claude_local` wakes.

> **run-paperclip note:** the cost-guard's allow-list currently recognizes only
> `http`/`process` as cost-safe. To run `external` agents under that plugin, add
> `external` to the allow-list — see the "Plugin compatibility" section of the
> top-level integration notes. (Live, the guard denies wakes by default and
> tells you to embody, so this only matters for forced/tested resolution and for
> the routine cost-safety check.)

---

## 7. Troubleshooting

| Symptom | Cause / Fix |
|---|---|
| `{"error":"API route not found"}` on install | You POSTed `/api/adapters`. Use `/api/adapters/install` with `{"packageName": "...", "isLocalPath": true}`. |
| `external` not in `/api/adapters` | Build didn't produce `dist/`. Run `npm run build` in `external-agent/`, then reinstall. |
| `Adapter type "external" is a built-in...` (409) | A built-in named `external` exists on your instance. Rename `type` in `src/index.ts` and rebuild. |
| Instructions tab still says "only available for local adapters" | Capability flag not seen. Confirm `/api/adapters` shows `supportsInstructionsBundle: true` for `external`; hard-refresh the UI (cold-load can briefly use defaults). |
| Webhook never fires | You're in `noop` mode. Set `mode: "webhook"` and a valid `url`. |
| Webhook times out | Raise `timeoutMs` or set it to `0` to disable the timeout. |
| Reinstall didn't take effect | Reinstall returns `requiresRestart: true` — restart the Paperclip server. |

---

## 8. Reference

- Adapter config schema: §3 above and the README.
- PRD: `docs/prds/external-agent-adapter.md`.
- Developer internals: [`DEVELOPER_GUIDE.md`](./DEVELOPER_GUIDE.md).
