import { describe, expect, test } from "vite-plus/test";

import { connectorDiagnostics, connectorErrorKind, scrubDiagnostics } from "./connector-error";

describe("connector errors", () => {
  test("names the reason a person can act on", () => {
    expect(connectorErrorKind("status 401: invalid_token")).toBe("signIn");
    expect(connectorErrorKind('status 403: {"reason":"SERVICE_DISABLED"}')).toBe("appSetup");
    expect(connectorErrorKind("Error 403: access_denied")).toBe("testUser");
    expect(connectorErrorKind("status 403: Forbidden")).toBe("refused");
    expect(connectorErrorKind("listen EADDRINUSE: 127.0.0.1:8976")).toBe("busy");
    expect(connectorErrorKind("TypeError: fetch failed")).toBe("offline");
    expect(connectorErrorKind("status 429")).toBe("quota");
    expect(connectorErrorKind("something odd")).toBe("unknown");
  });

  test("a report carries no secret, address or user name", () => {
    const text = scrubDiagnostics(
      [
        "Authorization: Bearer abc.def-123",
        "https://x.test/cb?code=4/0Adeu&state=zzz",
        '{"refresh_token":"1//0gSecretValue","client_secret": "GOCSPX-abcdef"}',
        "for someone@example.com at /Users/someone/.pp/agent",
      ].join("\n"),
    );
    for (const secret of ["abc.def", "4/0Adeu", "0gSecretValue", "GOCSPX-abcdef", "someone"])
      expect(text).not.toContain(secret);
    expect(text).toContain("https://x.test/cb?[redacted]");
  });

  test("a report says what failed and where, without the address path", () => {
    const text = connectorDiagnostics({
      server: {
        settings: {
          name: "gmail-work",
          description: "",
          enabled: true,
          transport: "http",
          url: "https://gmailmcp.googleapis.com/mcp/v1",
          exposure: "codemode",
        },
        state: "failed",
        toolCount: 0,
        error: "status 403: Forbidden",
      },
      appVersion: "1.2.3",
      connector: "gmail",
      now: new Date(0),
    });
    expect(text).not.toContain("googleapis.com");
    expect(text).toContain("kind: refused");
    expect(text).toContain("version: 1.2.3");
    expect(text).not.toContain("gmail-work");
  });
  test("removes short secrets, header keys and quoted values", () => {
    const text = scrubDiagnostics(
      '{"password":"abc"} X-API-Key: abcdef1234567890 secret=\'two words\' status code 401 ?x code=xyz',
    );
    expect(text).not.toMatch(/abc"|abcdef|two words|xyz/);
    expect(text).toContain("status code 401");
  });
});
