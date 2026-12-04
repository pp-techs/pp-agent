import type {
  DesktopBridge,
  EmailAccountSettings,
  McpServerSettings,
  RemoteAccessStatus,
  SaveAgentInput,
  SaveScheduledTaskInput,
  SaveSkillInput,
  SaveTelegramInput,
  SaveWebSearchInput,
  SaveWorkspaceInput,
  SaveZaloInput,
  SearchProviderId,
  TelegramStatus,
  ToolPolicy,
  ToolSummary,
  VoiceModelPreset,
  VoiceSettings,
  ZaloStatus,
  PluginScope,
} from "@workspace/shared";
import { queryOptions, useMutation, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";

import { queryKeys, workspacesQuery } from "@/lib/queries";

function showError(error: Error) {
  toast.error(error.message);
}

/** Saved notes (newest first) and the global memory switch. */
export const memoryQuery = (bridge: DesktopBridge) =>
  queryOptions({
    queryKey: queryKeys.memory,
    queryFn: () => bridge.agent.command({ type: "get_memory" }),
  });

/** Mutations of Settings › Memory; the agent also reports changes with `settings_changed`. */
export function useMemoryCommands(bridge: DesktopBridge) {
  const queryClient = useQueryClient();
  const invalidate = () => queryClient.invalidateQueries({ queryKey: queryKeys.memory });
  const setEnabled = useMutation({
    mutationFn: (enabled: boolean) => bridge.agent.command({ type: "set_memory_enabled", enabled }),
    onSuccess: (view) => queryClient.setQueryData(queryKeys.memory, view),
    onError: showError,
  });
  const save = useMutation({
    mutationFn: (input: {
      id?: string;
      text: string;
      tag: string | null;
      workspaceId: string | null;
      /** Omitted keeps the note's pin when editing. */
      pinned?: boolean;
    }) => bridge.agent.command({ type: "save_memory_entry", ...input }),
    onSuccess: invalidate,
    onError: showError,
  });
  const remove = useMutation({
    mutationFn: (id: string) => bridge.agent.command({ type: "delete_memory_entry", id }),
    onSuccess: invalidate,
    onError: showError,
  });
  const clear = useMutation({
    mutationFn: () => bridge.agent.command({ type: "clear_memory" }),
    onSuccess: invalidate,
    onError: showError,
  });
  return { setEnabled, save, remove, clear };
}

/** Scheduled tasks with their running state and next run; the agent reports changes. */
export const scheduledTasksQuery = (bridge: DesktopBridge) =>
  queryOptions({
    queryKey: queryKeys.scheduledTasks,
    queryFn: () => bridge.agent.command({ type: "list_scheduled_tasks" }),
  });

/** Mutations of Settings › Scheduled tasks; each refetches the list. */
export function useScheduledTaskCommands(bridge: DesktopBridge) {
  const queryClient = useQueryClient();
  const invalidate = () => queryClient.invalidateQueries({ queryKey: queryKeys.scheduledTasks });
  const save = useMutation({
    mutationFn: (task: SaveScheduledTaskInput) =>
      bridge.agent.command({ type: "save_scheduled_task", task }),
    onSuccess: invalidate,
  });
  const remove = useMutation({
    mutationFn: (id: string) => bridge.agent.command({ type: "delete_scheduled_task", id }),
    onSuccess: invalidate,
    onError: showError,
  });
  const setEnabled = useMutation({
    mutationFn: (input: { id: string; enabled: boolean }) =>
      bridge.agent.command({ type: "set_scheduled_task_enabled", ...input }),
    onSuccess: invalidate,
    onError: showError,
  });
  const run = useMutation({
    mutationFn: (id: string) => bridge.agent.command({ type: "run_scheduled_task", id }),
    onSuccess: invalidate,
    onError: showError,
  });
  return { save, remove, setEnabled, run };
}

/** The voice input setting, the providers that can transcribe, and whether it is ready to use. */
export const voiceQuery = (bridge: DesktopBridge) =>
  queryOptions({
    queryKey: queryKeys.voice,
    queryFn: () => bridge.agent.command({ type: "get_voice" }),
  });

export function useSaveVoice(bridge: DesktopBridge) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (config: VoiceSettings) => bridge.agent.command({ type: "save_voice", config }),
    onSuccess: (view) => queryClient.setQueryData(queryKeys.voice, view),
    onError: showError,
  });
}

