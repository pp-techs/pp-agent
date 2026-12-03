import { readdir, rm } from "node:fs/promises";
import { join } from "node:path";
import type { BrowserAction, BrowserBounds, BrowserState, BrowserTab } from "@workspace/shared";
import {
  type BrowserWindow,
  type ContextMenuParams,
  clipboard,
  type Input,
  Menu,
  type MenuItemConstructorOptions,
  nativeImage,
  type Session,
  session,
  type WebContents,
  WebContentsView,
} from "electron";
import { translator } from "../i18n.ts";
import { isPrivateTarget, isWebUrl, toAddress } from "./address.ts";
import { type PortableCookie, toElectronCookie } from "./cookies/portable.ts";
import type { BrowserDriver, NavigationSource } from "./driver.ts";
import { loadFavicon } from "./favicon.ts";

/** Partition folders are `Partitions/pp-browser-<profile id>` inside the app's data folder. */
const PARTITION_PREFIX = "pp-browser-";
const MAX_TABS = 20;
/**
 * Size of a page that was never shown (the panel closed): pages lay out at their view's size, and
 * the agent's browser tool must be able to read and click one before the person opens the panel.
 */
const UNSHOWN_BOUNDS: BrowserBounds = { x: 0, y: 0, width: 1024, height: 768 };
const COOKIE_BATCH = 50;
/** Pixels a bitmap favicon is shrunk to: sharp at the sizes the app draws, small to keep. */
const FAVICON_SIZE = 64;
/** Web permissions a side panel page may use; camera, location, notifications… are refused. */
const ALLOWED_PERMISSIONS = new Set(["fullscreen", "clipboard-sanitized-write", "pointerLock"]);
/** Sign-in popups (`window.open` with features) stay windows, so they can talk to their opener. */
const POPUP_OPTIONS: Electron.BrowserWindowConstructorOptions = {
  width: 520,
  height: 720,
  autoHideMenuBar: true,
  webPreferences: {
    sandbox: true,
    contextIsolation: true,
    nodeIntegration: false,
    spellcheck: false,
  },
};

export function partitionOf(profileId: string): string {
  return `persist:${PARTITION_PREFIX}${profileId}`;
}

function isShortcutInput(input: Input, key: string): boolean {
  const modifier = process.platform === "darwin" ? input.meta : input.control;
  return (
    input.type === "keyDown" &&
    input.key.toLowerCase() === key &&
    modifier &&
    !input.alt &&
    !input.shift
  );
}

/** Cmd+J (macOS) or Ctrl+J: the side panel shortcut, also while a page has the keyboard. */
export function isTogglePanelInput(input: Input): boolean {
  return isShortcutInput(input, "j");
}

/** Cmd+T (macOS) or Ctrl+T: the new tab shortcut, also while a page has the keyboard. */
export function isCloseTabInput(input: Input): boolean {
  return isShortcutInput(input, "w");
}

/** Cmd+L (macOS) or Ctrl+L: focus the address bar. */
export function isAddressInput(input: Input): boolean {
  return isShortcutInput(input, "l");
}

/** Cmd+F (macOS) or Ctrl+F: find in the page. */
export function isFindInput(input: Input): boolean {
  return isShortcutInput(input, "f");
}

/** Cmd/Ctrl with +, - or 0: zoom the page in, out or back to 100%. */
export function zoomActionOf(input: Input): "zoom-in" | "zoom-out" | "zoom-reset" | null {
  const modifier = process.platform === "darwin" ? input.meta : input.control;
  if (input.type !== "keyDown" || !modifier || input.alt) return null;
  if (input.key === "=" || input.key === "+") return "zoom-in";
  if (input.key === "-") return "zoom-out";
  if (input.key === "0") return "zoom-reset";
  return null;
}

export function isNewTabInput(input: Input): boolean {
  return isShortcutInput(input, "t");
}

