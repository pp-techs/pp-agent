import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, resolve } from "node:path";
import {
  DEFAULT_AGENT_ID,
  DEFAULT_SHORTCUT,
  GATEWAY_APIS,
  type GatewayConfig,
  isValidAccelerator,
  LANGUAGE_SETTINGS,
  type SettingsFile,
  THINKING_LEVELS,
  type ThinkingLevel,
  TOOL_POLICIES,
  type ToolPolicy,
} from "@workspace/shared";
import { Type } from "typebox";
import { Value } from "typebox/value";
import { emptyWebSearchConfig, readWebSearchConfig } from "./web/config.ts";
import { readAgents } from "./agents.ts";
import { type LegacyInstructions, legacyInstructions, readWorkspaces } from "./workspaces.ts";
import { readScheduledTasks } from "./scheduled-tasks.ts";
import { DEFAULT_VOICE, readVoiceSettings } from "./transcription.ts";
import { readChannelsSettings } from "./channels/settings.ts";
import { readBrowserProfiles } from "./browser-profiles.ts";
import { readComputerApps } from "./computer-apps.ts";

const ModelRefSchema = Type.Object({ provider: Type.String(), modelId: Type.String() });
const GatewaySchema = Type.Object({
  id: Type.String({ minLength: 1 }),
  name: Type.String(),
  api: Type.Union(GATEWAY_APIS.map((api) => Type.Literal(api))),
  baseUrl: Type.String(),
  requiresApiKey: Type.Optional(Type.Boolean()),
  models: Type.Array(
    Type.Object({
      id: Type.String({ minLength: 1 }),
      name: Type.Optional(Type.String()),
      reasoning: Type.Optional(Type.Boolean()),
      images: Type.Optional(Type.Boolean()),
      contextWindow: Type.Optional(Type.Number()),
      maxTokens: Type.Optional(Type.Number()),
    }),
  ),
});
const PolicySchema = Type.Union(TOOL_POLICIES.map((policy) => Type.Literal(policy)));

/**
 * Gateways read from settings.json or a configuration bundle. Entries that do not fit are dropped
 * one by one; files from before keyless gateways have no flag and those gateways need a key.
 */
export function readGateways(raw: unknown): GatewayConfig[] {
  return (Array.isArray(raw) ? raw : [])
    .filter((gateway) => Value.Check(GatewaySchema, gateway))
    .map((gateway) => ({ ...gateway, requiresApiKey: gateway.requiresApiKey !== false }));
}

/** Tool name → policy from settings.json or a configuration bundle; entries that do not fit are dropped. */
export function readToolPolicies(raw: unknown): Record<string, ToolPolicy> {
  const policies: Record<string, ToolPolicy> = {};
  if (typeof raw === "object" && raw !== null) {
    for (const [name, policy] of Object.entries(raw)) {
      if (Value.Check(PolicySchema, policy)) policies[name] = policy;
    }
  }
  return policies;
}

/**
 * Reads a settings file field by field, so one malformed value (say, a hand-edited gateway) falls
 * back to its default without discarding the rest. Files from before agents existed get the
 * default agent.
 */
