import type {
  AgentCommandMap,
  Attachment,
  ComputerAppRemember,
  DesktopBridge,
  FetchGatewayModelsInput,
  FetchedGatewayModel,
  GatewayView,
  ModelRef,
  ProviderSummary,
  QuestionAnswer,
  SaveGatewayInput,
  SettingsPatch,
  ThinkingLevel,
} from "@workspace/shared";
import {
  keepPreviousData,
  queryOptions,
  useIsMutating,
  useMutation,
  useQueryClient,
  type UseMutationResult,
} from "@tanstack/react-query";

/** Shared by every `setGoal` observer, so the composer and the banner see one pending state. */
const SET_GOAL_KEY = ["set-goal"] as const;

/** A goal command is in flight, whichever component sent it. */
export function useGoalPending(): boolean {
  return useIsMutating({ mutationKey: SET_GOAL_KEY }) > 0;
}

/** Keys match `SettingsScope`, so `settings_changed` can invalidate `[scope]` directly. */
export const queryKeys = {
  settings: ["settings"] as const,
  providers: ["providers"] as const,
  gateways: ["gateways"] as const,
  models: ["models"] as const,
  tools: ["tools"] as const,
  webSearch: ["web-search"] as const,
  skills: ["skills"] as const,
  skill: (name: string) => ["skill", name] as const,
  mcp: ["mcp"] as const,
  email: ["email"] as const,
  mcpJson: ["mcp-json"] as const,
  sessions: ["sessions"] as const,
  agents: ["agents"] as const,
  workspaces: ["workspaces"] as const,
  agentToolOptions: ["agent-tool-options"] as const,
  memory: ["memory"] as const,
  scheduledTasks: ["scheduled-tasks"] as const,
  voice: ["voice"] as const,
  serviceStatus: ["service-status"] as const,
  telegramStatus: ["telegram-status"] as const,
  zaloStatus: ["zalo-status"] as const,
  browserProfiles: ["browser-profiles"] as const,
  computerApps: ["computer-apps"] as const,
  computerStatus: ["computer-status"] as const,
  remoteAccess: ["remote-access"] as const,
  cookieSources: ["cookie-sources"] as const,
  cookieSourceRunning: (browser: string) => ["cookie-source-running", browser] as const,
  /** Prefix of every folder listing of one workspace. */
  workspaceFiles: (root: string) => ["workspace-files", root] as const,
  workspaceFolder: (root: string, dir: string) => ["workspace-files", root, dir] as const,
  workspaceSearch: (root: string, query: string) =>
    ["workspace-files", root, "search", query] as const,
  openerApps: ["open-with-apps"] as const,
  /** Prefix of every file preview of one workspace. */
  filePreviews: (root: string) => ["file-preview", root] as const,
  filePreview: (root: string, path: string) => ["file-preview", root, path] as const,
  /** A workspace folder read over the remote connection (the app on a phone). */
  remoteFolder: (workspaceId: string, dir: string) => ["remote-files", workspaceId, dir] as const,
  remoteFile: (workspaceId: string, path: string) => ["remote-file", workspaceId, path] as const,
  /** The saved report text of the open conversation's research run, keyed by its path. */
  researchReport: (path: string) => ["research-report", path] as const,
};

export const settingsQuery = (bridge: DesktopBridge) =>
  queryOptions({
    queryKey: queryKeys.settings,
    queryFn: () => bridge.agent.command({ type: "get_settings" }),
  });

/** Built-in providers and gateways, configured first. */
export const providersQuery = (bridge: DesktopBridge) =>
  queryOptions({
    queryKey: queryKeys.providers,
    queryFn: () => bridge.agent.command({ type: "list_providers" }),
  });

export const gatewaysQuery = (bridge: DesktopBridge) =>
  queryOptions({
    queryKey: queryKeys.gateways,
    queryFn: () => bridge.agent.command({ type: "list_gateways" }),
  });

/** Models of every connected provider. */
export const modelsQuery = (bridge: DesktopBridge) =>
  queryOptions({
    queryKey: queryKeys.models,
    queryFn: () => bridge.agent.command({ type: "list_models" }),
  });

/** Saved conversations, newest first. Refetched when the agent reports `sessions_changed`. */
export const sessionsQuery = (bridge: DesktopBridge) =>
  queryOptions({
    queryKey: queryKeys.sessions,
    queryFn: () => bridge.agent.command({ type: "list_sessions" }),
  });

/** Search words shorter than this are not sent; the agent ignores them as well. */
export const MIN_SEARCH_LENGTH = 2;