interface Tab {
  id: string;
  profileId: string;
  /** The conversation the tab belongs to (its session file, "" for one without a session file). */
  session: string;
  view: WebContentsView;
  /** The description of the load failure the page is showing, if any. */
  loadError: string | null;
  /** The icon of the site last loaded, shown while the page stays on that site. */
  favicon: { origin: string; data: string } | null;
  /** Counts icon downloads, so a late one does not replace a newer one. */
  faviconRequest: number;
}

export interface BrowserHostOptions {
  /** The app's data folder, which holds the `Partitions` folder. */
  userDataDir: string;
  onState(state: BrowserState): void;
  onTogglePanel(): void;
  onNewTab(): void;
  onCloseTab(): void;
  onShortcut(tabId: string, shortcut: "address" | "find"): void;
  /** Throws a message for the person when the profile no longer exists. */
  requireProfile(profileId: string): Promise<void>;
}

/**
 * The browser: one `WebContentsView` per tab, laid over the window where the renderer says each
 * shown tab's page area is (the side panel, or a tab of the main area). Each profile is its own persistent session (cookies, storage, cache).
 */
export class BrowserHost implements BrowserDriver {
  private readonly tabs = new Map<string, Tab>();
  private readonly configured = new WeakSet<Session>();
  private activeId: string | null = null;
  /** Where each shown tab's page is drawn; a tab without an entry is hidden. */
  private readonly bounds = new Map<string, BrowserBounds>();
  /** Where pages were last drawn, kept while they are hidden; new tabs start at this size. */
  private lastBounds: BrowserBounds = UNSHOWN_BOUNDS;
  private window: BrowserWindow | null = null;
  private nextId = 1;
  private emitQueued = false;
  /**
   * Pages (web contents ids) the agent opened or acted on, with the popups and tabs they opened:
   * their page loads may not reach this computer or the local network. A page leaves the set when
   * the person types an address into it.
   */
  private readonly agentPages = new Set<number>();
  /** Tabs an agent step is acting on now (with a count, for overlapping steps): not throttled. */
  private readonly driving = new Map<string, number>();

  constructor(private readonly options: BrowserHostOptions) {}

  attach(window: BrowserWindow): void {
    this.window = window;
  }

  /** The window is gone: its views go with it. */
  detach(): void {
    for (const tab of this.tabs.values()) {
      if (!tab.view.webContents.isDestroyed()) tab.view.webContents.close();
    }
    this.tabs.clear();
    this.activeId = null;
    this.bounds.clear();
    this.window = null;
  }

  state(): BrowserState {
    return { tabs: [...this.tabs.values()].map(describe), activeId: this.activeId };
  }

  async open(
    profileId: string,
    url: string | undefined,
    by: NavigationSource,
    conversation: string,
  ): Promise<BrowserTab> {
    await this.options.requireProfile(profileId);
    return describe(
      this.openTab(profileId, url ? toAddress(url) : "about:blank", true, by, conversation),
    );
  }

  async close(tabId: string): Promise<void> {
    const tab = this.requireTab(tabId);
    const order = [...this.tabs.keys()];
    const index = order.indexOf(tabId);
    this.window?.contentView.removeChildView(tab.view);
    if (!tab.view.webContents.isDestroyed()) tab.view.webContents.close();
    this.tabs.delete(tabId);
    this.bounds.delete(tabId);
    this.driving.delete(tabId);
    if (this.activeId === tabId) this.activeId = order[index + 1] ?? order[index - 1] ?? null;
    this.layout();
    this.emit();
  }

  async activate(tabId: string): Promise<void> {
    this.requireTab(tabId);
    this.activeId = tabId;
    this.layout();
    this.emit();
  }

  async navigate(tabId: string, input: string, by: NavigationSource): Promise<void> {
    const contents = this.requireTab(tabId).view.webContents;
    if (by === "agent") this.agentPages.add(contents.id);
    else this.agentPages.delete(contents.id);
    load(contents, toAddress(input));
  }