/** Downloads a local whisper model; the answer refreshes the voice view (the model is there). */
export function useInstallVoiceModel(bridge: DesktopBridge) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (model: VoiceModelPreset) =>
      bridge.agent.command({ type: "install_voice_model", model }),
    onSuccess: (view) => queryClient.setQueryData(queryKeys.voice, view),
    onError: showError,
  });
}

/** Whether the agent is registered to run in the background (at login, without the window). */
export const serviceStatusQuery = (bridge: DesktopBridge) =>
  queryOptions({
    queryKey: queryKeys.serviceStatus,
    queryFn: () => bridge.agent.command({ type: "get_service_status" }),
  });

/** Every Telegram account: connection, bot, paired person and the open pairing code, if any. */
export const telegramAccountsQuery = (bridge: DesktopBridge) =>
  queryOptions({
    queryKey: queryKeys.telegramStatus,
    queryFn: () => bridge.agent.command({ type: "list_telegram_accounts" }),
  });

/** Every Zalo account: connection, bot, paired person and the open pairing code, if any. */
export const zaloAccountsQuery = (bridge: DesktopBridge) =>
  queryOptions({
    queryKey: queryKeys.zaloStatus,
    queryFn: () => bridge.agent.command({ type: "list_zalo_accounts" }),
  });

/** `list` with `account` put in place of the one that has its id, or added at the end. */
function withAccount<A extends { id: string }>(list: A[] | undefined, account: A): A[] {
  const rest = list ?? [];
  return rest.some((item) => item.id === account.id)
    ? rest.map((item) => (item.id === account.id ? account : item))
    : [...rest, account];
}

/** Mutations of Settings › Advanced › Background; each stores the status it returns. */
export function useBackgroundCommands(bridge: DesktopBridge) {
  const queryClient = useQueryClient();
  const setInstalled = useMutation({
    mutationFn: (installed: boolean) =>
      bridge.agent.command({ type: "set_service_installed", installed }),
    onSuccess: (status) => queryClient.setQueryData(queryKeys.serviceStatus, status),
    onError: showError,
  });
  const telegramSaved = (status: TelegramStatus) =>
    queryClient.setQueryData<TelegramStatus[]>(queryKeys.telegramStatus, (list) =>
      withAccount(list, status),
    );
  const saveTelegram = useMutation({
    mutationFn: (config: SaveTelegramInput) =>
      bridge.agent.command({ type: "save_telegram", config }),
    onSuccess: telegramSaved,
    onError: showError,
  });
  const startPairing = useMutation({
    mutationFn: (accountId: string) =>
      bridge.agent.command({ type: "start_telegram_pairing", accountId }),
    onSuccess: telegramSaved,
    onError: showError,
  });
  const forgetTelegram = useMutation({
    mutationFn: (accountId: string) => bridge.agent.command({ type: "forget_telegram", accountId }),
    onSuccess: (list) => queryClient.setQueryData(queryKeys.telegramStatus, list),
    onError: showError,
  });
  const zaloSaved = (status: ZaloStatus) =>
    queryClient.setQueryData<ZaloStatus[]>(queryKeys.zaloStatus, (list) =>
      withAccount(list, status),
    );
  const saveZalo = useMutation({
    mutationFn: (config: SaveZaloInput) => bridge.agent.command({ type: "save_zalo", config }),
    onSuccess: zaloSaved,
    onError: showError,
  });
  const startZaloPairing = useMutation({
    mutationFn: (accountId: string) =>
      bridge.agent.command({ type: "start_zalo_pairing", accountId }),
    onSuccess: zaloSaved,
    onError: showError,
  });
  const forgetZalo = useMutation({
    mutationFn: (accountId: string) => bridge.agent.command({ type: "forget_zalo", accountId }),
    onSuccess: (list) => queryClient.setQueryData(queryKeys.zaloStatus, list),
    onError: showError,
  });
  return {
    setInstalled,
    saveTelegram,
    startPairing,
    forgetTelegram,
    saveZalo,
    startZaloPairing,
    forgetZalo,
  };
}

/** Tools the agent can use, including those of connected MCP servers. */
export const toolsQuery = (bridge: DesktopBridge) =>
  queryOptions({
    queryKey: queryKeys.tools,
    queryFn: () => bridge.agent.command({ type: "list_tools" }),
  });

export const skillsQuery = (bridge: DesktopBridge) =>
  queryOptions({
    queryKey: queryKeys.skills,
    queryFn: () => bridge.agent.command({ type: "list_skills" }),
  });

