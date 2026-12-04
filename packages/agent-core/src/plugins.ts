import { existsSync, readFileSync } from "node:fs";
import { mkdir, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join, posix } from "node:path";
import { parseFrontmatter } from "@earendil-works/pi-coding-agent";
import {
  pluginRule,
  type PluginScope,
  type PluginSourcePreview,
  type PluginSummary,
  type SourcePlugin,
} from "@workspace/shared";
import { unzipSync } from "fflate";
import { stringify } from "yaml";
import { t } from "./i18n.ts";
import type { McpConfigFile } from "./mcp.ts";
import {
  downloadSkillSource,
  parseSkillSource,
  type SkillDownload,
  type SkillSource,
} from "./skill-source.ts";
import { archivePath, validateSkillName, type SkillLibrary } from "./skills.ts";

/*
 * Plugins in Claude Code's format: `.claude-plugin/plugin.json` (optional), `skills/`,
 * `commands/` and `.mcp.json`, listed by `.claude-plugin/marketplace.json` when a repository holds
 * several. Only what cannot run code on its own is installed: skills, commands (as skills the
 * person invokes) and MCP servers reached over https. Hooks, agents and servers that start a
 * program are reported and left out. https://code.claude.com/docs/en/plugins-reference
 */

const MAX_ARCHIVE_BYTES = 100 * 1024 * 1024;
const MAX_NAME_LENGTH = 64;
const NAME = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const decoder = new TextDecoder();
/** Written into each skill folder a plugin installs, with the plugin's id. */
const OWNER_FILE = ".pp-plugin";

function ownerOf(folder: string): string | null {
  try {
    return readFileSync(join(folder, OWNER_FILE), "utf8").trim();
  } catch {
    return null;
  }
}

type Files = Map<string, Uint8Array>;
type JsonObject = Record<string, unknown>;

interface PluginSkill {
  name: string;
  /** Paths inside the skill folder, with their content. */
  files: Files;
}

interface ParsedPlugin {
  name: string;
  description: string;
  version?: string;
  /** Every file of the plugin, for `${CLAUDE_PLUGIN_ROOT}`. */
  files: Files;
  skills: PluginSkill[];
  servers: { name: string; url: string }[];
  unsupported: SourcePlugin["unsupported"];
}

interface Installed {
  /** The name the repository gives it; the registry key may differ (`pluginId`). */
  plugin: string;
  description: string;
  version?: string;
  source: string;
  /** Missing = everywhere. */
  scope?: PluginScope;
  skills: string[];
  /** The mcp.json entries the plugin uses that a plugin added, with the address each had then. */
  servers: { name: string; url: string }[];
}

function asObject(value: unknown): JsonObject | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as JsonObject)
    : null;
}

function json(files: Files, path: string): JsonObject | null {
  const data = files.get(path);
  if (!data) return null;
  try {
    return asObject(JSON.parse(decoder.decode(data)));
  } catch {
    throw new Error(t("plugins.invalidFile", { file: path }));
  }
}

const EVERYWHERE: PluginScope = { everywhere: true, agents: [], workspaces: [] };

function cleanScope(scope: PluginScope | undefined): PluginScope {
  if (!scope || scope.everywhere) return EVERYWHERE;
  return {
    everywhere: false,
    agents: [...new Set(scope.agents)],
    workspaces: [...new Set(scope.workspaces)],
  };
}

const text = (value: unknown) => (typeof value === "string" ? value : "");

/** `name` with `-<n>` at its end, still within the length limit. */
function numbered(name: string, n: number): string {
  const tail = `-${n}`;
  return `${name.slice(0, MAX_NAME_LENGTH - tail.length).replace(/-+$/, "")}${tail}`;
}

/** `<base>-<tail>` within the length limit: the base is shortened, never the tail. */
function joined(base: string, tail: string): string {
  const end = slug(tail);
  const room = MAX_NAME_LENGTH - end.length - 1;
  if (room < 1) return end;
  return `${slug(base).slice(0, room).replace(/-+$/, "")}-${end}`;
}

function slug(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, MAX_NAME_LENGTH)
    .replace(/-+$/, "");
}

/** The files under `folder`, relative to it. */
function within(files: Files, folder: string): Files {
  if (!folder) return files;
  const prefix = `${folder}/`;
  return new Map(
    [...files]
      .filter(([path]) => path.startsWith(prefix))
      .map(([path, data]) => [path.slice(prefix.length), data]),
  );
}