  /**
   * An agent step starts acting on a tab: its page counts as the agent's from now on, and runs at
   * full speed while hidden until `release`.
   */
  drive(tabId: string): void {
    const contents = this.requireTab(tabId).view.webContents;
    if (contents.isDestroyed()) return;
    this.agentPages.add(contents.id);
    const count = this.driving.get(tabId) ?? 0;
    this.driving.set(tabId, count + 1);
    if (count === 0) contents.setBackgroundThrottling(false);
  }

  /** The agent step that called `drive` ended: a hidden page is throttled again. */
  release(tabId: string): void {
    const count = this.driving.get(tabId) ?? 0;
    if (count > 1) {
      this.driving.set(tabId, count - 1);
      return;
    }
    this.driving.delete(tabId);
    const contents = this.tabs.get(tabId)?.view.webContents;
    if (contents && !contents.isDestroyed()) contents.setBackgroundThrottling(true);
  }

  async go(tabId: string, action: BrowserAction): Promise<void> {
    const contents = this.requireTab(tabId).view.webContents;
    if (action === "back") contents.navigationHistory.goBack();
    else if (action === "forward") contents.navigationHistory.goForward();
    else if (action === "reload") contents.reload();
    else if (action === "stop") contents.stop();
    else {
      const zoom =
        action === "zoom-reset"
          ? 1
          : contents.getZoomFactor() + (action === "zoom-in" ? 0.1 : -0.1);
      contents.setZoomFactor(Math.min(3, Math.max(0.25, Math.round(zoom * 10) / 10)));
    }
    this.emit();
  }

  async find(tabId: string, text: string, forward: boolean): Promise<void> {
    const contents = this.requireTab(tabId).view.webContents;
    if (text) contents.findInPage(text, { forward, findNext: true });
    else contents.stopFindInPage("clearSelection");
  }

  async evaluate(tabId: string, expression: string): Promise<unknown> {
    return this.requireTab(tabId).view.webContents.executeJavaScript(expression, true);
  }

  async screenshot(tabId: string): Promise<Buffer> {
    return (await this.requireTab(tabId).view.webContents.capturePage()).toPNG();
  }

  async setCookies(
    profileId: string,
    cookies: readonly PortableCookie[],
  ): Promise<{ written: number; refused: number }> {
    const target = this.profileSession(profileId);
    const now = Date.now() / 1000;
    let written = 0;
    let refused = 0;
    for (let start = 0; start < cookies.length; start += COOKIE_BATCH) {
      const results = await Promise.allSettled(
        cookies.slice(start, start + COOKIE_BATCH).map((cookie) => {
          const details = toElectronCookie(cookie, now);
          return details ? target.cookies.set(details) : Promise.reject(new Error("expired"));
        }),
      );
      for (const result of results) {
        if (result.status === "fulfilled") written += 1;
        else refused += 1;
      }
    }
    await target.cookies.flushStore();
    return { written, refused };
  }

  /** Where a tab's page is drawn; null hides it. A tab that is gone is ignored. */
  setBounds(tabId: string, bounds: BrowserBounds | null): void {
    if (!this.tabs.has(tabId)) return;
    if (bounds) {
      this.bounds.set(tabId, bounds);
      this.lastBounds = bounds;
    } else {
      this.bounds.delete(tabId);
    }
    this.layout();
  }

  /** The page of a tab, for the agent's browser tool. */
  contentsOf(tabId: string): WebContents {
    const contents = this.requireTab(tabId).view.webContents;
    if (contents.isDestroyed()) throw new Error(translator()("panel.browser.tabNotFound"));
    return contents;
  }