/** Skills in the workspace folder's `.agents/skills`; keyed by folder so each workspace has its own. */
export const workspaceSkillsQuery = (bridge: DesktopBridge, workspaceDir: string | null) =>
  queryOptions({
    queryKey: [...queryKeys.skills, "workspace", workspaceDir] as const,
    queryFn: () => bridge.agent.command({ type: "list_workspace_skills" }),
  });

/** Skills in the `.agents/skills` of every workspace folder, for the agent editor's skill list. */
export const workspaceSkillOptionsQuery = (bridge: DesktopBridge) =>
  queryOptions({
    queryKey: [...queryKeys.skills, "workspace-options"] as const,
    queryFn: () => bridge.agent.command({ type: "list_workspace_skill_options" }),
  });

export const skillQuery = (bridge: DesktopBridge, name: string) =>
  queryOptions({
    queryKey: queryKeys.skill(name),
    queryFn: () => bridge.agent.command({ type: "get_skill", name }),
  });

/** Waits for servers to finish connecting, so it can take a few seconds. */
export const mcpQuery = (bridge: DesktopBridge) =>
  queryOptions({
    queryKey: queryKeys.mcp,
    queryFn: () => bridge.agent.command({ type: "list_mcp_servers" }),
    retry: false,
  });

/** Mailboxes the agent may use (Connectors › Email); passwords stay on the computer. */
export const emailQuery = (bridge: DesktopBridge) =>
  queryOptions({
    queryKey: queryKeys.email,
    queryFn: () => bridge.agent.command({ type: "list_email_accounts" }),
    retry: false,
  });

function useInvalidateEmail() {
  const queryClient = useQueryClient();
  return () => queryClient.invalidateQueries({ queryKey: queryKeys.email });
}

export function useSaveEmailAccount(bridge: DesktopBridge) {
  const invalidate = useInvalidateEmail();
  return useMutation({
    mutationFn: (input: {
      originalName?: string;
      account: EmailAccountSettings;
      password?: string;
    }) => bridge.agent.command({ type: "save_email_account", ...input }),
    onError: showError,
    onSettled: invalidate,
  });
}

export function useDeleteEmailAccount(bridge: DesktopBridge) {
  const invalidate = useInvalidateEmail();
  return useMutation({
    mutationFn: (name: string) => bridge.agent.command({ type: "delete_email_account", name }),
    onError: showError,
    onSettled: invalidate,
  });
}

export function useTestEmailAccount(bridge: DesktopBridge) {
  const invalidate = useInvalidateEmail();
  return useMutation({
    mutationFn: (name: string) => bridge.agent.command({ type: "test_email_account", name }),
    onSettled: invalidate,
  });
}

export const mcpJsonQuery = (bridge: DesktopBridge) =>
  queryOptions({
    queryKey: queryKeys.mcpJson,
    queryFn: () => bridge.agent.command({ type: "get_mcp_json" }),
    // Always start the editor from the file on disk.
    staleTime: 0,
    gcTime: 0,
  });

// ---------------------------------------------------------------------------------------------
// Tools
// ---------------------------------------------------------------------------------------------

export function useSetShellEnabled(bridge: DesktopBridge) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (shellEnabled: boolean) =>
      bridge.agent.command({ type: "update_settings", patch: { shellEnabled } }),
    onSuccess: (settings) => {
      queryClient.setQueryData(queryKeys.settings, settings);
      void queryClient.invalidateQueries({ queryKey: queryKeys.tools });
    },
    onError: showError,
  });
}

export function useSetYoloMode(bridge: DesktopBridge) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (yoloMode: boolean) =>
      bridge.agent.command({ type: "update_settings", patch: { yoloMode } }),
    onSuccess: (settings) => {
      queryClient.setQueryData(queryKeys.settings, settings);
      void queryClient.invalidateQueries({ queryKey: queryKeys.tools });
    },
    onError: showError,
  });
}

export function useSetToolPolicy(bridge: DesktopBridge) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: { name: string; policy: ToolPolicy }) =>
      bridge.agent.command({ type: "set_tool_policy", ...input }),
    onMutate: async ({ name, policy }) => {
      // Show the new choice right away; the effective state comes back with the refetch.
      await queryClient.cancelQueries({ queryKey: queryKeys.tools });
      const previous = queryClient.getQueryData<ToolSummary[]>(queryKeys.tools);
      queryClient.setQueryData<ToolSummary[]>(queryKeys.tools, (tools) =>
        tools?.map((tool) => (tool.name === name ? { ...tool, policy } : tool)),
      );
      return { previous };
    },
    onError: (error, _input, context) => {
      if (context?.previous) queryClient.setQueryData(queryKeys.tools, context.previous);
      showError(error);
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: queryKeys.tools }),
  });
}