/** Saved conversations whose title or messages contain the words of `query`. */
export const searchSessionsQuery = (bridge: DesktopBridge, query: string) =>
  queryOptions({
    queryKey: ["session-search", query] as const,
    queryFn: () => bridge.agent.command({ type: "search_sessions", query }),
    enabled: query.trim().length >= MIN_SEARCH_LENGTH,
    // Messages change as chats continue; a repeated search should see them.
    staleTime: 0,
  });

/** Tokens and estimated cost of the open conversation; invalidated after each reply. */
export const usageQuery = (bridge: DesktopBridge, sessionPath: string | null) =>
  queryOptions({
    queryKey: ["usage", sessionPath] as const,
    queryFn: () => bridge.agent.command({ type: "get_usage" }),
    placeholderData: keepPreviousData,
  });

/** Agents (profiles), the default one first. */
export const agentsQuery = (bridge: DesktopBridge) =>
  queryOptions({
    queryKey: queryKeys.agents,
    queryFn: () => bridge.agent.command({ type: "list_agents" }),
  });

/** Workspaces, the default one first. */
export const workspacesQuery = (bridge: DesktopBridge) =>
  queryOptions({
    queryKey: queryKeys.workspaces,
    queryFn: () => bridge.agent.command({ type: "list_workspaces" }),
  });

export function useUpdateSettings(bridge: DesktopBridge) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (patch: SettingsPatch) => bridge.agent.command({ type: "update_settings", patch }),
    onSuccess: (settings) => queryClient.setQueryData(queryKeys.settings, settings),
  });
}

/** Provider changes also change the gateway list and the models people can pick. */
function useInvalidateProviders() {
  const queryClient = useQueryClient();
  return () =>
    Promise.all(
      [queryKeys.providers, queryKeys.gateways, queryKeys.models].map((queryKey) =>
        queryClient.invalidateQueries({ queryKey }),
      ),
    );
}

/** Mutations of Settings › Models; each refreshes providers, gateways, and models. */
export interface ProviderCommands {
  /** Resolves once the person answered the key prompt; rejects with "Cancelled" when closed. */
  connect: UseMutationResult<ProviderSummary, Error, string>;
  disconnect: UseMutationResult<void, Error, string>;
  saveGateway: UseMutationResult<GatewayView, Error, SaveGatewayInput>;
  deleteGateway: UseMutationResult<void, Error, string>;
  /** Models the gateway lists, with the limits it reports; does not change anything. */
  fetchGatewayModels: UseMutationResult<FetchedGatewayModel[], Error, FetchGatewayModelsInput>;
}

export function useProviderCommands(bridge: DesktopBridge): ProviderCommands {
  const invalidate = useInvalidateProviders();
  const connect = useMutation({
    mutationFn: (providerId: string) =>
      bridge.agent.command({ type: "connect_provider", providerId }),
    onSettled: invalidate,
  });
  const disconnect = useMutation({
    mutationFn: (providerId: string) =>
      bridge.agent.command({ type: "disconnect_provider", providerId }),
    onSettled: invalidate,
  });
  const saveGateway = useMutation({
    mutationFn: (gateway: SaveGatewayInput) =>
      bridge.agent.command({ type: "save_gateway", gateway }),
    onSuccess: invalidate,
  });
  const deleteGateway = useMutation({
    mutationFn: (id: string) => bridge.agent.command({ type: "delete_gateway", id }),
    onSuccess: invalidate,
  });
  const fetchGatewayModels = useMutation({
    mutationFn: (input: FetchGatewayModelsInput) =>
      bridge.agent.command({ type: "fetch_gateway_models", ...input }),
  });
  return { connect, disconnect, saveGateway, deleteGateway, fetchGatewayModels };
}

// Agent commands are fire-and-forget from the UI's view; state changes arrive as events. One hook
// per command, so each component only creates the mutation observers it uses.

export function usePrompt(bridge: DesktopBridge) {
  return useMutation({
    mutationFn: (input: {
      text: string;
      attachments: Attachment[];
      delivery?: "steer" | "followUp" | "interrupt";
    }) => bridge.agent.command({ type: "prompt", ...input }),
  });
}

export function useChangeQueued(bridge: DesktopBridge) {
  return useMutation({
    mutationFn: (input: AgentCommandMap["change_queued"]["params"]) =>
      bridge.agent.command({ type: "change_queued", ...input }),
  });
}

export function useAbort(bridge: DesktopBridge) {
  return useMutation({ mutationFn: () => bridge.agent.command({ type: "abort" }) });
}

export function useNewChat(bridge: DesktopBridge) {
  return useMutation({
    /** Without a workspace id: in the workspace of the open conversation. */
    mutationFn: (workspaceId?: string) => bridge.agent.command({ type: "new_chat", workspaceId }),
  });
}

