# External Agent Adapter — Developer Guide

Internals, extension points, and contributor workflow for the `external` adapter
package. For operating an instance, see [`USER_GUIDE.md`](./USER_GUIDE.md).

---

## 1. Design goals (from the PRD)

The adapter exists to close one specific gap: cost-safe agents on `http`/`process`
can't be given **instructions / skills / a local JWT** in the Paperclip UI,
because those adapters declare **no capabilities**. The fix is a new adapter that:

1. **Never runs a model** server-side (cost-safe by construction) — the
   `http`/`process` no-op wake shape, preserved.
2. **Declares the authoring capabilities** of a local adapter
   (`supportsInstructionsBundle`, `supportsLocalAgentJwt`).
3. Requires **zero changes to Paperclip core** — ships as an external plugin.

The decisive fact that makes this possible: **instruction bundles do not depend
on `execute()`**. Bundle storage lives at the Paperclip instance root
(`server/src/services/agent-instructions.ts`), decoupled from execution. So a
no-op executor can own a complete, UI-editable bundle. The only thing gating the
UI was a **capability declaration** — which an adapter declares about itself.

---

## 2. Package layout

```
external-agent/
  package.json            # exports ".", "./server", "./ui-parser"; paperclip.adapterUiParser
  tsconfig.json           # Node16 modules, ES2022, strict, declaration
  src/
    index.ts              # root metadata: type/label/models/agentConfigurationDoc + re-export createServerAdapter
    server/
      index.ts            # createServerAdapter(): ServerAdapterModule — declares capabilities
      execute.ts          # no-op (default) / webhook POST — NEVER runs a model
      test.ts             # config diagnostics (webhook url + auth warning)
    ui-parser.ts          # self-contained, zero-import transcript parser (wake-only)
  docs/
    USER_GUIDE.md
    DEVELOPER_GUIDE.md    # this file
  README.md
```

The three `exports` map to the three consumers:

| Export | Consumer | Loaded |
|---|---|---|
| `.` | plugin loader (root) — must export `createServerAdapter` | server startup |
| `./server` | server module | server startup |
| `./ui-parser` | browser transcript parser | `GET /api/adapters/:type/ui-parser.js`, eval'd in-browser |

---

## 3. The capability contract

Capabilities are plain optional fields on `ServerAdapterModule`
(`@paperclipai/adapter-utils`, `packages/adapter-utils/src/types.ts`). The server
maps them in `buildAdapterCapabilities()` (`server/src/routes/adapters.ts`):

```ts
{
  supportsInstructionsBundle: adapter.supportsInstructionsBundle ?? false,
  supportsSkills:             Boolean(adapter.listSkills || adapter.syncSkills),
  supportsLocalAgentJwt:      adapter.supportsLocalAgentJwt ?? false,
  requiresMaterializedRuntimeSkills: adapter.requiresMaterializedRuntimeSkills ?? false,
  supportsModelProfiles:      Boolean(adapter.modelProfiles?.length || adapter.listModelProfiles),
}
```

What we set, and why:

| Field | Value | Rationale |
|---|---|---|
| `supportsInstructionsBundle` | `true` | un-gates the UI bundle editor; storage is instance-root, no execute-side work |
| `instructionsPathKey` | `"instructionsFilePath"` | explicit; also the server default |
| `supportsLocalAgentJwt` | `true` | heartbeat mints a JWT so the runner authenticates write-backs as the agent |
| `supportsSkills` | `true` (via `listSkills`/`syncSkills`) | the runner (run-paperclip `pc_prompt_bundle`) reads the desired skill set over the API |
| `sessionCodec` | set | session continuity for the runner; (de)serializes an opaque session handle, no model run |
| `getConfigSchema` | set | UI renders wake + runner (model/effort/maxTurns/workspace) fields like the local adapters |
| `supportsModelProfiles` | *(off — no `modelProfiles`)* | there is no server-side model to profile |
| `requiresMaterializedRuntimeSkills` | `false` (explicit) | the adapter never writes skills to disk — the external runner materializes them |