// ---------------------------------------------------------------------------------------------
// Web search
// ---------------------------------------------------------------------------------------------

export const webSearchQuery = (bridge: DesktopBridge) =>
  queryOptions({
    queryKey: queryKeys.webSearch,
    queryFn: () => bridge.agent.command({ type: "list_web_search" }),
  });

export function useSaveWebSearch(bridge: DesktopBridge) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (config: SaveWebSearchInput) =>
      bridge.agent.command({ type: "save_web_search", config }),
    onSuccess: (view) => queryClient.setQueryData(queryKeys.webSearch, view),
    onError: showError,
  });
}

export function useTestWebSearch(bridge: DesktopBridge) {
  return useMutation({
    mutationFn: (provider: SearchProviderId) =>
      bridge.agent.command({ type: "test_web_search", provider }),
    onError: showError,
  });
}

// ---------------------------------------------------------------------------------------------
// Skills
// ---------------------------------------------------------------------------------------------

function useInvalidateSkills() {
  const queryClient = useQueryClient();
  return () =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: queryKeys.skills }),
      queryClient.invalidateQueries({ queryKey: ["skill"] }),
    ]);
}

export function useSetSkillEnabled(bridge: DesktopBridge) {
  const invalidate = useInvalidateSkills();
  return useMutation({
    mutationFn: (input: { name: string; enabled: boolean }) =>
      bridge.agent.command({ type: "set_skill_enabled", ...input }),
    onError: showError,
    onSettled: invalidate,
  });
}

export function useSaveSkill(bridge: DesktopBridge) {
  const invalidate = useInvalidateSkills();
  return useMutation({
    mutationFn: (skill: SaveSkillInput) => bridge.agent.command({ type: "save_skill", skill }),
    onSuccess: invalidate,
    onError: showError,
  });
}

export function useDeleteSkill(bridge: DesktopBridge) {
  const invalidate = useInvalidateSkills();
  return useMutation({
    mutationFn: (name: string) => bridge.agent.command({ type: "delete_skill", name }),
    onSuccess: invalidate,
    onError: showError,
  });
}

export function useImportSkill(bridge: DesktopBridge) {
  const invalidate = useInvalidateSkills();
  return useMutation({
    mutationFn: (path: string) => bridge.agent.command({ type: "import_skill", path }),
    onSuccess: invalidate,
    onError: showError,
  });
}

/** Errors show in the dialog, next to what the person typed. */
export function usePreviewSkillSource(bridge: DesktopBridge) {
  return useMutation({
    mutationFn: (source: string) => bridge.agent.command({ type: "preview_skill_source", source }),
  });
}

export function useImportSkillSource(bridge: DesktopBridge) {
  const invalidate = useInvalidateSkills();
  return useMutation({
    mutationFn: (input: { source: string; names: string[] }) =>
      bridge.agent.command({ type: "import_skill_source", ...input }),
    onSuccess: invalidate,
  });
}

// ---------------------------------------------------------------------------------------------
// Plugins
// ---------------------------------------------------------------------------------------------

export function pluginsQuery(bridge: DesktopBridge) {
  return queryOptions({
    queryKey: ["plugins"],
    queryFn: () => bridge.agent.command({ type: "list_plugins" }),
  });
}

export function usePreviewPluginSource(bridge: DesktopBridge) {
  return useMutation({
    mutationFn: (source: string) => bridge.agent.command({ type: "preview_plugin_source", source }),
  });
}

/** Installing and removing change the plugin list, the skills and the MCP servers. */
function useInvalidatePlugins() {
  const queryClient = useQueryClient();
  return () =>
    Promise.all(
      [["plugins"], queryKeys.skills, ["skill"], queryKeys.mcp, queryKeys.mcpJson].map((queryKey) =>
        queryClient.invalidateQueries({ queryKey }),
      ),
    );
}

export function useInstallPlugin(bridge: DesktopBridge) {
  const invalidate = useInvalidatePlugins();
  return useMutation({
    mutationFn: (input: { source: string; name: string; scope: PluginScope }) =>
      bridge.agent.command({ type: "install_plugin", ...input }),
    onSettled: invalidate,
  });
}

