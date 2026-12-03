/**
 * A page's icon as a `data:` URL. The app's renderer may not load remote images (its CSP), so the
 * main process fetches the icon and hands over the bytes.
 */

/** A larger download is not an icon. */
const MAX_DOWNLOAD_BYTES = 512 * 1024;
/** The renderer keeps icons with its history in local storage, so each must stay small. */
const MAX_ICON_BYTES = 64 * 1024;
/** Pages list several sizes and formats; the first few are enough to find one that works. */
const MAX_CANDIDATES = 4;
const TIMEOUT_MS = 10_000;

export interface FaviconOptions {
  fetch(url: string, init: RequestInit): Promise<Response>;
  /** A smaller copy of a bitmap icon; null when the format cannot be decoded. */
  shrink(bytes: Buffer): Buffer | null;
  /** Addresses this page may not load (the agent's pages: this computer and the local network). */
  refuses?(url: string): Promise<boolean>;
}

/** The first of the page's icon addresses that yields a usable image, else null. */
export async function loadFavicon(
  urls: readonly string[],
  options: FaviconOptions,
): Promise<string | null> {
  for (const url of urls.slice(0, MAX_CANDIDATES)) {
    const icon = await loadOne(url, options).catch(() => null);
    if (icon) return icon;
  }
  return null;
}

async function loadOne(url: string, options: FaviconOptions): Promise<string | null> {
  if (url.startsWith("data:image/")) return url.length <= (MAX_ICON_BYTES * 4) / 3 ? url : null;
  if (!/^https?:/i.test(url)) return null;
  if (await options.refuses?.(url)) return null;
  const response = await options.fetch(url, {
    // A redirect could lead where `refuses` would have said no.
    redirect: options.refuses ? "error" : "follow",
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!response.ok) return null;
  const bytes = await readCapped(response, MAX_DOWNLOAD_BYTES);
  if (!bytes || bytes.length === 0) return null;
  const type = imageType(bytes, response.headers.get("content-type"));
  if (!type) return null;
  const small = type === "image/svg+xml" ? null : options.shrink(bytes);
  if (small) return dataUrl("image/png", small);
  return bytes.length <= MAX_ICON_BYTES ? dataUrl(type, bytes) : null;
}

function dataUrl(type: string, bytes: Buffer): string {
  return `data:${type};base64,${bytes.toString("base64")}`;
}

/** The body, or null past `limit` bytes. */
async function readCapped(response: Response, limit: number): Promise<Buffer | null> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of response.body ?? []) {
    size += chunk.length;
    // Leaving the loop cancels the rest of the download.
    if (size > limit) return null;
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

/** The image type from the first bytes, else from what the server says (SVG has no magic number). */
function imageType(bytes: Buffer, header: string | null): string | null {
  const start = bytes.subarray(0, 12).toString("latin1");
  if (start.startsWith("\x89PNG")) return "image/png";
  if (start.startsWith("\x00\x00\x01\x00")) return "image/x-icon";
  if (start.startsWith("GIF8")) return "image/gif";
  if (start.startsWith("\xff\xd8\xff")) return "image/jpeg";
  if (start.startsWith("RIFF") && start.slice(8) === "WEBP") return "image/webp";
  const type = header?.split(";")[0].trim().toLowerCase() ?? "";
  return type.startsWith("image/") ? type : null;
}