function parse(raw: unknown): SettingsFile {
  const settings: SettingsFile = {
    defaultModel: null,
    fastModel: null,
    shellEnabled: false,
    yoloMode: false,
    toolPolicies: {},
    disabledSkills: [],
    gateways: [],
    agents: readAgents(null),
    workspaces: readWorkspaces(null, readAgents(null), null),
    workspaceOrder: [],
    activeAgentId: DEFAULT_AGENT_ID,
    thinkingLevel: "off",
    language: "system",
    notifications: true,
    tray: false,
    shortcutEnabled: false,
    shortcut: DEFAULT_SHORTCUT,
    webSearch: emptyWebSearchConfig(),
    pinnedSessions: [],
    scheduledTasks: [],
    voice: { ...DEFAULT_VOICE },
    channels: readChannelsSettings(null),
    memoryEnabled: true,
    browserProfiles: readBrowserProfiles(null),
    computerApps: readComputerApps(null),
    untrustedSkillFolders: [],
  };
  if (typeof raw !== "object" || raw === null) return settings;
  const value = raw as Partial<Record<keyof SettingsFile, unknown>>;
  if (Value.Check(ModelRefSchema, value.defaultModel)) settings.defaultModel = value.defaultModel;
  if (Value.Check(ModelRefSchema, value.fastModel)) settings.fastModel = value.fastModel;
  settings.shellEnabled = value.shellEnabled === true;
  settings.yoloMode = value.yoloMode === true;
  settings.notifications = value.notifications !== false;
  settings.tray = value.tray === true;
  settings.shortcutEnabled = value.shortcutEnabled === true;
  if (typeof value.shortcut === "string" && isValidAccelerator(value.shortcut))
    settings.shortcut = value.shortcut;
  settings.language = LANGUAGE_SETTINGS.find((language) => language === value.language) ?? "system";
  settings.toolPolicies = readToolPolicies(value.toolPolicies);
  if (Array.isArray(value.disabledSkills))
    settings.disabledSkills = value.disabledSkills.filter((name) => typeof name === "string");
  settings.gateways = readGateways(value.gateways);
  settings.agents = readAgents(value.agents);
  // Files from before workspaces carry each agent's folder; they become workspaces here.
  settings.workspaces = readWorkspaces(value.workspaces, settings.agents, value.agents);
  if (Array.isArray(value.workspaceOrder))
    settings.workspaceOrder = [
      ...new Set(value.workspaceOrder.filter((id) => typeof id === "string")),
    ];
  const activeAgentId = value.activeAgentId;
  if (
    typeof activeAgentId === "string" &&
    settings.agents.some((agent) => agent.id === activeAgentId)
  )
    settings.activeAgentId = activeAgentId;
  if (THINKING_LEVELS.includes(value.thinkingLevel as ThinkingLevel))
    settings.thinkingLevel = value.thinkingLevel as ThinkingLevel;
  settings.webSearch = readWebSearchConfig(value.webSearch);
  if (Array.isArray(value.pinnedSessions))
    settings.pinnedSessions = [
      ...new Set(value.pinnedSessions.filter((name) => typeof name === "string")),
    ];
  settings.scheduledTasks = readScheduledTasks(value.scheduledTasks);
  settings.voice = readVoiceSettings(value.voice);
  settings.channels = readChannelsSettings(value.channels);
  settings.memoryEnabled = value.memoryEnabled !== false;
  settings.browserProfiles = readBrowserProfiles(value.browserProfiles);
  settings.computerApps = readComputerApps(value.computerApps);
  if (Array.isArray(value.untrustedSkillFolders))
    settings.untrustedSkillFolders = [
      ...new Set(
        value.untrustedSkillFolders
          .filter((folder): folder is string => typeof folder === "string" && isAbsolute(folder))
          .map((folder) => resolve(folder)),
      ),
    ];
  return settings;
}

/** App settings (`AgentPaths.settingsFile`), owned by this process. */
export class SettingsStore {
  private current: SettingsFile;
  /** Workspace instructions an older file kept here; they move into the folders' AGENTS.md. */
  readonly legacyInstructions: LegacyInstructions[];

  constructor(private readonly path: string) {
    let raw: unknown = null;
    try {
      raw = JSON.parse(readFileSync(path, "utf8"));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT")
        console.error("settings.json could not be read; using defaults.", error);
    }
    this.current = parse(raw);
    this.legacyInstructions = legacyInstructions(
      (raw as { workspaces?: unknown } | null)?.workspaces,
    );
  }

  get(): SettingsFile {
    return this.current;
  }

  /** Applies `change` to a copy and saves it. Synchronous, so two updates never interleave. */
  update(change: (draft: SettingsFile) => void): SettingsFile {
    const draft = structuredClone(this.current);
    change(draft);
    mkdirSync(dirname(this.path), { recursive: true });
    const temp = `${this.path}.tmp`;
    writeFileSync(temp, JSON.stringify(draft, null, 2), { mode: 0o600 });
    renameSync(temp, this.path);
    this.current = draft;
    return draft;
  }
}