export function useSetPluginScope(bridge: DesktopBridge) {
  const invalidate = useInvalidatePlugins();
  return useMutation({
    mutationFn: (input: { name: string; scope: PluginScope }) =>
      bridge.agent.command({ type: "set_plugin_scope", ...input }),
    onError: showError,
    onSettled: invalidate,
  });
}

export function useRemovePlugin(bridge: DesktopBridge) {
  const invalidate = useInvalidatePlugins();
  return useMutation({
    mutationFn: (name: string) => bridge.agent.command({ type: "remove_plugin", name }),
    onError: showError,
    onSettled: invalidate,
  });
}

// ---------------------------------------------------------------------------------------------
// MCP servers
// ---------------------------------------------------------------------------------------------

function useInvalidateMcp() {
  const queryClient = useQueryClient();
  return () =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: queryKeys.mcp }),
      queryClient.invalidateQueries({ queryKey: queryKeys.mcpJson }),
      queryClient.invalidateQueries({ queryKey: queryKeys.tools }),
    ]);
}

export function useSaveMcpServer(bridge: DesktopBridge) {
  const invalidate = useInvalidateMcp();
  return useMutation({
    mutationFn: (input: { originalName?: string; server: McpServerSettings }) =>
      bridge.agent.command({ type: "save_mcp_server", ...input }),
    onError: showError,
    onSettled: invalidate,
  });
}

export function useDeleteMcpServer(bridge: DesktopBridge) {
  const invalidate = useInvalidateMcp();
  return useMutation({
    mutationFn: (name: string) => bridge.agent.command({ type: "delete_mcp_server", name }),
    onError: showError,
    onSettled: invalidate,
  });
}

export function useReconnectMcpServer(bridge: DesktopBridge) {
  const invalidate = useInvalidateMcp();
  return useMutation({
    mutationFn: (name: string) => bridge.agent.command({ type: "reconnect_mcp_server", name }),
    onError: showError,
    onSettled: invalidate,
  });
}

export function useMcpSignIn(bridge: DesktopBridge) {
  const invalidate = useInvalidateMcp();
  return useMutation({
    mutationFn: (name: string) => bridge.agent.command({ type: "mcp_sign_in", name }),
    onError: showError,
    onSettled: invalidate,
  });
}

export function useMcpSignOut(bridge: DesktopBridge) {
  const invalidate = useInvalidateMcp();
  return useMutation({
    mutationFn: (name: string) => bridge.agent.command({ type: "mcp_sign_out", name }),
    onError: showError,
    onSettled: invalidate,
  });
}

export function useSaveMcpJson(bridge: DesktopBridge) {
  const invalidate = useInvalidateMcp();
  return useMutation({
    mutationFn: (text: string) => bridge.agent.command({ type: "save_mcp_json", text }),
    onSuccess: invalidate,
    onError: showError,
  });
}

// ---------------------------------------------------------------------------------------------
// Agents
// ---------------------------------------------------------------------------------------------

/** App tools an agent can be limited to, with whether Settings › Advanced › Tools turned them off. */
export const agentToolOptionsQuery = (bridge: DesktopBridge) =>
  queryOptions({
    queryKey: queryKeys.agentToolOptions,
    queryFn: () => bridge.agent.command({ type: "list_agent_tool_options" }),
  });

/** Picking or deleting an agent can also change `activeAgentId` in the settings. */
function useInvalidateAgents() {
  const queryClient = useQueryClient();
  return () =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: queryKeys.agents }),
      queryClient.invalidateQueries({ queryKey: queryKeys.settings }),
    ]);
}

export function useSaveAgent(bridge: DesktopBridge) {
  const invalidate = useInvalidateAgents();
  return useMutation({
    mutationFn: (agent: SaveAgentInput) => bridge.agent.command({ type: "save_agent", agent }),
    onSuccess: invalidate,
  });
}

export function useDeleteAgent(bridge: DesktopBridge) {
  const invalidate = useInvalidateAgents();
  return useMutation({
    mutationFn: (id: string) => bridge.agent.command({ type: "delete_agent", id }),
    onSuccess: invalidate,
    onError: showError,
  });
}

export function useImportAgent(bridge: DesktopBridge) {
  const invalidate = useInvalidateAgents();
  return useMutation({
    mutationFn: (json: string) => bridge.agent.command({ type: "import_agent", json }),
    onSuccess: invalidate,
    onError: showError,
  });
}

// ---------------------------------------------------------------------------------------------
// Workspaces
// ---------------------------------------------------------------------------------------------