  /**
   * Makes the tabs and the data on disk match the daemon's profile list: tabs of deleted profiles
   * close, and their partitions are cleared and removed.
   */
  async reconcile(profileIds: readonly string[]): Promise<void> {
    const known = new Set(profileIds);
    for (const tab of [...this.tabs.values()]) {
      if (!known.has(tab.profileId)) await this.close(tab.id);
    }
    const folder = join(this.options.userDataDir, "Partitions");
    const entries = await readdir(folder).catch(() => [] as string[]);
    for (const entry of entries) {
      if (!entry.startsWith(PARTITION_PREFIX)) continue;
      const profileId = entry.slice(PARTITION_PREFIX.length);
      if (known.has(profileId)) continue;
      try {
        await session.fromPartition(partitionOf(profileId)).clearStorageData();
        await session.fromPartition(partitionOf(profileId)).clearCache();
        await rm(join(folder, entry), { recursive: true, force: true });
      } catch (error) {
        console.error(`Could not remove the data of browser profile ${profileId}:`, error);
      }
    }
  }

  // -------------------------------------------------------------------------------------------
  // Tabs
  // -------------------------------------------------------------------------------------------

  private requireTab(tabId: string): Tab {
    const tab = this.tabs.get(tabId);
    if (!tab) throw new Error(translator()("panel.browser.tabNotFound"));
    return tab;
  }

  private openTab(
    profileId: string,
    url: string,
    activate: boolean,
    by: NavigationSource,
    conversation: string,
  ): Tab {
    if (this.tabs.size >= MAX_TABS)
      throw new Error(translator()("panel.browser.tooManyTabs", { max: MAX_TABS }));
    // Hidden pages are throttled as in any browser; `drive` lifts that while the agent acts.
    const view = new WebContentsView({
      webPreferences: {
        partition: partitionOf(profileId),
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        // Chromium's spellchecker is on by default on Windows and Linux and underlines words in
        // every field of the page.
        spellcheck: false,
      },
    });
    // Transparent until the page paints, so a new tab does not flash white.
    view.setBackgroundColor("#00000000");
    if (by === "agent") this.agentPages.add(view.webContents.id);
    this.configureSession(view.webContents.session);
    view.setBounds(this.pixelBounds(this.lastBounds));
    const tab: Tab = {
      id: `tab-${this.nextId++}`,
      profileId,
      session: conversation,
      view,
      loadError: null,
      favicon: null,
      faviconRequest: 0,
    };
    this.tabs.set(tab.id, tab);
    this.wire(tab);
    view.setVisible(false);
    this.window?.contentView.addChildView(view);
    if (activate) this.activeId = tab.id;
    this.layout();
    load(view.webContents, url);
    this.emit();
    return tab;
  }

  /**
   * A link the page or its menu opens in a new tab; past the tab limit it is only logged. A tab
   * opened from one of the agent's pages is the agent's too, and stays in the same conversation.
   */
  private openLink(tab: Tab, url: string, activate: boolean): void {
    const by = this.agentPages.has(tab.view.webContents.id) ? "agent" : "person";
    try {
      this.openTab(tab.profileId, url, activate, by, tab.session);
    } catch (error) {
      console.error("Could not open the link in a new tab:", error);
    }
  }

