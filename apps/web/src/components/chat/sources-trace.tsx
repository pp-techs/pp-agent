import type { ChatMessage, ResearchSource } from "@workspace/shared";
import {
  Trace,
  TraceCollapsible,
  TraceCollapsibleContent,
  TraceCollapsibleTrigger,
  TraceDescription,
  TraceIcon,
  TraceLine,
  TraceTitle,
} from "@workspace/ui/components/trace";
import { ArrowUpRightIcon, GlobeIcon } from "lucide-react";
import { useTranslation } from "react-i18next";

import { isWebUrl, sourceHost } from "@/lib/research";

export interface SourceEntry {
  n?: number;
  title: string;
  url: string;
  publisher?: string;
  date?: string;
}

export interface WebSearchHit {
  title: string;
  url: string;
  age?: string;
  snippet?: string;
}

/**
 * Parses the fenced `<web_results ...>` text returned by `web_search` into structured hits.
 * Returns an empty array when the output does not match that format.
 */
export function parseWebSearchResults(output: string): WebSearchHit[] {
  const match = /<web_results\b[^>]*>\n([\s\S]*?)\n<\/web_results>/.exec(output);
  if (!match) return [];
  const body = match[1]?.trim();
  if (!body || body === "No results.") return [];

  const hits: WebSearchHit[] = [];
  for (const block of body.split(/\n{2,}/)) {
    const lines = block
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean);
    if (lines.length < 2) continue;
    const titleMatch = /^\d+\.\s+(.+)$/.exec(lines[0]!);
    if (!titleMatch) continue;
    const urlLine = lines[1]!;
    const urlMatch = /^(https?:\/\/\S+)(?:\s+\(([^)]+)\))?$/.exec(urlLine);
    if (!urlMatch) continue;
    const url = urlMatch[1]!;
    if (!isWebUrl(url)) continue;
    const title = titleMatch[1]!.trim() || sourceHost(url);
    const age = urlMatch[2]?.trim() || undefined;
    const snippet = lines.slice(2).join(" ").trim() || undefined;
    hits.push({ title, url, age, snippet });
  }
  return hits;
}

/** Trims trailing punctuation that often clings to bare URLs in prose. */
function cleanUrl(raw: string): string {
  return raw.replace(/[),.;:!?]+$/, "");
}