/** The conversation list groups by workspace, so it is refetched with them. */
function useInvalidateWorkspaces() {
  const queryClient = useQueryClient();
  return () =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: queryKeys.workspaces }),
      queryClient.invalidateQueries({ queryKey: queryKeys.sessions }),
    ]);
}

export function useSaveWorkspace(bridge: DesktopBridge) {
  const invalidate = useInvalidateWorkspaces();
  return useMutation({
    mutationFn: (workspace: SaveWorkspaceInput) =>
      bridge.agent.command({ type: "save_workspace", workspace }),
    onSuccess: invalidate,
  });
}

/** The AGENTS.md in a workspace's folder; keyed under the workspaces so saving refetches it. */
export const workspaceInstructionsQuery = (bridge: DesktopBridge, id: string) =>
  queryOptions({
    queryKey: [...queryKeys.workspaces, "instructions", id] as const,
    queryFn: () => bridge.agent.command({ type: "read_workspace_instructions", id }),
  });

export function useSaveWorkspaceInstructions(bridge: DesktopBridge) {
  const invalidate = useInvalidateWorkspaces();
  return useMutation({
    mutationFn: (input: { id: string; content: string }) =>
      bridge.agent.command({ type: "save_workspace_instructions", ...input }),
    onSuccess: invalidate,
  });
}

/** Whether a workspace folder's own skills load; keyed under the workspaces. */
export const workspaceSkillsTrustQuery = (bridge: DesktopBridge, id: string) =>
  queryOptions({
    queryKey: [...queryKeys.workspaces, "skills-trust", id] as const,
    queryFn: () => bridge.agent.command({ type: "get_workspace_skills_trust", id }),
  });

export function useSetWorkspaceSkillsTrust(bridge: DesktopBridge) {
  const invalidateWorkspaces = useInvalidateWorkspaces();
  const invalidateSkills = useInvalidateSkills();
  return useMutation({
    mutationFn: (input: { id: string; trusted: boolean }) =>
      bridge.agent.command({ type: "set_workspace_skills_trust", ...input }),
    onSuccess: () => Promise.all([invalidateWorkspaces(), invalidateSkills()]),
    onError: showError,
  });
}

/** Shows the new order at once, and the saved one if saving fails. */
export function useReorderWorkspaces(bridge: DesktopBridge) {
  const queryClient = useQueryClient();
  const { queryKey } = workspacesQuery(bridge);
  return useMutation({
    mutationFn: (ids: string[]) => bridge.agent.command({ type: "reorder_workspaces", ids }),
    onMutate: async (ids) => {
      await queryClient.cancelQueries({ queryKey, exact: true });
      queryClient.setQueryData(
        queryKey,
        (list) => list && [...list].sort((a, b) => ids.indexOf(a.id) - ids.indexOf(b.id)),
      );
    },
    onError: showError,
    onSettled: () => queryClient.invalidateQueries({ queryKey, exact: true }),
  });
}

export function useDeleteWorkspace(bridge: DesktopBridge) {
  const invalidate = useInvalidateWorkspaces();
  return useMutation({
    mutationFn: (id: string) => bridge.agent.command({ type: "delete_workspace", id }),
    onSuccess: invalidate,
    onError: showError,
  });
}

/** Settings › Remote access: whether the web app is served, its addresses, the pairing, devices. */
export const remoteAccessQuery = (bridge: DesktopBridge) =>
  queryOptions({
    queryKey: queryKeys.remoteAccess,
    queryFn: () => bridge.agent.command({ type: "get_remote_access" }),
  });

export function useRemoteAccessCommands(bridge: DesktopBridge) {
  const queryClient = useQueryClient();
  const done = (status: RemoteAccessStatus) =>
    queryClient.setQueryData(queryKeys.remoteAccess, status);
  const configure = useMutation({
    mutationFn: (input: { enabled: boolean; port?: number }) =>
      bridge.agent.command({ type: "set_remote_access", ...input }),
    onSuccess: done,
    onError: showError,
  });
  const startPairing = useMutation({
    mutationFn: () => bridge.agent.command({ type: "start_remote_pairing" }),
    onSuccess: done,
    onError: showError,
  });
  const forgetDevice = useMutation({
    mutationFn: (id: string) => bridge.agent.command({ type: "forget_remote_device", id }),
    onSuccess: done,
    onError: showError,
  });
  return { configure, startPairing, forgetDevice };
}