  private wire(tab: Tab): void {
    const contents = tab.view.webContents;
    const pageId = contents.id;
    contents.once("destroyed", () => this.agentPages.delete(pageId));
    guard(contents);
    contents.setWindowOpenHandler(({ url, disposition }) => {
      if (!isWebUrl(url)) return { action: "deny" };
      if (disposition === "new-window")
        return { action: "allow", overrideBrowserWindowOptions: POPUP_OPTIONS };
      this.openLink(tab, url, disposition !== "background-tab");
      return { action: "deny" };
    });
    contents.on("did-create-window", (popup) => {
      const popupId = popup.webContents.id;
      if (this.agentPages.has(pageId)) this.agentPages.add(popupId);
      popup.webContents.once("destroyed", () => this.agentPages.delete(popupId));
      guard(popup.webContents);
      popup.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    });
    for (const name of [
      "did-start-loading",
      "did-stop-loading",
      "did-navigate",
      "did-navigate-in-page",
      "page-title-updated",
    ] as const) {
      contents.on(name as "did-start-loading", () => this.emit());
    }
    contents.on("page-favicon-updated", (_event, urls) => void this.updateFavicon(tab, urls));
    contents.on("before-input-event", (event, input) => {
      const togglePanel = isTogglePanelInput(input);
      const zoom = zoomActionOf(input);
      if (zoom) {
        event.preventDefault();
        void this.go(tab.id, zoom);
        return;
      }
      const closeTab = isCloseTabInput(input);
      const shortcut = isAddressInput(input) ? "address" : isFindInput(input) ? "find" : null;
      if (!togglePanel && !closeTab && !shortcut && !isNewTabInput(input)) return;
      event.preventDefault();
      if (shortcut) {
        this.options.onShortcut(tab.id, shortcut);
        return;
      }
      if (togglePanel) this.options.onTogglePanel();
      else if (closeTab) this.options.onCloseTab();
      else this.options.onNewTab();
    });
    contents.on("did-start-navigation", (_event, _url, _inPlace, isMainFrame) => {
      if (isMainFrame && tab.loadError !== null) {
        tab.loadError = null;
        this.emit();
      }
    });
    contents.on("did-fail-load", (_event, code, description, _url, isMainFrame) => {
      // -3 is a navigation the page itself cancelled (a redirect, a new load): not a failure.
      if (!isMainFrame || code === -3) return;
      tab.loadError = description || `ERR_${code}`;
      this.emit();
    });
    contents.on("context-menu", (_event, params) => {
      Menu.buildFromTemplate(this.contextMenu(tab, params)).popup({
        window: this.window ?? undefined,
      });
    });
  }

  private async updateFavicon(tab: Tab, urls: string[]): Promise<void> {
    const contents = tab.view.webContents;
    const origin = originOf(contents.getURL());
    if (!origin) return;
    const request = ++tab.faviconRequest;
    const target = contents.session;
    const data = await loadFavicon(urls, {
      fetch: (url, init) => target.fetch(url, init),
      shrink: shrinkIcon,
      refuses: this.agentPages.has(contents.id) ? isPrivateTarget : undefined,
    });
    if (!data || request !== tab.faviconRequest || contents.isDestroyed()) return;
    tab.favicon = { origin, data };
    this.emit();
  }

  private contextMenu(tab: Tab, params: ContextMenuParams): MenuItemConstructorOptions[] {
    const t = translator();
    const contents = tab.view.webContents;
    const items: MenuItemConstructorOptions[] = [];
    if (params.linkURL && isWebUrl(params.linkURL)) {
      items.push(
        {
          label: t("panel.browser.menu.openLinkInNewTab"),
          click: () => this.openLink(tab, params.linkURL, false),
        },
        {
          label: t("panel.browser.menu.copyLink"),
          click: () => clipboard.writeText(params.linkURL),
        },
        { type: "separator" },
      );
    }
    if (params.isEditable) {
      items.push(
        { label: t("panel.browser.menu.cut"), role: "cut", enabled: params.editFlags.canCut },
        { label: t("panel.browser.menu.copy"), role: "copy", enabled: params.editFlags.canCopy },
        { label: t("panel.browser.menu.paste"), role: "paste", enabled: params.editFlags.canPaste },
        { label: t("panel.browser.menu.selectAll"), role: "selectAll" },
        { type: "separator" },
      );
    } else if (params.selectionText) {
      items.push({ label: t("panel.browser.menu.copy"), role: "copy" }, { type: "separator" });
    }
    items.push(
      {
        label: t("panel.browser.menu.back"),
        enabled: contents.navigationHistory.canGoBack(),
        click: () => contents.navigationHistory.goBack(),
      },
      {
        label: t("panel.browser.menu.forward"),
        enabled: contents.navigationHistory.canGoForward(),
        click: () => contents.navigationHistory.goForward(),
      },
      { label: t("panel.browser.menu.reload"), click: () => contents.reload() },
    );
    return items;
  }

  private layout(): void {
    for (const tab of this.tabs.values()) {
      const bounds = this.bounds.get(tab.id);
      const visible = bounds !== undefined;
      if (bounds) {
        tab.view.setBounds(this.pixelBounds(bounds));
      } else if (tab.view.webContents.isFocused()) {
        // The keyboard would stay with a page nobody sees.
        this.window?.webContents.focus();
      }
      tab.view.setVisible(visible);
    }
  }

