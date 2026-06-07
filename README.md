# paperclip-adapter-external

The **External Agent** adapter for Paperclip — a cost-safe, bring-your-own-compute
adapter that makes embodiment / self-hosted-runner agents first-class.

It combines the **no-op/webhook wake** of `http`/`process` (so the Paperclip
server **never runs a model** and records **no server cost**) with the
**authoring capabilities** of a local adapter (managed instructions bundle +
skills + local agent JWT + declarative config). It ships as an **external adapter
plugin** — **zero changes to Paperclip core**.

## Why

`http`/`process` are bare wake primitives — they declare no capabilities, so the
Paperclip UI refuses to author instruction bundles, skills, or a local agent JWT
for cost-safe agents (_"Instructions bundles are only available for local
adapters."_). Modifying `http` to add capabilities would change a contract every
existing http agent depends on. The `external` adapter declares exactly the
capabilities it can honor — and nothing it can't — without touching core.

| Capability | `http`/`process` | `external` |
|---|---|---|
| `supportsInstructionsBundle` | `false` | **`true`** |
| `supportsLocalAgentJwt` | `false` | **`true`** |
| `supportsSkills` | `false` | **`true`** (runner materializes) |
| `supportsModelProfiles` | `false` | `false` (no server model) |
| Runs a model server-side | no | **no** |

## What it does on wake

`execute()` never runs a model and returns no `usage`/`costUsd`. Two modes:

- **`noop`** (default) — return `{ exitCode: 0, summary: "external wake" }`
  instantly. The local embodiment session is the only thing that does work.
- **`webhook`** — POST a wake notification (same body shape as the `http`
  adapter: `{ ...payloadTemplate, agentId, runId, context }`) to a configured
  `url`, then return instantly. For BYO remote workers.

## Build

```sh
npm install
npm run build      # tsc → dist/{index,server/index,server/execute,server/test,ui-parser}.js
```

Requires `@paperclipai/adapter-utils ^2026.529.0` (published on npm; pulled in automatically).

## Install into a Paperclip instance (no core rebuild)

From npm (recommended):

```sh
curl -X POST http://localhost:3102/api/adapters/install \
  -H "Content-Type: application/json" \
  -d '{"packageName": "paperclip-adapter-external"}'
```

Local directory (development) — note the route is `/api/adapters/install` and the
body uses `packageName` (the absolute path to your checkout) + `isLocalPath: true`:

```sh
curl -X POST http://localhost:3102/api/adapters/install \
  -H "Content-Type: application/json" \
  -d "{\"packageName\": \"$(pwd)\", \"isLocalPath\": true}"
```

> In `local_trusted` deployment mode no `Authorization` header is required.
> For authenticated instances add `-H "Authorization: Bearer <token>"`.

Or via the UI (Settings → Adapters → Install), or by editing
`~/.paperclip/adapter-plugins.json`. The adapter registers immediately
(`requiresRestart: false` on first install); a restart is only needed when
**replacing** an already-installed version.

Verify it registered:

```sh
curl -s http://localhost:3102/api/adapters | jq '.[] | select(.type=="external")'
```

Expected capabilities for `type: "external"`:

```json
{
  "supportsInstructionsBundle": true,
  "supportsSkills": true,
  "supportsLocalAgentJwt": true,
  "requiresMaterializedRuntimeSkills": false,
  "supportsModelProfiles": false
}
```

## `adapterConfig` schema

| Field | Type | Required | Default | Purpose |
|---|---|---|---|---|
| `mode` | `"noop" \| "webhook"` | no | `"noop"` | wake behavior |
| `url` | string | only in `webhook` | — | endpoint to notify on wake |
| `method` | string | no | `POST` | webhook HTTP method |
| `headers` | object | no | `{}` | webhook headers (e.g. a shared secret) |
| `payloadTemplate` | object | no | `{}` | extra fields merged into the webhook body |
| `timeoutMs` | number | no | `0` (none) | webhook request timeout in ms |
| `model` | string | no | — | model the external runner should use (server never runs it) |
| `effort` | string | no | — | reasoning effort the runner applies (`low`\|`medium`\|`high`) |
| `maxTurnsPerRun` | number | no | — | turn cap the external runner enforces |
| `workspaceStrategy` | object | no | — | execution workspace, e.g. `{"type":"git_worktree"}`, realized by the runner |
| `instructionsFilePath` | string | managed | — | bundle entry-file pointer, set by the instructions editor |

Example (embodiment-only, the common case):

```json
{ "mode": "noop" }
```

Example (BYO remote worker):

```json
{
  "mode": "webhook",
  "url": "https://runner.example.com/paperclip/wake",
  "headers": { "Authorization": "Bearer <shared-secret>" },
  "payloadTemplate": { "source": "paperclip" },
  "timeoutMs": 5000
}
```

> `testEnvironment` warns when a webhook `url` is set without an auth header.

## Migrating an existing `http`/`process` agent

```sh
paperclipai agent update <agentId> --payload-json '{"adapterType":"external","adapterConfig":{"mode":"noop"}}'
```

Then author instructions and skills in the Paperclip UI — now un-gated — and the
embodiment loop fetches the bundle (instructions + desired skills) and uses the
local JWT for write-backs. The cost-guard that blocks server-side `claude_local` wakes is
unchanged.

## Cost-safety invariant

`execute` runs no model by construction, in either mode. Combined with the
run-paperclip cost-guard hook (the backstop), an `external` agent can never incur
server-side model cost. Budgets are still fed by the embodiment layer's
conservative cost event — unchanged.
