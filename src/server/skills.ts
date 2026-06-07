// Skills snapshot for the External Agent adapter.
//
// Mirrors the local adapters' skills modules (codex-local/src/server/skills.ts)
// so the Paperclip UI un-gates skill authoring for cost-safe agents: the server
// derives `supportsSkills` purely from `Boolean(adapter.listSkills ||
// adapter.syncSkills)` (server/src/routes/adapters.ts → buildAdapterCapabilities).
//
// The adapter itself NEVER materializes skills to disk and NEVER runs a model.
// The desired/attached skill set authored here is materialized by the EXTERNAL
// runner — the local embodiment session or a self-hosted webhook worker — which
// fetches the snapshot over the Paperclip API (run-paperclip `pc_prompt_bundle`
// reads `GET /api/agents/:id/skills`). That is why `requiresMaterializedRuntimeSkills`
// stays false: materialization happens outside the adapter, "from the outside in".

import path from "node:path";
import { fileURLToPath } from "node:url";
import type {
  AdapterSkillContext,
  AdapterSkillSnapshot,
} from "@paperclipai/adapter-utils";
import {
  buildRuntimeMountedSkillSnapshot,
  readPaperclipRuntimeSkillEntries,
  resolvePaperclipDesiredSkillNames,
} from "@paperclipai/adapter-utils/server-utils";

const __moduleDir = path.dirname(fileURLToPath(import.meta.url));

async function buildExternalSkillSnapshot(
  config: Record<string, unknown>,
): Promise<AdapterSkillSnapshot> {
  // Company-attached skills arrive via config.paperclipRuntimeSkills (injected by
  // the server); fall back to scanning this package's skills dir (there is none,
  // so the effective source is always the server-provided runtime set).
  const availableEntries = await readPaperclipRuntimeSkillEntries(config, __moduleDir);
  const desiredSkills = resolvePaperclipDesiredSkillNames(config, availableEntries);
  return buildRuntimeMountedSkillSnapshot({
    adapterType: "external",
    availableEntries,
    desiredSkills,
    configuredDetail:
      "Will be materialized by the external runner (the local embodiment session or your webhook worker) on the next wake — the Paperclip server never writes these to disk or runs a model.",
  });
}

export async function listExternalSkills(
  ctx: AdapterSkillContext,
): Promise<AdapterSkillSnapshot> {
  return buildExternalSkillSnapshot(ctx.config);
}

// Desired state is stored in Paperclip config; the adapter applies nothing at
// runtime (no model, no on-disk sync), so sync just returns the fresh snapshot.
export async function syncExternalSkills(
  ctx: AdapterSkillContext,
  _desiredSkills: string[],
): Promise<AdapterSkillSnapshot> {
  return buildExternalSkillSnapshot(ctx.config);
}