/** In the workspace of the open conversation, kept out of history. */
export function useNewTemporaryChat(bridge: DesktopBridge) {
  return useMutation({
    mutationFn: () => bridge.agent.command({ type: "new_chat", temporary: true }),
  });
}

export function useRespondApproval(bridge: DesktopBridge) {
  return useMutation({
    mutationFn: (input: { requestId: string; approved: boolean; remember?: ComputerAppRemember }) =>
      bridge.agent.command({ type: "respond_approval", ...input }),
  });
}

export function useRespondQuestion(bridge: DesktopBridge) {
  return useMutation({
    mutationFn: (input: { requestId: string; answers: QuestionAnswer[] | null }) =>
      bridge.agent.command({ type: "respond_question", ...input }),
  });
}

export function useOpenSession(bridge: DesktopBridge) {
  return useMutation({
    mutationFn: (path: string) => bridge.agent.command({ type: "open_session", path }),
  });
}

export function useRenameSession(bridge: DesktopBridge) {
  return useMutation({
    mutationFn: (input: { path: string; name: string }) =>
      bridge.agent.command({ type: "rename_session", ...input }),
  });
}

export function useDeleteSession(bridge: DesktopBridge) {
  return useMutation({
    mutationFn: (path: string) => bridge.agent.command({ type: "delete_session", path }),
  });
}

export function useClearSessions(bridge: DesktopBridge) {
  return useMutation({
    mutationFn: (workspaceId: string) =>
      bridge.agent.command({ type: "clear_sessions", workspaceId }),
  });
}

export function usePinSession(bridge: DesktopBridge) {
  return useMutation({
    mutationFn: (input: { path: string; pinned: boolean }) =>
      bridge.agent.command({ type: "pin_session", ...input }),
  });
}

export function useRegenerate(bridge: DesktopBridge) {
  return useMutation({ mutationFn: () => bridge.agent.command({ type: "regenerate" }) });
}

export function useEditMessage(bridge: DesktopBridge) {
  return useMutation({
    mutationFn: (input: {
      entryId: string;
      text: string;
      attachments: Attachment[];
      keep: { files: string[]; images: number[] };
    }) => bridge.agent.command({ type: "edit_message", ...input }),
  });
}

export function useBranchSession(bridge: DesktopBridge) {
  return useMutation({
    mutationFn: (entryId: string) => bridge.agent.command({ type: "branch_session", entryId }),
  });
}

export function useSetModel(bridge: DesktopBridge) {
  return useMutation({
    mutationFn: (model: ModelRef) => bridge.agent.command({ type: "set_model", ...model }),
  });
}

export function useSetAgent(bridge: DesktopBridge) {
  return useMutation({
    mutationFn: (id: string) => bridge.agent.command({ type: "set_agent", id }),
  });
}

export function useSetThinkingLevel(bridge: DesktopBridge) {
  return useMutation({
    mutationFn: (level: ThinkingLevel) =>
      bridge.agent.command({ type: "set_thinking_level", level }),
  });
}

export function useSetConversationYolo(bridge: DesktopBridge) {
  return useMutation({
    mutationFn: (active: boolean) =>
      bridge.agent.command({ type: "set_conversation_yolo", active }),
  });
}

export function useSetGoal(bridge: DesktopBridge) {
  return useMutation({
    mutationKey: SET_GOAL_KEY,
    mutationFn: (params: AgentCommandMap["set_goal"]["params"]) =>
      bridge.agent.command({ type: "set_goal", ...params }),
  });
}

const SET_RESEARCH_KEY = ["set-research"] as const;

/** A research command is in flight, whichever component sent it. */
export function useResearchPending(): boolean {
  return useIsMutating({ mutationKey: SET_RESEARCH_KEY }) > 0;
}

export function useSetResearch(bridge: DesktopBridge) {
  return useMutation({
    mutationKey: SET_RESEARCH_KEY,
    mutationFn: (params: AgentCommandMap["set_research"]["params"]) =>
      bridge.agent.command({ type: "set_research", ...params }),
  });
}

/** The saved report of the open conversation's run, for a client that cannot read the workspace. */
export function researchReportQuery(bridge: DesktopBridge, path: string) {
  return queryOptions({
    queryKey: queryKeys.researchReport(path),
    queryFn: () => bridge.agent.command({ type: "get_research_report" }),
    staleTime: 0,
  });
}

export function useCompact(bridge: DesktopBridge) {
  return useMutation({ mutationFn: () => bridge.agent.command({ type: "compact" }) });
}
