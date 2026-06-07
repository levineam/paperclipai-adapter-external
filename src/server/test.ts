import type {
  AdapterEnvironmentCheck,
  AdapterEnvironmentTestContext,
  AdapterEnvironmentTestResult,
} from "@paperclipai/adapter-utils";
import { asString, parseObject } from "@paperclipai/adapter-utils/server-utils";

function summarizeStatus(
  checks: AdapterEnvironmentCheck[],
): AdapterEnvironmentTestResult["status"] {
  if (checks.some((check) => check.level === "error")) return "fail";
  if (checks.some((check) => check.level === "warn")) return "warn";
  return "pass";
}

function normalizeMethod(input: string): string {
  const trimmed = input.trim();
  return trimmed.length > 0 ? trimmed.toUpperCase() : "POST";
}

/**
 * Config diagnostics for the External Agent adapter.
 *
 * - noop mode (default): nothing to validate — the adapter runs no model and
 *   needs no endpoint. Always passes.
 * - webhook mode: require a valid http(s) `url`, and WARN when the webhook has
 *   no plausible auth header (a shared secret), since an unauthenticated wake
 *   endpoint can be triggered by anyone who learns the URL.
 */
export async function testEnvironment(
  ctx: AdapterEnvironmentTestContext,
): Promise<AdapterEnvironmentTestResult> {
  const checks: AdapterEnvironmentCheck[] = [];
  const config = parseObject(ctx.config);
  const mode = asString(config.mode, "noop").trim().toLowerCase();

  // webhook and bridged both deliver to a URL and share the same config checks.
  if (mode !== "webhook" && mode !== "bridged") {
    checks.push({
      code: "external_mode_noop",
      level: "info",
      message:
        "Mode is no-op: wakes return instantly, run no model, and record no server cost. Work is done by the external embodiment session.",
    });
    return {
      adapterType: ctx.adapterType,
      status: summarizeStatus(checks),
      checks,
      testedAt: new Date().toISOString(),
    };
  }

  // --- webhook / bridged mode (both deliver to a URL) -----------------------
  checks.push({
    code: `external_mode_${mode}`,
    level: "info",
    message:
      mode === "bridged"
        ? "Mode is bridged: wakes POST to the configured URL, then the run stays alive and streams the local session's progress (relay return channel) until it completes. No model runs server-side."
        : "Mode is webhook: wakes POST a notification to the configured URL, then return. No model runs server-side.",
  });

  const urlValue = asString(config.url, "");
  if (!urlValue) {
    checks.push({
      code: "external_url_missing",
      level: "error",
      message: "Webhook mode requires a URL.",
      hint: 'Set adapterConfig.url to an absolute http(s) endpoint, or switch mode to "noop".',
    });
    return {
      adapterType: ctx.adapterType,
      status: summarizeStatus(checks),
      checks,
      testedAt: new Date().toISOString(),
    };
  }

  let url: URL | null = null;
  try {
    url = new URL(urlValue);
  } catch {
    checks.push({
      code: "external_url_invalid",
      level: "error",
      message: `Invalid URL: ${urlValue}`,
    });
  }

  if (url && url.protocol !== "http:" && url.protocol !== "https:") {
    checks.push({
      code: "external_url_protocol_invalid",
      level: "error",
      message: `Unsupported URL protocol: ${url.protocol}`,
      hint: "Use an http:// or https:// endpoint.",
    });
  }

  if (url) {
    checks.push({
      code: "external_url_valid",
      level: "info",
      message: `Configured endpoint: ${url.toString()}`,
    });
  }

  const method = normalizeMethod(asString(config.method, "POST"));
  checks.push({
    code: "external_method_configured",
    level: "info",
    message: `Configured method: ${method}`,
  });

  // Warn if a webhook URL is set without any auth header (shared secret).
  const headers = parseObject(config.headers);
  const headerKeys = Object.keys(headers).map((k) => k.toLowerCase());
  const hasAuthHeader = headerKeys.some(
    (k) =>
      k === "authorization" ||
      k.includes("secret") ||
      k.includes("token") ||
      k.includes("signature") ||
      k.startsWith("x-"),
  );
  if (!hasAuthHeader) {
    checks.push({
      code: "external_webhook_unauthenticated",
      level: "warn",
      message: "Webhook URL is set without an auth header.",
      hint: "Add a shared-secret header (e.g. Authorization or X-Webhook-Secret) so only your runner can trigger wakes.",
    });
  } else {
    checks.push({
      code: "external_webhook_authenticated",
      level: "info",
      message: "Webhook includes an auth header.",
    });
  }

  return {
    adapterType: ctx.adapterType,
    status: summarizeStatus(checks),
    checks,
    testedAt: new Date().toISOString(),
  };
}
