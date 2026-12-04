import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { strToU8, zipSync } from "fflate";
import { afterEach, beforeEach, describe, expect, test } from "vite-plus/test";
import { McpConfigFile } from "./mcp.ts";
import { PluginLibrary } from "./plugins.ts";
import { SkillLibrary } from "./skills.ts";

const archive = (files: Record<string, string>) =>
  zipSync(
    Object.fromEntries(
      Object.entries(files).map(([path, text]) => [`repo-HEAD/${path}`, strToU8(text)]),
    ),
  );

const MARKETPLACE = {
  ".claude-plugin/marketplace.json": JSON.stringify({
    name: "m",
    owner: { name: "o" },
    plugins: [
      { name: "office", source: "./office" },
      { name: "elsewhere", source: { source: "github", repo: "a/b" } },
      { name: "escape", source: "../outside" },
    ],
  }),
  "office/.claude-plugin/plugin.json": JSON.stringify({ name: "office", description: "Office" }),
  "office/skills/minutes/SKILL.md":
    "---\nname: minutes\ndescription: Write minutes\n---\nSee ${CLAUDE_PLUGIN_ROOT}/form.md",
  "office/form.md": "form",
  "office/commands/brief.md": "# Morning brief\nSummarise the inbox.",
  "office/hooks/hooks.json": "{}",
  "office/.mcp.json": JSON.stringify({
    mcpServers: {
      "google calendar": { type: "http", url: "" },
      notion: { type: "http", url: "https://mcp.notion.com/mcp" },
      shell: { command: "sh" },
      plain: { url: "http://insecure.test/mcp" },
    },
  }),
};