> **Invariant:** every field set in `createServerAdapter()` must exist on
> `ServerAdapterModule`. If you add one, verify it against the type — the build
> (`tsc`, no `skipLibCheck` on our own code) is the check.

---

## 4. The execution contract (cost-safety)

`src/server/execute.ts` is the cost-safety boundary. Two rules it must never break:

1. **It never spawns a model.** No `claude -p`, no Agent-SDK call, no child
   process that runs a model.
2. **It returns no `usage` and no `costUsd`.** The heartbeat records server cost
   only when those are present; omitting them means zero server cost.

Both modes honor this:

- **`noop`** → `{ exitCode: 0, signal: null, timedOut: false, summary: "external wake" }`.
- **`webhook`** → `fetch(url, ...)` with body `{ ...payloadTemplate, agentId, runId, context }`,
  then return `exitCode: 0`. The body shape is intentionally identical to the
  built-in `http` adapter so existing webhook workers are reusable. Timeout uses
  an `AbortController`; on abort it returns `{ timedOut: true, errorCode: "timeout" }`.

`AdapterExecutionResult` has many optional fields (`usage`, `costUsd`, `model`,
`sessionParams`, …). We deliberately set **none** of the cost-bearing ones.

> If you extend `execute`, keep this property: any new branch must return without
> `usage`/`costUsd` and without running a model. That's the entire point of the
> adapter.

---

## 5. The environment test

`src/server/test.ts` returns `AdapterEnvironmentTestResult` with `checks[]` at
levels `info | warn | error` (`error` blocks execution). Behavior:

- **noop mode:** one `info` check, always `pass` — nothing to validate.
- **webhook mode:** validates `url` is present and an `http(s)` URL (`error` if
  not), reports the method, and **warns** when no auth-ish header is present
  (`authorization`, `*secret*`, `*token*`, `*signature*`, or any `x-*`).

Unlike the built-in `http` test, we do **not** run a live HEAD probe — wake
endpoints are frequently write-only and would 404/405 a probe, producing noisy
warnings. Add one back only if you have a reason.

---

## 6. The UI parser

`src/ui-parser.ts` compiles to `dist/ui-parser.js` and is **eval'd in a browser
sandbox**. Contract (`paperclip/docs/adapters/adapter-ui-parser.md`):

- **Zero runtime imports / no `require` / no top-level `await`.** We declare the
  `TranscriptEntry` shape inline rather than importing it.
- **No DOM / Node APIs. No side effects. Deterministic. Never throws** — the
  `catch` returns `{ kind: "stdout", text: line }`.
- Keep it < 50 KB (served per-request).

We export `parseStdoutLine(line, ts)`. Since `external` produces wake-only output
there's little to parse: we tag `external wake…` lines as `system`, `error…`
lines as `stderr`, and pass everything else through as `assistant`. A stateful
`createStdoutParser()` factory is also supported by the host and takes priority
if both are exported — add it only if you need cross-line state.

Validate after building:

```sh
grep -cE '^(import |require\(|export .* from )' dist/ui-parser.js   # must print 0
```

---

## 7. Build, install, iterate

```sh
cd external-agent
npm install
npm run build          # tsc → dist/
npm run typecheck      # tsc --noEmit (no emit)
npm run clean          # rm -rf dist
```

Dependency: `@paperclipai/adapter-utils ^2026.529.0` (latest stable at time of
writing). Config helpers (`asString`, `asNumber`, `parseObject`) come from the
`@paperclipai/adapter-utils/server-utils` subpath; types come from the package
root.

### Local install + reload loop

```sh
# install (first time)
curl -X POST http://localhost:3197/api/adapters/install \
  -H "Content-Type: application/json" \
  -d '{"packageName": "'$(pwd)'", "isLocalPath": true}'

# after editing + rebuilding, reinstall (returns requiresRestart:true → restart server)
# or hit the reload route:
curl -X POST http://localhost:3197/api/adapters/external/reload
```

