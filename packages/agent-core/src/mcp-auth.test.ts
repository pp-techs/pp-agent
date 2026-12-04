import { describe, expect, test } from "vite-plus/test";
import { oauthSuccessHtml } from "@earendil-works/pi-ai/utils/oauth-page";
import { signInUrl, useAppSignInPage } from "./mcp-auth.ts";

describe("sign-in address", () => {
  test("asks Google for offline access", () => {
    const url = new URL(
      signInUrl(
        "https://accounts.google.com/o/oauth2/v2/auth?response_type=code&access_type=online",
      ),
    );
    expect(url.searchParams.get("access_type")).toBe("offline");
    expect(url.searchParams.get("prompt")).toBe("consent");
  });

  test("leaves every other address alone", () => {
    for (const url of [
      "https://mcp.notion.com/authorize?response_type=code",
      "https://accounts.google.com/help",
      "not a url",
    ])
      expect(signInUrl(url)).toBe(url);
  });
});

describe("app identity at sign-in", () => {
  test("the signed-in page shows the app's mark", () => {
    useAppSignInPage();
    expect(oauthSuccessHtml("done")).toContain('id="ppTile"');
  });
});
