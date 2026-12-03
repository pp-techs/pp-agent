import type { BrowserResult } from "@workspace/shared";
import { BrowserWindow, type Session, session, type WebContents } from "electron";
import { chromeUserAgent, isPrivateTarget, isWebUrl } from "./address.ts";

/**
 * In-memory partition (no `persist:`): no sign-ins, nothing written to disk, and its storage is
 * cleared whenever no render is running, so one site never sees another's cookies.
 */
const PARTITION = "pp-render";
/** Longest wait for the first load of a page. */
const LOAD_TIMEOUT_MS = 25_000;
/** How often the page's text length is checked while its scripts fill it in. */
const SETTLE_STEP_MS = 400;
/** Longest wait for the text to stop growing after the load. */
const SETTLE_MAX_MS = 8_000;
/** Largest HTML handed back; `web_fetch` cuts its text further. */
const MAX_HTML_CHARS = 4_000_000;
/** Pages rendered at the same time; more wait their turn. */
const MAX_PARALLEL = 3;
/** Chromium's code for a load replaced by another navigation (a script redirect), not a failure. */
const ERR_ABORTED = -3;

export const RENDER_PRIVATE_REFUSED =
  "That address is on this computer or the local network; it may not be loaded.";

export interface PageRendererOptions {
  /** Whether an address leads to this computer or the local network (tests replace it). */
  isPrivate?: (url: string) => Promise<boolean>;
}

/**
 * Loads public pages for `web_fetch` in a hidden window, so pages built by scripts (single-page
 * apps) have their text. Not the person's browser: no profiles, no sign-ins, no tabs they see,
 * no permissions, no downloads, no popups, and no address on this computer or the local network
 * (the page itself, its redirects, frames and every request it makes).
 */
export class PageRenderer {
  private active = 0;
  private readonly queue: (() => void)[] = [];
  private configured = false;

  constructor(private readonly options: PageRendererOptions = {}) {}

  async render(url: string): Promise<BrowserResult> {
    if (!isWebUrl(url) || url === "about:blank")
      throw new Error("Only http and https pages can be rendered.");
    const isPrivate = this.options.isPrivate ?? isPrivateTarget;
    if (await isPrivate(url)) throw new Error(RENDER_PRIVATE_REFUSED);
    await this.acquire();
    try {
      return await this.load(url);
    } finally {
      this.release();
    }
  }

  private acquire(): Promise<void> {
    if (this.active < MAX_PARALLEL) {
      this.active += 1;
      return Promise.resolve();
    }
    return new Promise((resolve) => this.queue.push(resolve));
  }

  private release(): void {
    const next = this.queue.shift();
    if (next) {
      next();
      return;
    }
    this.active -= 1;
    // Nothing is loading: drop what the pages stored, so the next site starts clean.
    if (this.active === 0)
      void this.session()
        .clearStorageData()
        .catch(() => {});
  }

  private session(): Session {
    const target = session.fromPartition(PARTITION);
    if (this.configured) return target;
    this.configured = true;
    target.setUserAgent(chromeUserAgent(process.platform, process.versions.chrome ?? "130"));
    target.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
    target.setPermissionCheckHandler(() => false);
    target.on("will-download", (event) => event.preventDefault());
    // Every request, not only the page: a script must not reach this computer or the local
    // network either. The host is resolved here and again by Chromium when it connects, so a host
    // that changes its address in between is not caught.
    const isPrivate = this.options.isPrivate ?? isPrivateTarget;
    target.webRequest.onBeforeRequest({ urls: ["http://*/*", "https://*/*"] }, (details, done) => {
      void isPrivate(details.url).then(
        (refused) => done({ cancel: refused }),
        () => done({ cancel: true }),
      );
    });
    return target;
  }

  private async load(url: string): Promise<BrowserResult> {
    this.session();
    const window = new BrowserWindow({
      show: false,
      width: 1280,
      height: 900,
      webPreferences: {
        partition: PARTITION,
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        spellcheck: false,
        backgroundThrottling: false,
      },
    });
    const contents = window.webContents;
    try {
      contents.setAudioMuted(true);
      contents.setWindowOpenHandler(() => ({ action: "deny" }));
      const refuse = (event: Electron.Event<{ url: string }>) => {
        if (!isWebUrl(event.url)) event.preventDefault();
      };
      contents.on("will-navigate", refuse);
      contents.on("will-redirect", refuse);
      await loadWithin(contents, url);
      await settle(contents);
      const html = (await contents.executeJavaScript(
        "document.documentElement ? document.documentElement.outerHTML : ''",
        true,
      )) as unknown;
      return {
        text: typeof html === "string" ? html.slice(0, MAX_HTML_CHARS) : "",
        url: contents.getURL() || url,
      };
    } finally {
      if (!window.isDestroyed()) window.destroy();
    }
  }
}

/** Loads `url`; a script redirect is fine, a real failure or the time limit is an error. */
async function loadWithin(contents: WebContents, url: string): Promise<void> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<"timeout">((resolve) => {
    timer = setTimeout(() => resolve("timeout"), LOAD_TIMEOUT_MS);
  });
  try {
    const outcome = await Promise.race([
      contents.loadURL(url).then(
        () => "loaded" as const,
        (error: unknown) => error,
      ),
      timeout,
    ]);
    if (outcome === "loaded") return;
    if (outcome === "timeout") {
      // A page that never stops loading may still have its text; read what is there.
      if (contents.getURL()) return;
      throw new Error("The page did not load in time.");
    }
    const code = (outcome as { errno?: number }).errno;
    if (code === ERR_ABORTED && contents.getURL()) return;
    throw new Error(
      `The page could not be loaded${outcome instanceof Error ? `: ${outcome.message}` : "."}`,
    );
  } finally {
    clearTimeout(timer);
  }
}

/** Waits until the page's text stops growing (its scripts filled it in), or the limit. */
async function settle(contents: WebContents): Promise<void> {
  const started = Date.now();
  let last = -1;
  let steady = 0;
  while (Date.now() - started < SETTLE_MAX_MS && !contents.isDestroyed()) {
    await new Promise((resolve) => setTimeout(resolve, SETTLE_STEP_MS));
    const length = (await contents
      .executeJavaScript("document.body ? document.body.innerText.length : 0", true)
      .catch(() => 0)) as number;
    if (length > 0 && length === last) {
      steady += 1;
      if (steady >= 2) return;
    } else steady = 0;
    last = length;
  }
}
