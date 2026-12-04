import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { strToU8, zipSync } from "fflate";
import { afterEach, beforeEach, describe, expect, test } from "vite-plus/test";
import { parseSkillSource } from "./skill-source.ts";
import { SkillLibrary } from "./skills.ts";

describe("parseSkillSource", () => {
  test("reads addresses, shorthands and npx commands", () => {
    const plain = { owner: "acme", repo: "tools", tree: [], skills: [] };
    expect(parseSkillSource("acme/tools")).toEqual(plain);
    expect(parseSkillSource("https://github.com/acme/tools.git")).toEqual(plain);
    expect(parseSkillSource("github.com/acme/tools/")).toEqual(plain);
    expect(parseSkillSource("acme/tools@pdf")).toEqual({ ...plain, skills: ["pdf"] });
    expect(parseSkillSource("npx skills add https://github.com/acme/tools --skill pdf -y")).toEqual(
      { ...plain, skills: ["pdf"] },
    );
    expect(
      parseSkillSource("https://github.com/acme/tools/blob/main/skills/pdf/SKILL.md").tree,
    ).toEqual(["main", "skills", "pdf"]);
    expect(parseSkillSource("acme/tools/skills/pdf").tree).toEqual(["HEAD", "skills", "pdf"]);
  });

  test("refuses anything that is not a GitHub repository", () => {
    for (const input of [
      "",
      "tools",
      "./folder/x",
      "https://gitlab.com/acme/tools",
      "git@github.com:acme/tools.git",
      "https://github.com/acme/tools/issues/1",
      "acme/..",
      "acme/tools/..",
      "rm -rf acme/tools",
    ])
      expect(() => parseSkillSource(input), input).toThrow();
  });
});

const skillFile = (name: string, description = "Does it") =>
  strToU8(`---\nname: ${name}\ndescription: ${description}\n---\n\nSteps.\n`);

describe("importing from a repository", () => {
  let dir: string;
  let requested: string[];
  let library: SkillLibrary;
  const archive = zipSync({
    "tools-main/README.md": strToU8("hi"),
    "tools-main/skills/pdf/SKILL.md": skillFile("pdf"),
    "tools-main/skills/pdf/scripts/run.py": strToU8("print(1)"),
    "tools-main/skills/xlsx/SKILL.md": skillFile("xlsx"),
    "tools-main/skills/broken/SKILL.md": skillFile("broken", '""'),
    "tools-main/.agents/deep/copy/pdf/SKILL.md": skillFile("pdf", "Copy"),
  });

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "skill-source-"));
    requested = [];
    library = new SkillLibrary(dir, async (input) => {
      const url = input as string;
      requested.push(url);
      return /\/zip\/(HEAD|feature\/x)$/.test(url)
        ? new Response(Buffer.from(archive))
        : new Response(null, { status: 404 });
    });
  });
  afterEach(() => rm(dir, { recursive: true, force: true }));

  test("lists valid skills once, then installs the chosen ones from the same download", async () => {
    const preview = await library.previewSource("acme/tools");
    expect(preview.skills).toEqual([
      { name: "pdf", description: "Does it", installed: false },
      { name: "xlsx", description: "Does it", installed: false },
    ]);

    await library.importSource("acme/tools", ["pdf"], []);

    expect((await library.list([])).map((skill) => skill.name)).toEqual(["pdf"]);
    expect(await readFile(join(dir, "pdf", "scripts", "run.py"), "utf8")).toBe("print(1)");
    expect(requested).toHaveLength(1);
    expect((await library.previewSource("acme/tools")).skills[0]?.installed).toBe(true);
    await expect(library.importSource("acme/tools", ["pdf"], [])).rejects.toThrow();
  });

  test("finds a branch with a slash and looks only in the folder of the address", async () => {
    const preview = await library.previewSource(
      "https://github.com/acme/tools/tree/feature/x/skills/xlsx",
    );
    expect(preview.skills.map((skill) => skill.name)).toEqual(["xlsx"]);
  });

  test("says when the repository cannot be found", async () => {
    await expect(library.previewSource("https://github.com/acme/tools/tree/nope")).rejects.toThrow(
      "acme/tools",
    );
  });
});