/** A manifest or marketplace path (`./x`) as a folder of the archive; null when it leaves it. */
function relativeFolder(value: string): string | null {
  const clean = posix.normalize(value.replace(/^\.\//, "") || ".").replace(/\/$/, "");
  if (clean.startsWith("/") || clean === ".." || clean.startsWith("../")) return null;
  return clean === "." ? "" : clean;
}

function frontmatterOf(content: string): { frontmatter: JsonObject; body: string } {
  try {
    return parseFrontmatter(content);
  } catch {
    return { frontmatter: {}, body: content };
  }
}

function skillsOf(files: Files, manifest: JsonObject): PluginSkill[] {
  const extra = [manifest.skills].flat().flatMap((path) => {
    const folder = typeof path === "string" ? relativeFolder(path) : null;
    return folder === null ? [] : [folder];
  });
  const roots = new Set<string>();
  for (const path of files.keys()) {
    if (posix.basename(path) !== "SKILL.md") continue;
    const folder = posix.dirname(path) === "." ? "" : posix.dirname(path);
    // `skills/<name>/`, a folder the manifest names, or a plugin that is one skill.
    const listed = ["skills", ...extra].some(
      (base) => folder === base || (posix.dirname(folder) || ".") === (base || "."),
    );
    if (listed || (folder === "" && !manifest.skills)) roots.add(folder);
  }
  return [...roots].map((root) => {
    const own = within(files, root);
    const { frontmatter } = frontmatterOf(decoder.decode(own.get("SKILL.md")));
    const name = text(frontmatter.name) || posix.basename(root) || text(manifest.name);
    return { name: slug(name), files: own };
  });
}

/**
 * What a plugin's skill is called here. Plugins pick plain names (`configure`, `access`), so the
 * plugin's name goes in front, as Claude's `plugin:skill` does; Pi allows no colon in a name.
 */
function scopedName(plugin: string, skill: string): string {
  return skill === plugin || skill.startsWith(`${plugin}-`) ? skill : joined(plugin, skill);
}

/**
 * Renames a plugin's skills after it, in their frontmatter and where one points at another
 * (`/plugin:skill`).
 */
function scopeSkills(plugin: string, id: string, skills: readonly PluginSkill[]): PluginSkill[] {
  // Shortened names can meet: each skill keeps a name of its own.
  const used = new Set<string>();
  const renamed = new Map(
    skills.map((skill) => {
      let name = scopedName(id, skill.name);
      for (let n = 2; used.has(name); n++) name = numbered(scopedName(id, skill.name), n);
      used.add(name);
      return [skill.name, name];
    }),
  );
  const mention = new RegExp(`(?<![\\w/-])/${plugin}:([a-z0-9-]+)`, "g");
  return skills.map((skill) => {
    const name = renamed.get(skill.name) ?? skill.name;
    const files: Files = new Map(
      [...skill.files].map(([path, data]) => {
        if (!path.endsWith(".md")) return [path, data];
        let content = decoder
          .decode(data)
          .replace(mention, (found, other: string) =>
            renamed.has(other) ? `/skill:${renamed.get(other)}` : found,
          );
        if (path === "SKILL.md") {
          const { frontmatter, body } = frontmatterOf(content);
          content = `---\n${stringify({ ...frontmatter, name }).trimEnd()}\n---\n\n${body.trim()}\n`;
        }
        return [path, new TextEncoder().encode(content)];
      }),
    );
    return { name, files };
  });
}

/** `commands/review.md` becomes a skill named `review` that only the person invokes. */
function commandsOf(files: Files): PluginSkill[] {
  return [...within(files, "commands")]
    .filter(([path]) => path.endsWith(".md"))
    .map(([path, data]) => {
      const { frontmatter, body } = frontmatterOf(decoder.decode(data));
      const name = slug(path.slice(0, -3));
      const firstLine =
        body
          .trim()
          .split("\n")[0]
          ?.replace(/^#+\s*/, "") ?? "";
      const description = (text(frontmatter.description) || firstLine || name).slice(0, 1024);
      const head = stringify({ name, description, "disable-model-invocation": true }).trimEnd();
      const content = `---\n${head}\n---\n\n${body.trim()}\n`;
      return { name, files: new Map([["SKILL.md", new TextEncoder().encode(content)]]) };
    });
}

/** The remote servers of `.mcp.json` and the manifest; the rest is reported. */
function serversOf(files: Files, manifest: JsonObject) {
  const file = json(files, ".mcp.json");
  const merged = {
    ...(asObject(file?.mcpServers) ?? file),
    ...asObject(manifest.mcpServers),
  };
  const servers: ParsedPlugin["servers"] = [];
  let local = false;
  for (const [key, value] of Object.entries(merged)) {
    const entry = asObject(value);
    if (!entry) continue;
    if (typeof entry.command === "string") {
      local = true;
      continue;
    }
    // Marketplaces list services they have no address for with an empty one.
    const url = text(entry.url);
    if (!URL.canParse(url) || new URL(url).protocol !== "https:") continue;
    servers.push({ name: slug(key), url });
  }
  return { servers, local };
}

function parsePlugin(files: Files, entry: JsonObject, fallbackName: string): ParsedPlugin {
  const manifest = { ...entry, ...json(files, ".claude-plugin/plugin.json") };
  const name = slug(text(manifest.name) || fallbackName);
  if (!NAME.test(name)) throw new Error(t("plugins.invalidName"));
  const { servers, local } = serversOf(files, manifest);
  const has = (folder: string) => within(files, folder).size > 0;
  const unsupported: SourcePlugin["unsupported"] = [];
  if (has("hooks") || manifest.hooks) unsupported.push("hooks");
  if (has("agents") || manifest.agents) unsupported.push("agents");
  if (local) unsupported.push("localServers");
  // A skill wins over a command of the same name.
  const skills = new Map<string, PluginSkill>();
  for (const skill of [...commandsOf(files), ...skillsOf(files, manifest)])
    if (NAME.test(skill.name)) skills.set(skill.name, skill);
  return {
    name,
    description: text(manifest.description).slice(0, 1024),
    ...(text(manifest.version) ? { version: text(manifest.version) } : {}),
    files,
    skills: [...skills.values()].sort((a, b) => a.name.localeCompare(b.name)),
    servers,
    unsupported,
  };
}

function unpack(source: SkillSource, { data, within: folder }: SkillDownload): Files {
  let total = 0;
  const locate = (path: string) => {
    // GitHub wraps everything in one `<repo>-<ref>` folder.
    const inner = path.slice(path.indexOf("/") + 1);
    if (!folder) return inner;
    return inner.startsWith(`${folder}/`) ? inner.slice(folder.length + 1) : null;
  };
  const entries = unzipSync(new Uint8Array(data), {
    filter: (file) => {
      if (!locate(file.name)) return false;
      total += file.originalSize;
      if (total > MAX_ARCHIVE_BYTES) throw new Error(t("skills.archiveTooLarge"));
      return true;
    },
  });
  const files: Files = new Map();
  for (const [path, content] of Object.entries(entries)) {
    const clean = archivePath(locate(path) ?? "");
    if (clean) files.set(clean, content);
  }
  if (files.size === 0) throw new Error(t("plugins.noneInSource", { repo: source.repo }));
  return files;
}

/** The plugins of a repository: those its marketplace lists, or the repository itself. */
function parsePlugins(source: SkillSource, files: Files): ParsedPlugin[] {
  const marketplace = json(files, ".claude-plugin/marketplace.json");
  const plugins: ParsedPlugin[] = [];
  if (marketplace) {
    const root = text(asObject(marketplace.metadata)?.pluginRoot);
    for (const value of Array.isArray(marketplace.plugins) ? marketplace.plugins : []) {
      const entry = asObject(value);
      // Only plugins kept in this repository; other source types are not downloaded.
      if (!entry || typeof entry.source !== "string") continue;
      const path = entry.source.startsWith(".") ? entry.source : posix.join(root, entry.source);
      const folder = relativeFolder(path);
      if (folder === null) continue;
      const own = within(files, folder);
      if (own.size > 0) plugins.push(parsePlugin(own, entry, text(entry.name)));
    }
  } else if (
    [...files.keys()].some((path) =>
      /^(\.claude-plugin\/plugin\.json|\.mcp\.json|(skills|commands)\/.+)$/.test(path),
    )
  ) {
    const folder = source.tree.length > 1 ? source.tree.at(-1) : undefined;
    plugins.push(parsePlugin(files, {}, folder ?? source.repo));
  }
  if (plugins.length === 0)
    throw new Error(t("plugins.noneInSource", { repo: `${source.owner}/${source.repo}` }));
  return plugins;
}

/** The repository an address points at, however it was written. */
function repository(source: string): string {
  const { owner, repo } = parseSkillSource(source);
  return `${owner}/${repo}`.toLowerCase();
}

/**
 * The name a plugin is installed under. Two repositories may both have `marketing`: the second one
 * takes its owner's name too (`marketing-acme`), so both stay, with their own skill names.
 */
function pluginId(
  registry: Record<string, Installed>,
  name: string,
  source: string,
): { id: string; installed: boolean } {
  const from = repository(source);
  const same = Object.entries(registry).find(
    ([, plugin]) => plugin.plugin === name && repository(plugin.source) === from,
  );
  if (same) return { id: same[0], installed: true };
  if (!Object.hasOwn(registry, name)) return { id: name, installed: false };
  const owned = joined(name, parseSkillSource(source).owner);
  let id = owned;
  for (let n = 2; Object.hasOwn(registry, id); n++) id = numbered(owned, n);
  return { id, installed: false };
}

/** Installed plugins: their skills go into the skill library, their servers into mcp.json. */
export class PluginLibrary {
  /** Installs, removals and scope changes, one after another: each reads and writes plugins.json. */
  private queue: Promise<unknown> = Promise.resolve();
  /** The last repository looked at, so that what gets installed is what was shown. */
  private previewed: { source: string; download: SkillDownload } | null = null;

  constructor(
    /** Holds `plugins.json` and one folder of files per plugin. */
    private readonly agentDir: string,
    private readonly skills: SkillLibrary,
    private readonly mcp: McpConfigFile,
    private readonly request?: typeof fetch,
  ) {}

  async list(): Promise<PluginSummary[]> {
    return Object.entries(await this.read())
      .map(([name, plugin]) => ({
        name,
        description: plugin.description,
        ...(plugin.version ? { version: plugin.version } : {}),
        source: plugin.source,
        scope: cleanScope(plugin.scope),
        skills: plugin.skills,
        servers: plugin.servers.map((server) => server.name),
      }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  /**
   * What plugins allow one conversation; see `pluginRule`. Read from disk each time, because
   * sessions filter their skills and connections synchronously. The choice lives here and never in
   * the workspace folder, so a downloaded folder cannot turn a plugin on.
   */
  access(agentId: string, workspaceId: string) {
    const plugins = Object.values(this.readSync()).map((plugin) => ({
      scope: cleanScope(plugin.scope),
      skills: plugin.skills,
      servers: plugin.servers.map((server) => server.name),
    }));
    return {
      skill: (name: string) => pluginRule(plugins, "skills", name, agentId, workspaceId),
      server: (name: string) => pluginRule(plugins, "servers", name, agentId, workspaceId),
    };
  }

  private serial<T>(work: () => Promise<T>): Promise<T> {
    const next = this.queue.then(work, work);
    this.queue = next.catch(() => undefined);
    return next;
  }

  setScope(name: string, scope: PluginScope): Promise<void> {
    return this.serial(() => this.applyScope(name, scope));
  }

  private async applyScope(name: string, scope: PluginScope): Promise<void> {
    const registry = await this.read();
    const plugin = Object.hasOwn(registry, name) ? registry[name] : undefined;
    if (!plugin) throw new Error(t("plugins.notFound", { name }));
    await this.write({ ...registry, [name]: { ...plugin, scope: cleanScope(scope) } });
  }

  async preview(source: string): Promise<PluginSourcePreview> {
    const parsed = parseSkillSource(source);
    const download = await downloadSkillSource(parsed, this.request);
    this.previewed = { source, download };
    const installed = await this.read();
    return {
      repo: `${parsed.owner}/${parsed.repo}`,
      plugins: parsePlugins(parsed, unpack(parsed, download)).map((plugin) => {
        const { id, installed: has } = pluginId(installed, plugin.name, source);
        return {
          name: plugin.name,
          installedAs: id,
          description: plugin.description,
          installed: has,
          skills: scopeSkills(plugin.name, id, plugin.skills).map((skill) => skill.name),
          servers: plugin.servers.map(({ name, url }) => ({ name, host: new URL(url).host })),
          unsupported: plugin.unsupported,
        };
      }),
    };
  }

  /**
   * Installs one plugin. A skill or server the person already has is kept as it is and not
   * counted as the plugin's, so removing the plugin leaves it.
   */
  install(
    source: string,
    name: string,
    disabled: readonly string[],
    scope?: PluginScope,
  ): Promise<void> {
    return this.serial(() => this.installNow(source, name, disabled, scope));
  }

  private async installNow(
    source: string,
    name: string,
    disabled: readonly string[],
    scope?: PluginScope,
  ): Promise<void> {
    const parsed = parseSkillSource(source);
    const download =
      this.previewed?.source === source
        ? this.previewed.download
        : await downloadSkillSource(parsed, this.request);
    const plugin = parsePlugins(parsed, unpack(parsed, download)).find(
      (candidate) => candidate.name === name,
    );
    if (!plugin) throw new Error(t("plugins.notFound", { name }));
    const registry = await this.read();
    const { id, installed } = pluginId(registry, name, source);
    if (installed) throw new Error(t("plugins.alreadyInstalled", { name }));
    // A broken mcp.json would stop the install halfway, after the skills were written.
    const existing = this.mcp.servers();

    const root = join(this.agentDir, "plugins", id);
    await rm(root, { recursive: true, force: true });
    await writeFiles(root, plugin.files);

    const taken = new Set((await this.skills.list(disabled)).map((skill) => skill.name));
    const added: Installed = {
      plugin: name,
      description: plugin.description,
      ...(plugin.version ? { version: plugin.version } : {}),
      source,
      scope: cleanScope(scope),
      skills: [],
      servers: [],
    };
    for (const skill of scopeSkills(name, id, plugin.skills)) {
      const target = join(this.skills.dir, skill.name);
      if (taken.has(skill.name) || existsSync(target)) continue;
      validateSkillName(skill.name);
      const files: Files = new Map(
        [...skill.files].map(([path, data]) => [
          path,
          path.endsWith(".md")
            ? new TextEncoder().encode(
                decoder.decode(data).replaceAll("${CLAUDE_PLUGIN_ROOT}", root),
              )
            : data,
        ]),
      );
      files.set(OWNER_FILE, new TextEncoder().encode(id));
      await writeFiles(target, files);
      added.skills.push(skill.name);
    }

    const names = new Set(existing.map((entry) => entry.settings.name));
    const trim = (url: string | undefined) => url?.replace(/\/+$/, "");
    const urls = new Set(existing.map((entry) => trim(entry.settings.url)));
    const shared = Object.values(registry).flatMap((other) => other.servers);
    for (const server of plugin.servers) {
      if (!server.name) continue;
      if (urls.has(trim(server.url))) {
        // Another plugin's connection: this one uses it too, so it outlives that plugin.
        const used = shared.find(
          (other) => trim(other.url) === trim(server.url) && names.has(other.name),
        );
        if (used) added.servers.push(used);
        continue;
      }
      const own = joined(id, server.name);
      let serverName = names.has(server.name) ? own : server.name;
      for (let n = 2; names.has(serverName); n++) serverName = numbered(own, n);
      this.mcp.saveServer(undefined, {
        name: serverName,
        description: plugin.description,
        enabled: true,
        transport: "http",
        url: server.url,
        exposure: "codemode",
      });
      names.add(serverName);
      added.servers.push({ name: serverName, url: server.url });
    }
    await this.write({ ...registry, [id]: added });
    this.previewed = null;
  }

  /** Removes what the plugin added. A server the person has since pointed elsewhere stays. */
  remove(name: string): Promise<void> {
    return this.serial(() => this.removeNow(name));
  }

  private async removeNow(name: string): Promise<void> {
    const registry = await this.read();
    const plugin = Object.hasOwn(registry, name) ? registry[name] : undefined;
    if (!plugin) throw new Error(t("plugins.notFound", { name }));
    // A skill the person deleted and made again under the same name is theirs: it has no mark.
    for (const skill of plugin.skills) {
      const folder = join(this.skills.dir, skill);
      if (ownerOf(folder) === name) await rm(folder, { recursive: true, force: true });
    }
    const servers = new Map(
      this.mcp.servers().map((entry) => [entry.settings.name, entry.settings.url]),
    );
    delete registry[name];
    const stillUsed = new Set(
      Object.values(registry).flatMap((other) => other.servers.map((server) => server.name)),
    );
    for (const server of plugin.servers)
      if (!stillUsed.has(server.name) && servers.get(server.name) === server.url)
        this.mcp.deleteServer(server.name);
    await rm(join(this.agentDir, "plugins", name), { recursive: true, force: true });
    await this.write(registry);
  }

  private async read(): Promise<Record<string, Installed>> {
    return this.readSync();
  }

  private readSync(): Record<string, Installed> {
    try {
      const parsed: unknown = JSON.parse(readFileSync(join(this.agentDir, "plugins.json"), "utf8"));
      return (asObject(asObject(parsed)?.plugins) ?? {}) as Record<string, Installed>;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return {};
      throw error;
    }
  }

  private async write(plugins: Record<string, Installed>): Promise<void> {
    const file = join(this.agentDir, "plugins.json");
    const temporary = `${file}.${process.pid}.${Date.now()}.tmp`;
    await writeFile(temporary, `${JSON.stringify({ plugins }, null, 2)}\n`);
    await rename(temporary, file);
  }
}

async function writeFiles(root: string, files: Files): Promise<void> {
  for (const [path, content] of files) {
    const destination = join(root, ...path.split("/"));
    await mkdir(dirname(destination), { recursive: true });
    await writeFile(destination, content);
  }
}
