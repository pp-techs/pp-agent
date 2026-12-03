import { describe, expect, test, vi } from "vite-plus/test";
import { type FaviconOptions, loadFavicon } from "./favicon.ts";

const PNG = Buffer.from("\x89PNG\r\n\x1a\nrest", "latin1");

function options(
  respond: (url: string) => Response,
  extra: Partial<FaviconOptions> = {},
): FaviconOptions {
  return { fetch: vi.fn(async (url: string) => respond(url)), shrink: () => null, ...extra };
}

describe("loadFavicon", () => {
  test("returns the first address that holds an image", async () => {
    const icon = await loadFavicon(
      ["https://a.test/missing.ico", "https://a.test/page", "https://a.test/icon.png"],
      options((url) => {
        if (url.endsWith("missing.ico")) return new Response("", { status: 404 });
        if (url.endsWith("page"))
          return new Response("<html>", { headers: { "content-type": "text/html" } });
        return new Response(PNG, { headers: { "content-type": "application/octet-stream" } });
      }),
    );
    expect(icon).toBe(`data:image/png;base64,${PNG.toString("base64")}`);
  });

  test("keeps the smaller copy of a bitmap, and an SVG as it is", async () => {
    const shrink = vi.fn(() => Buffer.from("small"));
    await expect(
      loadFavicon(
        ["https://a.test/icon.png"],
        options(() => new Response(PNG), { shrink }),
      ),
    ).resolves.toBe(`data:image/png;base64,${Buffer.from("small").toString("base64")}`);

    shrink.mockClear();
    const svg = options(
      () => new Response("<svg/>", { headers: { "content-type": "image/svg+xml" } }),
      { shrink },
    );
    await expect(loadFavicon(["https://a.test/icon.svg"], svg)).resolves.toMatch(
      /^data:image\/svg\+xml;base64,/,
    );
    expect(shrink).not.toHaveBeenCalled();
  });

  test("drops an icon too large to keep", async () => {
    const huge = Buffer.concat([PNG, Buffer.alloc(100 * 1024)]);
    await expect(
      loadFavicon(
        ["https://a.test/icon.png"],
        options(() => new Response(huge)),
      ),
    ).resolves.toBeNull();
  });

  test("takes a data: image without fetching, and no other scheme", async () => {
    const given = options(() => new Response(PNG));
    await expect(loadFavicon(["data:image/png;base64,AAAA"], given)).resolves.toBe(
      "data:image/png;base64,AAAA",
    );
    await expect(loadFavicon(["file:///etc/hosts"], given)).resolves.toBeNull();
    expect(given.fetch).not.toHaveBeenCalled();
  });

  test("does not fetch a refused address, or follow redirects when some are refused", async () => {
    const given = options(() => new Response(PNG), {
      refuses: async (url) => url.includes("10.0.0.1"),
    });
    await expect(loadFavicon(["http://10.0.0.1/icon.png"], given)).resolves.toBeNull();
    expect(given.fetch).not.toHaveBeenCalled();
    await loadFavicon(["https://a.test/icon.png"], given);
    expect(given.fetch).toHaveBeenCalledWith(
      "https://a.test/icon.png",
      expect.objectContaining({ redirect: "error" }),
    );
  });
});
