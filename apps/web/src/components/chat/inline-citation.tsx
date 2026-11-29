import * as React from "react";
import type { ResearchSource } from "@workspace/shared";
import { HoverCard, HoverCardContent, HoverCardTrigger } from "@workspace/ui/components/hover-card";
import { ArrowUpRightIcon, GlobeIcon } from "lucide-react";

import { isWebUrl, sourceHost } from "@/lib/research";

export type CitationSegment =
  | { kind: "text"; text: string }
  | { kind: "citation"; n: number; raw: string };

const CITATION_RE = /\[(\d+)\]/g;

/**
 * Splits a plain string into text and `[n]` citation tokens for numbers that exist in `known`.
 * Unknown `[n]` tokens (such as array indices in prose) stay plain text.
 */
export function parseCitationSegments(
  text: string,
  known: ReadonlySet<number>,
): CitationSegment[] | null {
  if (known.size === 0 || !text.includes("[")) return null;
  CITATION_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  let last = 0;
  let found = false;
  const segments: CitationSegment[] = [];
  while ((match = CITATION_RE.exec(text)) !== null) {
    const n = Number(match[1]);
    if (!known.has(n)) continue;
    found = true;
    if (match.index > last) {
      segments.push({ kind: "text", text: text.slice(last, match.index) });
    }
    segments.push({ kind: "citation", n, raw: match[0] });
    last = match.index + match[0].length;
  }
  if (!found) return null;
  if (last < text.length) {
    segments.push({ kind: "text", text: text.slice(last) });
  }
  return segments;
}

/** An inline `[n]` citation pill that previews the source in a HoverCard and opens its URL on click. */
export function InlineCitation({ source }: { source: ResearchSource }) {
  const safe = isWebUrl(source.url);
  const host = sourceHost(source.url);
  const meta = [source.publisher, source.date].filter(Boolean).join(" · ");

  const pillClass =
    "mx-0.5 inline-flex items-center rounded-full bg-muted px-1.5 py-0.5 align-baseline text-[11px] font-medium leading-none text-muted-foreground tabular-nums no-underline transition-colors hover:bg-accent hover:text-accent-foreground";

  return (
    <HoverCard>
      <HoverCardTrigger
        render={
          safe ? (
            <a
              href={source.url}
              target="_blank"
              rel="noopener noreferrer"
              className={pillClass}
              aria-label={`${source.title} (${host})`}
            />
          ) : (
            <span className={pillClass} />
          )
        }
      >
        {source.n}
      </HoverCardTrigger>
      <HoverCardContent align="start" className="w-72 rounded-2xl p-3">
        <div className="flex flex-col gap-1.5">
          <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
            <GlobeIcon className="size-3.5 shrink-0" />
            <span className="truncate">{host}</span>
            {meta && <span className="shrink-0">· {meta}</span>}
          </div>
          <p className="line-clamp-2 text-sm font-medium text-foreground">{source.title}</p>
          {safe && (
            <a
              href={source.url}
              target="_blank"
              rel="noopener noreferrer"
              className="mt-0.5 inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground hover:underline"
            >
              <span className="truncate">{source.url}</span>
              <ArrowUpRightIcon className="size-3 shrink-0" />
            </a>
          )}
        </div>
      </HoverCardContent>
    </HoverCard>
  );
}

/** Replaces matching `[n]` tokens inside React text children with `<InlineCitation />`. */
export function renderCitationsInChildren(
  children: React.ReactNode,
  sourceMap: ReadonlyMap<number, ResearchSource>,
  known: ReadonlySet<number>,
): React.ReactNode {
  if (known.size === 0) return children;
  return React.Children.map(children, (child, index) => {
    if (typeof child !== "string") return child;
    const segments = parseCitationSegments(child, known);
    if (!segments) return child;
    return segments.map((segment, segIndex) => {
      if (segment.kind === "text") return segment.text;
      const source = sourceMap.get(segment.n);
      if (!source) return segment.raw;
      return <InlineCitation key={`${index}-${segIndex}-${segment.n}`} source={source} />;
    });
  });
}
