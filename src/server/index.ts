import type {
  AdapterSessionCodec,
  ServerAdapterModule,
} from "@paperclipai/adapter-utils";
import { type, models, agentConfigurationDoc } from "../index.js";
import { execute } from "./execute.js";
import { testEnvironment } from "./test.js";
import { listExternalSkills, syncExternalSkills } from "./skills.js";
import { getConfigSchema } from "./config-schema.js";

function readNonEmptyString(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
}

/**
 * Session continuity codec — mirrors the local adapters' shape so the external
 * runner can persist/resume a session handle through Paperclip. The adapter runs
 * no model; this just (de)serializes whatever opaque session params the runner
 * writes back (sessionId + optional workspace/repo/bundle pointers).
 */
const sessionCodec: AdapterSessionCodec = {
  deserialize(raw: unknown) {
    if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
    const record = raw as Record<string, unknown>;
    const sessionId =
      readNonEmptyString(record.sessionId) ?? readNonEmptyString(record.session_id);
    if (!sessionId) return null;
    const cwd = readNonEmptyString(record.cwd) ?? readNonEmptyString(record.workdir);
    const promptBundleKey =
      readNonEmptyString(record.promptBundleKey) ??
      readNonEmptyString(record.prompt_bundle_key);
    const workspaceId =
      readNonEmptyString(record.workspaceId) ?? readNonEmptyString(record.workspace_id);
    return {
      sessionId,
      ...(cwd ? { cwd } : {}),
      ...(promptBundleKey ? { promptBundleKey } : {}),
      ...(workspaceId ? { workspaceId } : {}),
    };
  },
  serialize(params: Record<string, unknown> | null) {
    if (!params) return null;
    const sessionId =
      readNonEmptyString(params.sessionId) ?? readNonEmptyString(params.session_id);
    if (!sessionId) return null;
    const cwd = readNonEmptyString(params.cwd) ?? readNonEmptyString(params.workdir);
    const promptBundleKey =
      readNonEmptyString(params.promptBundleKey) ??
      readNonEmptyString(params.prompt_bundle_key);
    const workspaceId =
      readNonEmptyString(params.workspaceId) ?? readNonEmptyString(params.workspace_id);
    return {
      sessionId,
      ...(cwd ? { cwd } : {}),
      ...(promptBundleKey ? { promptBundleKey } : {}),
      ...(workspaceId ? { workspaceId } : {}),
    };
  },
  getDisplayId(params: Record<string, unknown> | null) {
    if (!params) return null;
    return readNonEmptyString(params.sessionId) ?? readNonEmptyString(params.session_id);
  },
};

/**
 * Factory the plugin loader calls to register the External Agent adapter.
 *
 * Every field set here exists on ServerAdapterModule
 * (packages/adapter-utils/src/types.ts). The goal is functional parity with the
 * local adapters (`claude_local` / `codex_local`) on everything EXCEPT running a
 * model: same instructions-bundle + skills authoring, same local-JWT minting,
 * same session continuity and declarative config surface — while `execute` never
 * runs a model (see ./execute.ts) and no server-side model is ever advertised.
 * The compute is done "from the outside in" by the external runner (the
 * run-paperclip embodiment session, or a self-hosted webhook worker).
 */
export function createServerAdapter(): ServerAdapterModule {
  return {
    type,
    execute, // no-op (default) or webhook — never runs a model. See ./execute.ts
    testEnvironment, // validates webhook config; warns on unauthenticated webhooks

    // --- Authoring capabilities (parity with local adapters) ---------------
    // UI shows the instructions-bundle editor; server stores the bundle at the
    // instance root (decoupled from execute — no per-agent cwd / materialization).
    supportsInstructionsBundle: true,
    // Explicit for clarity; "instructionsFilePath" is also the server default.
    instructionsPathKey: "instructionsFilePath",
    // Heartbeat mints a local agent JWT so the embodiment session / webhook
    // worker can authenticate write-backs (comments, issue updates) as the agent.
    supportsLocalAgentJwt: true,
    // Skills authoring: defining listSkills/syncSkills flips supportsSkills on
    // (server derives it from Boolean(listSkills || syncSkills)). The adapter
    // never writes skills to disk — the external runner materializes the desired
    // set it fetches over the API — so requiresMaterializedRuntimeSkills is false.
    listSkills: listExternalSkills,
    syncSkills: syncExternalSkills,
    requiresMaterializedRuntimeSkills: false,
    // Session continuity for the external runner (no model is run here).
    sessionCodec,
    // Declarative config form (wake behavior + runner config the external runner
    // honors). Rendered by the UI like the local adapters' schemas.
    getConfigSchema,

    // --- Deliberately OFF (would imply a server-side model) ----------------
    // models stays []  → no model dropdown; compute is external.
    // modelProfiles / listModelProfiles: omitted → supportsModelProfiles false;
    //   there is no server-side model to profile (model is plain runner config).
    // listModels / refreshModels / getRuntimeCommandSpec / getQuotaWindows:
    //   omitted — all describe a server-side model runtime the adapter never has.

    models, // [] — compute is external
    agentConfigurationDoc,
  };
}