const SOURCE_HEADING_RE =
  /^(?:#{1,6}\s*|\*{1,2})?\s*(?:nguồn(?:\s+tham\s+khảo)?|tham\s+khảo|sources?|references?|citations?)\s*:?\s*(?:\*{1,2})?\s*:?\s*/i;

/**
 * Parses numbered `[n] ... https://...` entries from a source-list block. Supports both:
 * - Single-line packed lists: `[1] Apple VN – AirPods: https://... [2] FPT Shop: https://...`
 * - Multi-line or bulleted lists: `- [1] [Apple VN](https://...)`
 */
function parseNumberedSources(block: string): ResearchSource[] {
  const matches = [...block.matchAll(/(?:^|[\s\-*•])\[(\d+)\]\s*/g)];
  if (matches.length === 0) return [];

  const sources: ResearchSource[] = [];
  const seen = new Set<string>();
  for (let i = 0; i < matches.length; i++) {
    const current = matches[i]!;
    const n = Number(current[1]);
    const start = (current.index ?? 0) + current[0].length;
    const end = i + 1 < matches.length ? (matches[i + 1]!.index ?? block.length) : block.length;
    const segment = block.slice(start, end).trim();
    if (!segment) continue;

    // 1. Markdown link form: [Title](https://...)
    const mdLink = /^\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/.exec(segment);
    let url = "";
    let title = "";
    if (mdLink) {
      title = mdLink[1]!.trim();
      url = cleanUrl(mdLink[2]!);
    } else {
      // 2. Plain URL form: "Title: https://..." or "Title – https://..." or "https://..."
      const urlMatch = /https?:\/\/\S+/.exec(segment);
      if (!urlMatch) continue;
      url = cleanUrl(urlMatch[0]);
      title = segment
        .slice(0, urlMatch.index)
        .replace(/^[:\-–—\s]+/, "")
        .replace(/[:\-–—\s]+$/, "")
        .trim();
    }

    if (!isWebUrl(url) || seen.has(url)) continue;
    seen.add(url);
    sources.push({
      n,
      title: title || sourceHost(url),
      url,
    });
  }
  return sources;
}

/**
 * If an assistant reply ends with a `Nguồn:` / `Sources:` block containing numbered `[n]` web URLs,
 * extracts those structured sources and returns the message body without that raw URL wall.
 */
export function extractTrailingSourcesBlock(text: string): {
  body: string;
  sources: ResearchSource[];
} {
  const trimmed = text.trimEnd();
  if (!trimmed) return { body: text, sources: [] };

  // Find the last paragraph or trailing heading + list section.
  const paragraphs = trimmed.split(/\n{2,}/);
  let startIndex = -1;
  for (let i = paragraphs.length - 1; i >= Math.max(0, paragraphs.length - 3); i--) {
    if (SOURCE_HEADING_RE.test(paragraphs[i]!.trim())) {
      startIndex = i;
      break;
    }
  }
  if (startIndex === -1) return { body: text, sources: [] };

  const tail = paragraphs.slice(startIndex).join("\n\n");
  const withoutHeading = tail.replace(SOURCE_HEADING_RE, "").trim();
  const sources = parseNumberedSources(withoutHeading);
  if (sources.length === 0) return { body: text, sources: [] };

  const body = paragraphs.slice(0, startIndex).join("\n\n").trimEnd();
  return { body, sources };
}

/**
 * Extracts unique web sources used in a reply (and any folded replies in the same run) from:
 * 1. Numbered sources parsed from the reply's trailing `Nguồn:` / `Sources:` block
 * 2. `research_sources` tool calls
 * 3. Completed `web_fetch` tool calls (enriched with titles from `web_search` results)
 */
export function extractMessageSources(
  messages: ChatMessage[],
  knownSources?: ResearchSource[],
  textSources?: ResearchSource[],
): SourceEntry[] {
  const byUrl = new Map<string, SourceEntry>();
  const numberByUrl = new Map<string, number>();
  const searchTitleByUrl = new Map<string, string>();

  if (knownSources) {
    for (const source of knownSources) {
      numberByUrl.set(source.url, source.n);
    }
  }

  // Prefer explicit numbered sources extracted from the answer text first.
  if (textSources) {
    for (const source of textSources) {
      if (!isWebUrl(source.url) || byUrl.has(source.url)) continue;
      byUrl.set(source.url, {
        n: source.n,
        title: source.title || sourceHost(source.url),
        url: source.url,
        publisher: source.publisher,
        date: source.date,
      });
    }
  }

  // First pass: collect titles from web_search outputs so web_fetch URLs get readable titles.
  for (const message of messages) {
    for (const part of message.parts) {
      if (part.type !== "tool" || part.name !== "web_search" || !part.output) continue;
      for (const hit of parseWebSearchResults(part.output)) {
        if (!searchTitleByUrl.has(hit.url)) {
          searchTitleByUrl.set(hit.url, hit.title);
        }
      }
    }
  }

  // Second pass: collect `research_sources` and completed `web_fetch` tool calls.
  for (const message of messages) {
    for (const part of message.parts) {
      if (part.type !== "tool" || part.status === "denied") continue;

      if (part.name === "research_sources") {
        const raw = part.args.sources;
        if (!Array.isArray(raw)) continue;
        for (const item of raw) {
          if (typeof item !== "object" || item === null) continue;
          const { title, url, publisher, date } = item as Record<string, unknown>;
          if (typeof url !== "string" || !isWebUrl(url) || byUrl.has(url)) continue;
          byUrl.set(url, {
            n: numberByUrl.get(url),
            title: typeof title === "string" && title.trim() ? title.trim() : sourceHost(url),
            url,
            publisher:
              typeof publisher === "string" && publisher.trim() ? publisher.trim() : undefined,
            date: typeof date === "string" && date.trim() ? date.trim() : undefined,
          });
        }
      } else if (part.name === "web_fetch" && part.status === "done") {
        const rawUrl = part.args.url;
        if (typeof rawUrl !== "string" || !isWebUrl(rawUrl) || byUrl.has(rawUrl)) continue;
        byUrl.set(rawUrl, {
          n: numberByUrl.get(rawUrl),
          title: searchTitleByUrl.get(rawUrl) ?? sourceHost(rawUrl),
          url: rawUrl,
        });
      }
    }
  }

  return [...byUrl.values()];
}

function summarizeHosts(sources: SourceEntry[]): string {
  const hosts: string[] = [];
  for (const source of sources) {
    const host = sourceHost(source.url);
    if (!hosts.includes(host)) hosts.push(host);
  }
  if (hosts.length === 0) return "";
  if (hosts.length <= 2) return hosts.join(", ");
  return `${hosts.slice(0, 2).join(", ")} +${hosts.length - 2}`;
}

/** Collapsible list of sources used by an assistant reply, following the shadcn AI Elements Sources pattern. */
export function SourcesTrace({ sources }: { sources: SourceEntry[] }) {
  const { t } = useTranslation("chat");
  if (sources.length === 0) return null;

  const hosts = summarizeHosts(sources);

  return (
    <Trace>
      <TraceCollapsible>
        <TraceCollapsibleTrigger>
          <TraceLine>
            <TraceIcon>
              <GlobeIcon />
            </TraceIcon>
            <TraceTitle>{t("message.sources", { count: sources.length })}</TraceTitle>
            {hosts && <TraceDescription className="hidden sm:inline">{hosts}</TraceDescription>}
          </TraceLine>
        </TraceCollapsibleTrigger>
        <TraceCollapsibleContent>
          <ul className="flex flex-col gap-1.5">
            {sources.map((source) => {
              const host = sourceHost(source.url);
              const meta = [source.publisher, source.date].filter(Boolean).join(" · ");
              return (
                <li key={source.url} className="min-w-0">
                  <a
                    href={source.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="group/source flex items-center gap-2 rounded-md py-0.5 text-sm text-muted-foreground transition-colors hover:text-foreground"
                  >
                    {source.n !== undefined ? (
                      <span className="shrink-0 text-xs tabular-nums text-muted-foreground/70">
                        [{source.n}]
                      </span>
                    ) : (
                      <GlobeIcon className="size-3.5 shrink-0 text-muted-foreground/70" />
                    )}
                    <span className="min-w-0 flex-1 truncate">{source.title}</span>
                    <span className="hidden shrink-0 text-xs text-muted-foreground/70 sm:inline">
                      {meta ? `${host} · ${meta}` : host}
                    </span>
                    <ArrowUpRightIcon className="size-3.5 shrink-0 opacity-60 transition-opacity group-hover/source:opacity-100" />
                  </a>
                </li>
              );
            })}
          </ul>
        </TraceCollapsibleContent>
      </TraceCollapsible>
    </Trace>
  );
}
