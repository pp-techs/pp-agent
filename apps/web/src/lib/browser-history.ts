import * as React from "react";

export interface HistoryEntry {
  url: string;
  title: string;
  visits: number;
  last: number;
  /** A `data:` URL; missing until the site is visited with an icon. */
  favicon?: string;
}

const KEY = "pp.browser.history";
const MAX = 200;
const listeners = new Set<() => void>();
let cache: HistoryEntry[] | null = null;

function load(): HistoryEntry[] {
  if (cache) return cache;
  try {
    const parsed = JSON.parse(localStorage.getItem(KEY) ?? "[]");
    cache = Array.isArray(parsed) ? parsed : [];
  } catch {
    cache = [];
  }
  return cache!;
}

function save(next: HistoryEntry[]): void {
  cache = next;
  try {
    localStorage.setItem(KEY, JSON.stringify(next));
  } catch {
    // Full or unavailable. Keep the sites without their icons; failing that, the history lasts
    // until the window closes.
    try {
      localStorage.setItem(KEY, JSON.stringify(next.map(({ favicon: _, ...entry }) => entry)));
    } catch {}
  }
  for (const listener of listeners) listener();
}

/** The site's origin: one tile per site, not per page. */
function siteOf(url: string): string | null {
  if (!URL.canParse(url)) return null;
  const parsed = new URL(url);
  return parsed.protocol === "http:" || parsed.protocol === "https:" ? parsed.origin : null;
}

export function recordVisit(url: string, title: string): void {
  const site = siteOf(url);
  if (!site) return;
  const list = load();
  const found = list.find((entry) => entry.url === site);
  const entry: HistoryEntry = {
    url: site,
    title: found?.title || (new URL(url).pathname === "/" ? title : "") || "",
    visits: (found?.visits ?? 0) + 1,
    last: Date.now(),
    favicon: found?.favicon,
  };
  if (!entry.title && title && new URL(url).pathname === "/") entry.title = title;
  save([entry, ...list.filter((item) => item.url !== site)].slice(0, MAX));
}

/** Remembers the icon of a visited site; a site not in the history is ignored. */
export function recordFavicon(url: string, favicon: string): void {
  const site = siteOf(url);
  const list = load();
  const found = list.find((entry) => entry.url === site);
  if (!found || found.favicon === favicon) return;
  save(list.map((entry) => (entry === found ? { ...entry, favicon } : entry)));
}

/** The remembered icon of the site `url` is on. */
export function faviconOf(url: string): string | undefined {
  const site = siteOf(url);
  return load().find((entry) => entry.url === site)?.favicon;
}

export function removeSite(url: string): HistoryEntry | undefined {
  const removed = load().find((entry) => entry.url === url);
  if (removed) save(load().filter((entry) => entry.url !== url));
  return removed;
}

export function restoreSite(entry: HistoryEntry): void {
  if (!load().some((item) => item.url === entry.url)) save([...load(), entry]);
}

/** The most visited sites, the recent ones first among equals. */
export function topSites(limit: number): HistoryEntry[] {
  return [...load()].sort((a, b) => b.visits - a.visits || b.last - a.last).slice(0, limit);
}

export function useHistoryVersion(): HistoryEntry[] {
  return React.useSyncExternalStore((listener) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  }, load);
}