Relevant server routes (`server/src/routes/adapters.ts`):
`POST /adapters/install`, `DELETE /adapters/:type`,
`POST /adapters/:type/reload`, `POST /adapters/:type/reinstall`,
`GET /adapters`, `GET /adapters/:type/ui-parser.js`.

---

## 8. Extension points

### Skills authoring (enabled)

`src/server/skills.ts` implements `listSkills`/`syncSkills` (mirroring
`codex-local/src/server/skills.ts`). The moment either is defined,
`buildAdapterCapabilities` flips `supportsSkills: true` and the UI shows the
skills tab. This is safe to ship because the consumer reads the authored set: the
run-paperclip runner's `pc_prompt_bundle` fetches `GET /api/agents/:id/skills` and
materializes the desired skills itself — the adapter writes nothing to disk
(`requiresMaterializedRuntimeSkills: false`) and runs no model.

### Session continuity (enabled)

`createServerAdapter()` sets a `sessionCodec` (`AdapterSessionCodec`:
`deserialize`/`serialize`/`getDisplayId`) so a runner can thread an opaque session
handle across wakes. Return `sessionParams` from `execute` (a webhook worker can)
and read `runtime.sessionParams` on the next wake. No model is run.

### Declarative config form (enabled)

`src/server/config-schema.ts` implements `getConfigSchema()` returning an
`AdapterConfigSchema` so the UI renders typed fields without shipping React: a
**Wake** group (`mode`/`url`/… — read by `execute`) and a **Runner** group
(`model`/`effort`/`maxTurnsPerRun`/`workspaceStrategy` — read by the external
runner, never the server). `models` stays `[]`, so no server-side model is
advertised even though a model is selectable as plain config.

### Runtime command spec

`getRuntimeCommandSpec(config)` lets remote/sandbox runtimes know how to launch
and provision the runner command. Not needed for noop/webhook.

---

## 9. Testing checklist

Manual verification used to validate this package against a live instance
(port 3197 here):

```sh
# 1. installs and registers
curl -s localhost:3197/api/adapters | jq '.[] | select(.type=="external") | .capabilities'
#    → supportsInstructionsBundle:true, supportsLocalAgentJwt:true,
#      supportsSkills:true, supportsModelProfiles:false

# 2. ui-parser served and import-free
curl -s localhost:3197/api/adapters/external/ui-parser.js | head
grep -cE '^(import|require\()' dist/ui-parser.js   # 0

# 3. type-clean build
npm run build   # no errors
```

A lightweight unit test for `execute` (noop returns `summary:"external wake"`,
webhook builds the `{...template, agentId, runId, context}` body) and for the
parser (wake→system, error→stderr, other→assistant, malformed→stdout, never
throws) is a good addition if you extend either.

---

## 10. Invariants to preserve (do not regress)

1. `execute()` never runs a model and never returns `usage`/`costUsd`.
2. Zero Paperclip-core edits — everything ships in this package.
3. The `http`/`process` no-op wake shape is preserved; we add only capability
   **declarations** and an optional webhook mode.
4. Every capability declared is one the adapter can actually honor.
5. `ui-parser.ts` stays import-free, side-effect-free, and never throws.

---

## 11. References

- Capability contract: `paperclip/packages/adapter-utils/src/types.ts` (`ServerAdapterModule`)
- Capability assembly: `paperclip/server/src/routes/adapters.ts` (`buildAdapterCapabilities`)
- Instructions storage: `paperclip/server/src/services/agent-instructions.ts`
- No-op executor references: `paperclip/server/src/adapters/http/{index,execute}.ts`, `paperclip/server/src/adapters/process/index.ts`
- External-adapter authoring: `paperclip/docs/adapters/external-adapters.md`, `.../creating-an-adapter.md`
- UI parser contract: `paperclip/docs/adapters/adapter-ui-parser.md`
