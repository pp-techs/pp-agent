/**
 * The report files: one folder per run under `research/`, the run's own files replaced on later
 * saves, and nothing written through a link that leads out of the workspace.
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { mkdtemp, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ResearchState } from "./research.ts";
import {
  MAX_RESEARCH_TURNS,
  previousOf,
  reportNames,
  researchContinuation,
  researchSection,
  writeNotes,
  writeReport,
} from "./research.ts";
import { afterEach, expect, test } from "vite-plus/test";

const folders: string[] = [];

function state(fields: Partial<ResearchState> = {}): ResearchState {
  return {
    question: "How fast is solar growing?",
    depth: "quick",
    status: "active",
    phase: "writing",
    stalled: false,
    turns: 1,
    visited: [],
    sources: [],
    report: null,
    htmlSaved: false,
    ownedFiles: [],
    ...fields,
  };
}

async function workspace(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "pp-research-files-"));
  folders.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of folders.splice(0)) rmSync(dir, { recursive: true, force: true });
});

test("names a folder per run, and takes the next folder when it is busy", () => {
  const now = new Date(2026, 10, 10);
  expect(reportNames("How fast is solar growing?", now, () => false)).toEqual({
    markdown: "research/how-fast-is-solar-growing-2026-11-10/report.md",
    html: "research/how-fast-is-solar-growing-2026-11-10/report.html",
  });
  expect(
    reportNames("How fast is solar growing?", now, (folder) => folder.endsWith("-2026-11-10")),
  ).toEqual({
    markdown: "research/how-fast-is-solar-growing-2026-11-10-2/report.md",
    html: "research/how-fast-is-solar-growing-2026-11-10-2/report.html",
  });
});

test("writes both files into the run's folder, and a later save reuses it", async () => {
  const dir = await workspace();
  const run = state();
  const first = writeReport(dir, run, "# Report", "<html>report</html>");
  expect(first.markdown).toMatch(/^research\/[^/]+\/report\.md$/);
  expect(readFileSync(join(dir, first.markdown), "utf8")).toBe("# Report");
  expect(readFileSync(join(dir, first.html ?? ""), "utf8")).toBe("<html>report</html>");
  expect(run.report).toEqual(first);

  const second = writeReport(dir, run, "# Report, final", "<html>final</html>");
  expect(second).toEqual(first);
  expect(readFileSync(join(dir, second.markdown), "utf8")).toBe("# Report, final");
});

test.skipIf(process.platform === "win32")(
  "refuses a run folder that is a link leading out of the workspace",
  async () => {
    const dir = await workspace();
    const outside = mkdtempSync(join(tmpdir(), "pp-research-outside-"));
    folders.push(outside);
    const research = join(dir, "research");
    mkdirSync(research, { recursive: true });
    await symlink(outside, join(research, "run"), "dir");

    expect(() =>
      writeReport(
        dir,
        state({ report: { markdown: "research/run/report.md", html: "research/run/report.html" } }),
        "# Report",
        null,
      ),
    ).toThrow(/not inside the workspace/);
  },
);

test("saves helper notes in the run's folder, numbered, and the report joins them", async () => {
  const dir = await workspace();
  const run = state({ phase: "researching" });
  const paths = writeNotes(dir, run, [
    { label: "Market size", task: "Find the size", text: "42 billion [1]" },
    { label: "Helper 2", task: "Find rivals", text: null },
    { label: "Rivals!", task: "Find rivals", text: "Three rivals" },
  ]);
  expect(paths[0]).toMatch(/^research\/[^/]+\/notes\/01-market-size\.md$/);
  expect(paths[1]).toBeNull();
  expect(paths[2]).toMatch(/\/notes\/02-rivals\.md$/);
  expect(readFileSync(join(dir, paths[0] ?? ""), "utf8")).toContain("Find the size");
  expect(run.notes).toEqual([paths[0], paths[2]]);

  // The report goes into the folder the notes took.
  const report = writeReport(dir, run, "# Report", null);
  expect(report.markdown).toBe(`${run.folder}/report.md`);

  run.status = "done";
  expect(previousOf(run)).toEqual({
    question: run.question,
    report: report.markdown,
    notes: `${run.folder}/notes`,
  });
});

test("the continuation tells the agent to save the report when turns run out", () => {
  const run = state({ depth: "standard", phase: "researching", turns: 10 });
  expect(researchContinuation(run)).not.toContain("Stop researching");
  run.turns = MAX_RESEARCH_TURNS.standard - 5;
  expect(researchContinuation(run)).toContain("Stop researching now");
  expect(researchContinuation(run)).toContain("final: true");
});

test("the prompt names the earlier report a run builds on, and only then", () => {
  const run = state({ status: "active", phase: "planning" });
  expect(researchSection(run)).not.toContain("Earlier research");
  run.previous = { question: "Old", report: "research/old/report.md", notes: "research/old/notes" };
  const section = researchSection(run) ?? "";
  expect(section).toContain("research/old/report.md");
  expect(section).toContain("research/old/notes/");
  expect(section).not.toContain("8 helpers");
});

test("the prompt warns when helpers cannot reach the web", () => {
  const run = state({ status: "active", phase: "planning" });
  expect(researchSection(run, { helperWeb: true })).not.toContain("no web access");
  expect(researchSection(run, { helperWeb: false })).toContain("Helpers have no web access");
});
