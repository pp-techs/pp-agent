/**
 * `web_fetch` and pages built by scripts: an app shell or a bot check is loaded again in a browser
 * that runs the page's scripts (the window's hidden renderer), and the richer text wins; without a
 * renderer the plain page comes back with a note.
 */
import { describe, expect, test, vi } from "vite-plus/test";
import { looksLikeAppShell, type PageRenderer, type RawResponse, readResponse } from "./fetch.ts";

const SHELL = `<!doctype html><html><head><title>App</title><script src="/app.js"></script></head><body><div id="root"></div><noscript>You need to enable JavaScript to run this app.</noscript></body></html>`;
const ARTICLE = `<!doctype html><html><head><title>Prices</title></head><body><main><h1>Prices</h1>${"<p>The basic plan costs 120,000 VND per month and includes ten users and daily backups.</p>".repeat(12)}</main></body></html>`;

function response(body: string, status = 200): RawResponse {
  return {
    url: new URL("https://example.com/pricing"),
    status,
    contentType: "text/html; charset=utf-8",
    body: Buffer.from(body),
    clipped: false,
  };
}

const renders = (html: string): PageRenderer =>
  vi.fn(async (url: string) => ({ url: `${url}#rendered`, html }));

describe("looksLikeAppShell", () => {
  test("an empty page with scripts is a shell, an article or a page without scripts is not", () => {
    expect(looksLikeAppShell(SHELL, "App\n\nYou need to enable JavaScript.")).toBe(true);
    expect(
      looksLikeAppShell(ARTICLE.replace("<main>", "<script></script><main>"), "x".repeat(2000)),
    ).toBe(false);
    expect(looksLikeAppShell("<html><body>Short.</body></html>", "Short.")).toBe(false);
  });
});

describe("readResponse", () => {
  test("renders an app shell and keeps the richer text", async () => {
    const render = renders(ARTICLE);
    const page = await readResponse(response(SHELL), undefined, render);
    expect(render).toHaveBeenCalledWith("https://example.com/pricing", undefined);
    expect(page.rendered).toBe(true);
    expect(page.url).toBe("https://example.com/pricing#rendered");
    expect(page.text).toContain("120,000 VND");
  });

  test("leaves a normal article alone", async () => {
    const render = renders(ARTICLE);
    const page = await readResponse(response(ARTICLE), undefined, render);
    expect(render).not.toHaveBeenCalled();
    expect(page.rendered).toBeUndefined();
  });

  test("says so when no browser can run the scripts", async () => {
    const page = await readResponse(response(SHELL), undefined, async () => null);
    expect(page.rendered).toBeUndefined();
    expect(page.note).toMatch(/no browser to run them/);
  });

  test("a failed render keeps the plain page and says why", async () => {
    const page = await readResponse(response(SHELL), undefined, async () => {
      throw new Error("The page did not load in time.");
    });
    expect(page.note).toMatch(/did not load in time/);
  });

  test("a bot check is rendered, and an empty render still fails", async () => {
    const page = await readResponse(
      response("<html>Checking your browser…</html>", 403),
      undefined,
      renders(ARTICLE),
    );
    expect(page.rendered).toBe(true);
    await expect(
      readResponse(response("<html>Checking…</html>", 403), undefined, renders(SHELL)),
    ).rejects.toThrow(/status 403/);
    await expect(
      readResponse(response("<html>Gone</html>", 404), undefined, renders(ARTICLE)),
    ).rejects.toThrow(/status 404/);
  });
});