  private pixelBounds(bounds: BrowserBounds): Electron.Rectangle {
    return {
      x: Math.round(bounds.x),
      y: Math.round(bounds.y),
      width: Math.max(0, Math.round(bounds.width)),
      height: Math.max(0, Math.round(bounds.height)),
    };
  }

  /** Coalesces the bursts of loading events into one state update. */
  private emit(): void {
    if (this.emitQueued) return;
    this.emitQueued = true;
    queueMicrotask(() => {
      this.emitQueued = false;
      this.options.onState(this.state());
    });
  }

  // -------------------------------------------------------------------------------------------
  // Sessions
  // -------------------------------------------------------------------------------------------

  private profileSession(profileId: string): Session {
    const target = session.fromPartition(partitionOf(profileId));
    this.configureSession(target);
    return target;
  }

  private configureSession(target: Session): void {
    if (this.configured.has(target)) return;
    this.configured.add(target);
    target.setPermissionRequestHandler((_contents, permission, callback) =>
      callback(ALLOWED_PERMISSIONS.has(permission)),
    );
    target.setPermissionCheckHandler((_contents, permission) =>
      ALLOWED_PERMISSIONS.has(permission),
    );
    // Pages of the agent may not load this computer or the local network, also through a link it
    // clicks or a redirect. The host is resolved here and Chromium resolves it again when it
    // connects, so a host that changes its address in between is not caught.
    target.webRequest.onBeforeRequest(
      { urls: ["http://*/*", "https://*/*"], types: ["mainFrame", "subFrame"] },
      (details, callback) => {
        if (details.webContentsId === undefined || !this.agentPages.has(details.webContentsId)) {
          callback({});
          return;
        }
        void isPrivateTarget(details.url).then(
          (refused) => callback({ cancel: refused }),
          () => callback({ cancel: true }),
        );
      },
    );
  }
}

/** Pages may only go to web addresses (no `file:`, app schemes or `javascript:`). */
function guard(contents: WebContents): void {
  const refuse = (event: Electron.Event<{ url: string }>) => {
    if (!isWebUrl(event.url)) event.preventDefault();
  };
  contents.on("will-navigate", refuse);
  contents.on("will-redirect", refuse);
}

function originOf(url: string): string | null {
  return isWebUrl(url) ? new URL(url).origin : null;
}

/** Null for formats Electron cannot decode (ICO outside Windows, GIF, WebP) and for small icons. */
function shrinkIcon(bytes: Buffer): Buffer | null {
  const image = nativeImage.createFromBuffer(bytes);
  if (image.isEmpty() || image.getSize().width <= FAVICON_SIZE) return null;
  return image.resize({ width: FAVICON_SIZE, quality: "best" }).toPNG();
}

/** Load failures (no network, a mistyped host) show in the page; they are not errors of the app. */
function load(contents: WebContents, url: string): void {
  if (!isWebUrl(url)) return;
  contents.loadURL(url).catch(() => {});
}

function describe(tab: Tab): BrowserTab {
  const contents = tab.view.webContents;
  const destroyed = contents.isDestroyed();
  const url = destroyed ? "" : contents.getURL();
  return {
    id: tab.id,
    profileId: tab.profileId,
    session: tab.session,
    url: url === "about:blank" ? "" : url,
    title: destroyed || url === "about:blank" ? "" : contents.getTitle(),
    favicon: tab.favicon && tab.favicon.origin === originOf(url) ? tab.favicon.data : null,
    loading: !destroyed && contents.isLoading(),
    canGoBack: !destroyed && contents.navigationHistory.canGoBack(),
    canGoForward: !destroyed && contents.navigationHistory.canGoForward(),
    zoom: destroyed ? 1 : contents.getZoomFactor(),
    loadError: tab.loadError,
  };
}
