import type { McpServerView } from "@workspace/shared";

/** What went wrong, in terms a person can act on; the raw text goes into the diagnostics. */
export type ConnectorErrorKind =
  | "signIn"
  | "refused"
  | "testUser"
  | "appSetup"
  | "busy"
  | "offline"
  | "quota"
  | "unknown";

const PATTERNS: readonly [ConnectorErrorKind, RegExp][] = [
  // Order matters: the more telling reason first, since a 403 body may name it.
  [
    "appSetup",
    /redirect_uri_mismatch|invalid_client|invalid_scope|has not been used|SERVICE_DISABLED|disabled.{0,20}\bAPI\b/i,
  ],
  ["testUser", /access_denied|verification process|org_internal|admin_policy_enforced/i],
  ["busy", /EADDRINUSE|address already in use/i],
  ["quota", /status 429\b|rate.?limit|quota/i],
  ["signIn", /status 401\b|invalid_grant|invalid.?token|unauthorized|sign.?in required/i],
  ["refused", /status 403\b|forbidden|permission.?denied/i],
  [
    "offline",
    /ENOTFOUND|ECONNREFUSED|ECONNRESET|ETIMEDOUT|EAI_AGAIN|fetch failed|timed? ?out|status 50[0234]\b/i,
  ],
];

export function connectorErrorKind(error: string): ConnectorErrorKind {
  return PATTERNS.find(([, pattern]) => pattern.test(error))?.[0] ?? "unknown";
}

/** Removes what must not leave the computer with a report: secrets, addresses of people, paths. */
export function scrubDiagnostics(text: string): string {
  return (
    text
      .replace(/\b(Bearer|Basic)\s+[A-Za-z0-9_\-.~+/=]+/gi, "$1 [redacted]")
      // Query strings and fragments carry codes, states and keys.
      .replace(/(https?:\/\/[^\s"'<>?#]+)[?#][^\s"'<>]*/gi, "$1?[redacted]")
      .replace(/(https?:\/\/)[^/\s"'@]+@/gi, "$1[redacted]@")
      .replace(
        /(["']?(?:access_token|refresh_token|id_token|client_secret|code|code_verifier|api_?key|token|password|secret)["']?\s*[:=]\s*["']?)[^"'\s,&}]{6,}/gi,
        "$1[redacted]",
      )
      .replace(/\b(?:GOCSPX-|ya29\.|gh[pousr]_|github_pat_|sk-)[A-Za-z0-9_\-.]+/g, "[redacted]")
      // A long run of token characters is a credential more often than a word.
      .replace(/\b[A-Za-z0-9_-]{40,}(?:\.[A-Za-z0-9_-]+)*/g, "[redacted]")
      .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, "[email]")
      .replace(/(\/(?:Users|home)\/|[A-Z]:\\Users\\)[^/\\\s"']+/g, "$1[user]")
  );
}

/** The text a person copies to send to the developers. */
export function connectorDiagnostics(input: {
  server: Pick<McpServerView, "settings" | "state" | "toolCount" | "error">;
  appVersion: string;
  /** The preset's id; null for a custom server. */
  connector: string | null;
  error?: string;
  now?: Date;
}): string {
  const { server, appVersion, connector, now = new Date() } = input;
  const error = input.error ?? server.error;
  const { settings } = server;
  return scrubDiagnostics(
    [
      "PP Agent connector diagnostics",
      `time: ${now.toISOString()}`,
      `version: ${appVersion}`,
      `platform: ${globalThis.navigator?.userAgent ?? "unknown"}`,
      `connector: ${connector ?? "custom"}`,
      `transport: ${settings.transport}`,
      // The host says which service it is; the path and a company's own address stay out.
      ...(settings.url && URL.canParse(settings.url)
        ? [`host: ${new URL(settings.url).host}`]
        : []),
      `state: ${server.state}`,
      `tools: ${server.toolCount}`,
      `kind: ${error ? connectorErrorKind(error) : "none"}`,
      `error: ${error ?? "none"}`,
    ].join("\n"),
  );
}
