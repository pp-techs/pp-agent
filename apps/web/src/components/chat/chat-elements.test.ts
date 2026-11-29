import type { ChatMessage, ResearchSource } from "@workspace/shared";
import { describe, expect, it } from "vite-plus/test";

import { extractChangedFiles } from "@/components/chat/changed-files-trace";
import { parseCitationSegments } from "@/components/chat/inline-citation";
import {
  extractMessageSources,
  extractTrailingSourcesBlock,
  parseWebSearchResults,
} from "@/components/chat/sources-trace";

describe("parseCitationSegments", () => {
  const known = new Set([1, 2]);

  it("splits known [n] citations while leaving unknown indices as text", () => {
    expect(parseCitationSegments("Revenue grew 20% [1] and [99] stayed flat [2].", known)).toEqual([
      { kind: "text", text: "Revenue grew 20% " },
      { kind: "citation", n: 1, raw: "[1]" },
      { kind: "text", text: " and [99] stayed flat " },
      { kind: "citation", n: 2, raw: "[2]" },
      { kind: "text", text: "." },
    ]);
  });

  it("returns null when there are no matching citations", () => {
    expect(parseCitationSegments("No citations [3] here.", known)).toBeNull();
    expect(parseCitationSegments("Plain text.", known)).toBeNull();
    expect(parseCitationSegments("Anything [1]", new Set())).toBeNull();
  });
});

describe("extractTrailingSourcesBlock", () => {
  it("extracts packed Vietnamese Nguồn paragraph and strips it from the body", () => {
    const raw =
      "Giá AirPods 5 tại Apple VN là 4.990.000đ [1], tại FPT Shop là 4.890.000đ [2].\n\n" +
      "**Nguồn:** [1] Apple VN – Mua AirPods 5: https://www.apple.com/vn/shop/buy-airpods/airpods-5 " +
      "[2] FPT Shop – AirPods 5: https://fptshop.com.vn/phu-kien/tai-nghe-airpods-5";

    const result = extractTrailingSourcesBlock(raw);
    expect(result.body).toBe(
      "Giá AirPods 5 tại Apple VN là 4.990.000đ [1], tại FPT Shop là 4.890.000đ [2].",
    );
    expect(result.sources).toEqual([
      {
        n: 1,
        title: "Apple VN – Mua AirPods 5",
        url: "https://www.apple.com/vn/shop/buy-airpods/airpods-5",
      },
      {
        n: 2,
        title: "FPT Shop – AirPods 5",
        url: "https://fptshop.com.vn/phu-kien/tai-nghe-airpods-5",
      },
    ]);
  });

  it("extracts multi-line markdown source lists under a Sources heading", () => {
    const raw =
      "Summary with citation [1].\n\n### Sources\n\n- [1] [Official Docs](https://example.com/docs)\n- [2] Blog post - https://blog.example.com/post.";

    const result = extractTrailingSourcesBlock(raw);
    expect(result.body).toBe("Summary with citation [1].");
    expect(result.sources).toEqual([
      { n: 1, title: "Official Docs", url: "https://example.com/docs" },
      { n: 2, title: "Blog post", url: "https://blog.example.com/post" },
    ]);
  });

  it("leaves normal text untouched when there is no trailing source block", () => {
    const raw = "Just a regular answer mentioning [1] without a source list.";
    expect(extractTrailingSourcesBlock(raw)).toEqual({ body: raw, sources: [] });
  });
});

describe("parseWebSearchResults", () => {
  it("parses fenced <web_results> output into structured hits", () => {
    const output = [
      '<web_results query="airpods 5" via=exa>',
      "1. Apple VN – AirPods 5",
      "   https://www.apple.com/vn/airpods-5 (2 days ago)",
      "   Official pricing and specs.",
      "",
      "2. FPT Shop",
      "   https://fptshop.com.vn/airpods-5",
      "</web_results>",
    ].join("\n");

    expect(parseWebSearchResults(output)).toEqual([
      {
        title: "Apple VN – AirPods 5",
        url: "https://www.apple.com/vn/airpods-5",
        age: "2 days ago",
        snippet: "Official pricing and specs.",
      },
      {
        title: "FPT Shop",
        url: "https://fptshop.com.vn/airpods-5",
        age: undefined,
        snippet: undefined,
      },
    ]);
  });
});