describe("plugins", () => {
  let dir: string;
  let mcp: McpConfigFile;
  let skills: SkillLibrary;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "plugins-"));
    mkdirSync(join(dir, "skills"));
    mcp = new McpConfigFile(join(dir, "mcp.json"));
    skills = new SkillLibrary(join(dir, "skills"));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  const library = (files: Record<string, string>) =>
    new PluginLibrary(dir, skills, mcp, (async () => new Response(archive(files))) as typeof fetch);

  test("lists what a marketplace plugin would add and what it leaves out", async () => {
    const preview = await library(MARKETPLACE).preview("o/repo");
    expect(preview.plugins).toEqual([
      {
        name: "office",
        installedAs: "office",
        description: "Office",
        installed: false,
        skills: ["office-brief", "office-minutes"],
        servers: [{ name: "notion", host: "mcp.notion.com" }],
        unsupported: ["hooks", "localServers"],
      },
    ]);
  });

  test("installs skills, commands and https servers, and removes only those", async () => {
    const plugins = library(MARKETPLACE);
    await plugins.install("o/repo", "office", []);
    const minutes = readFileSync(join(dir, "skills", "office-minutes", "SKILL.md"), "utf8");
    expect(minutes).toContain(join(dir, "plugins", "office", "form.md"));
    expect(readFileSync(join(dir, "skills", "office-brief", "SKILL.md"), "utf8")).toContain(
      "disable-model-invocation: true",
    );
    expect(mcp.servers().map((entry) => entry.settings.name)).toEqual(["notion"]);
    await expect(plugins.install("o/repo", "office", [])).rejects.toThrow();

    await plugins.remove("office");
    expect(existsSync(join(dir, "skills", "office-minutes"))).toBe(false);
    expect(existsSync(join(dir, "plugins", "office"))).toBe(false);
    expect(mcp.servers()).toEqual([]);
    expect(await plugins.list()).toEqual([]);
  });

  test("keeps a skill the person already has", async () => {
    await skills.save(
      { name: "office-minutes", description: "Mine", body: "mine", modelInvocable: true },
      [],
    );
    const plugins = library(MARKETPLACE);
    await plugins.install("o/repo", "office", []);
    expect((await plugins.list())[0]?.skills).toEqual(["office-brief"]);
    await plugins.remove("office");
    expect((await skills.get("office-minutes", [])).body.trim()).toBe("mine");
  });

  test("plugins with the same skill names stay apart", async () => {
    const chat = (plugin: string) =>
      library({
        "skills/configure/SKILL.md": `---\nname: configure\ndescription: Set up\n---\nThen /${plugin}:access.`,
        "skills/access/SKILL.md": "---\nname: access\ndescription: Who may write\n---\nx",
      });
    // The repository's name is the plugin's when it has no manifest.
    await chat("repo").install("o/telegram", "telegram", []);
    await chat("discord").install("o/discord", "discord", []);
    const names = (await skills.list([])).map((skill) => skill.name);
    expect(names).toEqual([
      "discord-access",
      "discord-configure",
      "telegram-access",
      "telegram-configure",
    ]);
    expect((await skills.get("discord-configure", [])).body).toContain("/skill:discord-access");
  });

  test("same name from two repositories: both stay, sharing a connection", async () => {
    const role = () =>
      library({
        ".claude-plugin/plugin.json": JSON.stringify({ name: "office" }),
        "skills/plan/SKILL.md": "---\nname: plan\ndescription: Plan\n---\nx",
        ".mcp.json": JSON.stringify({ notion: { url: "https://mcp.notion.com/mcp" } }),
      });
    await role().install("marketing/office", "office", []);
    const preview = await role().preview("people/office");
    expect(preview.plugins[0]).toMatchObject({ installed: false, installedAs: "office-people" });
    await role().install("people/office", "office", []);
    expect((await skills.list([])).map((skill) => skill.name)).toEqual([
      "office-people-plan",
      "office-plan",
    ]);
    expect((await role().preview("https://github.com/People/office")).plugins[0]?.installed).toBe(
      true,
    );

    await role().remove("office");
    expect(mcp.servers().map((entry) => entry.settings.name)).toEqual(["notion"]);
    await role().remove("office-people");
    expect(mcp.servers()).toEqual([]);
  });

  test("is used only where chosen: its agents plus its workspaces", async () => {
    const plugins = library(MARKETPLACE);
    await plugins.install("o/repo", "office", [], {
      everywhere: false,
      agents: ["hr"],
      workspaces: ["tet"],
    });
    expect(plugins.access("hr", "default").skill("office-minutes")).toBe(true);
    expect(plugins.access("other", "tet").server("notion")).toBe(true);
    expect(plugins.access("other", "default").skill("office-minutes")).toBe(false);
    expect(plugins.access("other", "default").server("notion")).toBe(false);
    // Not a plugin's: the agent's own lists decide.
    expect(plugins.access("other", "default").skill("mine")).toBeUndefined();

    await plugins.setScope("office", { everywhere: true, agents: [], workspaces: [] });
    expect(plugins.access("other", "default").skill("office-minutes")).toBe(true);
  });

  test("long names stay unique and within the limit", async () => {
    const long = "a".repeat(64);
    const plugin = () =>
      library({
        ".claude-plugin/plugin.json": JSON.stringify({ name: long }),
        "skills/plan/SKILL.md": "---\nname: plan\ndescription: Plan\n---\nx",
        "skills/review/SKILL.md": "---\nname: review\ndescription: Review\n---\nx",
      });
    const first = await plugin().preview("one/repo");
    expect(new Set(first.plugins[0]?.skills).size).toBe(2);
    await plugin().install("one/repo", long, []);
    const second = await plugin().preview("two/repo");
    const id = second.plugins[0]?.installedAs ?? "";
    expect(id).not.toBe(long);
    expect(id.length).toBeLessThanOrEqual(64);
  });

  test("keeps a skill the person made again under a plugin skill's name", async () => {
    const plugins = library(MARKETPLACE);
    await plugins.install("o/repo", "office", []);
    rmSync(join(dir, "skills", "office-minutes"), { recursive: true });
    mkdirSync(join(dir, "skills", "office-minutes"));
    writeFileSync(join(dir, "skills", "office-minutes", "SKILL.md"), "mine");
    await plugins.remove("office");
    expect(existsSync(join(dir, "skills", "office-minutes", "SKILL.md"))).toBe(true);
    expect(existsSync(join(dir, "skills", "office-brief"))).toBe(false);
  });

  test("refuses a repository that is not a plugin", async () => {
    await expect(library({ "README.md": "x" }).preview("o/repo")).rejects.toThrow();
  });
});