describe("extractMessageSources", () => {
  it("deduplicates valid web sources and skips unsafe URLs or denied calls", () => {
    const known: ResearchSource[] = [
      { n: 1, title: "Docs", url: "https://example.com/a", publisher: "Example" },
    ];
    const messages: ChatMessage[] = [
      {
        id: "m1",
        role: "assistant",
        parts: [
          {
            type: "tool",
            toolCallId: "t1",
            name: "research_sources",
            status: "done",
            args: {
              sources: [
                { title: "Docs", url: "https://example.com/a", publisher: "Example", date: "2026" },
                { title: "Duplicate", url: "https://example.com/a" },
                { title: "Bad", url: "javascript:alert(1)" },
                { title: "", url: "https://www.test.dev/page" },
              ],
            },
          },
          {
            type: "tool",
            toolCallId: "t2",
            name: "research_sources",
            status: "denied",
            args: {
              sources: [{ title: "Denied", url: "https://denied.example.com" }],
            },
          },
        ],
      },
    ];

    expect(extractMessageSources(messages, known)).toEqual([
      { n: 1, title: "Docs", url: "https://example.com/a", publisher: "Example", date: "2026" },
      {
        n: undefined,
        title: "test.dev",
        url: "https://www.test.dev/page",
        publisher: undefined,
        date: undefined,
      },
    ]);
  });

  it("extracts completed web_fetch URLs enriched with titles from web_search results", () => {
    const messages: ChatMessage[] = [
      {
        id: "m1",
        role: "assistant",
        parts: [
          {
            type: "tool",
            toolCallId: "s1",
            name: "web_search",
            status: "done",
            args: { query: "airpods 5" },
            output:
              '<web_results query="airpods 5" via=exa>\n1. Apple VN – AirPods 5\n   https://www.apple.com/vn/airpods-5\n</web_results>',
          },
          {
            type: "tool",
            toolCallId: "f1",
            name: "web_fetch",
            status: "done",
            args: { url: "https://www.apple.com/vn/airpods-5" },
          },
          {
            type: "tool",
            toolCallId: "f2",
            name: "web_fetch",
            status: "error",
            args: { url: "https://failed.example.com" },
          },
        ],
      },
    ];

    expect(extractMessageSources(messages)).toEqual([
      {
        n: undefined,
        title: "Apple VN – AirPods 5",
        url: "https://www.apple.com/vn/airpods-5",
      },
    ]);
  });
});

describe("extractChangedFiles", () => {
  it("extracts deduplicated paths only from completed edit/write tools", () => {
    const messages: ChatMessage[] = [
      {
        id: "m1",
        role: "assistant",
        parts: [
          {
            type: "tool",
            toolCallId: "1",
            name: "write",
            status: "done",
            args: { path: "docs/plan.md" },
          },
          {
            type: "tool",
            toolCallId: "2",
            name: "edit",
            status: "done",
            args: { path: "docs/plan.md" },
          },
          {
            type: "tool",
            toolCallId: "3",
            name: "office_edit",
            status: "done",
            args: { path: "report.docx" },
          },
          {
            type: "tool",
            toolCallId: "4",
            name: "write",
            status: "error",
            args: { path: "failed.txt" },
          },
          {
            type: "tool",
            toolCallId: "5",
            name: "read",
            status: "done",
            args: { path: "README.md" },
          },
        ],
      },
    ];

    expect(extractChangedFiles(messages)).toEqual(["docs/plan.md", "report.docx"]);
  });
});
