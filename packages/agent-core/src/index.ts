/**
 * The agent host: runs the Pi SDK session and every command the UI can send. It knows nothing of
 * the process around it; `HostEnvironment` supplies the event sink, the vault, and service control.
 */
import { randomUUID } from "node:crypto";
import {
  constants,
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { copyFile, mkdir } from "node:fs/promises";
import { rm } from "node:fs/promises";
import { dirname, join, relative, resolve, sep } from "node:path";
import type { AgentMessage } from "@earendil-works/pi-agent-core";
import { calculateCost } from "@earendil-works/pi-ai";
import type { Api, AssistantMessage, Credential, Model } from "@earendil-works/pi-ai";
import {
  type AgentSession,
  type AgentSessionEvent,
  CredentialSynchronizationError,
  createAgentSession,
  createCodemodeExtension,
  createMcpExtension,
  createToolSearchExtension,
  DefaultResourceLoader,
  type ExtensionFactory,
  type ExtensionUIContext,
  ModelRuntime,
  SessionManager,
  SettingsManager,
} from "@earendil-works/pi-coding-agent";
import {
  type AgentCommand,
  type AgentCommandMap,
  type AgentPaths,
  type AgentProfile,
  type AgentSnapshot,
  type ConfigImportReport,
  type ContextUsage,
  type AgentStatus,
  type AppSettings,
  type FetchedGatewayModel,
  type ApprovalRequest,
  type Attachment,
  type Question,
  type QuestionAnswer,
  type QuestionRequest,
  BROWSER_RENDER_ACTION,
  type ResearchDepth,
  type ResearchReport,
  type ResearchSummary,
  MAX_RESEARCH_QUESTION_LENGTH,
  type SaveScheduledTaskInput,
  type SessionActivity,
  type ScheduleDelivery,
  type ScheduledTask,
  type ScheduledTaskView,
  type ServiceStatus,
  type TaskRun,
  type TaskSchedule,
  type VoiceSettings,
  type VoiceView,
  DEFAULT_AGENT_ID,
  DEFAULT_WORKSPACE_ID,
  GATEWAY_APIS,
  isValidAccelerator,
  type GatewayConfig,
  type GatewayModel,
  type GatewayView,
  type StoredCredential,
  type EmailAccountSettings,
  type EmailAccountView,
  type McpServerSettings,
  type MemoryChange,
  type MemoryEntry,
  type MemoryView,
  type ModelRef,
  type ModelSummary,
  type ProviderSummary,
  type SaveAgentInput,
  type SaveWorkspaceInput,
  type BrowserProfile,
  type ComputerApp,
  type ComputerAppAccess,
  type ComputerAppRemember,
  type BrowserProfileImport,
  type SaveBrowserProfileInput,
  BROWSER_PROFILE_LIMITS,
  DEFAULT_BROWSER_PROFILE_ID,
  type SaveGatewayInput,
  type SaveSkillInput,
  type SkillSummary,
  type SessionExport,
  type SessionSearchHit,
  type SessionSummary,
  type SessionUsage,
  type SettingsPatch,
  type QueuedMessages,
  type SettingsScope,
  THINKING_LEVELS,
  type ThinkingLevel,
  TOOL_POLICIES,
  type ToolPolicy,
  type ToolSummary,
  type WorkspaceProfile,
  type WorkspaceInstructions,
  type SaveTelegramInput,
  type SaveZaloInput,
  type TelegramStatus,
  type ZaloStatus,
} from "@workspace/shared";
import {
  AGENT_ENTRY_TYPE,
  agentPromptSection,
  agentToolOptions,
  assertUniqueName,
  exportAgent,
  findAgent,
  newAgentId,
  parseAgentExport,
  sortAgents,
  summarizeAgent,
  uniqueName,
  validateAgentInput,
} from "./agents.ts";
import {
  assertUniqueName as assertUniqueWorkspaceName,
  findWorkspace,
  newWorkspaceId,
  prepareFolder,
  sortWorkspaces,
  summarizeWorkspace,
  validateWorkspaceInput,
  workspaceForCwd,
  workspaceFolder,
} from "./workspaces.ts";
import {
  migrateWorkspaceInstructions,
  readWorkspaceInstructions,
  saveWorkspaceInstructions,
} from "./workspace-instructions.ts";
import {
  CHAT_IDLE_MS,
  channelTitle,
  ChatSessionMap,
  idleChats,
  KeyedQueue,
  turnResult,
  assistantText,
  chatAgentId,
} from "./channel-sessions.ts";
import { ChannelAccounts, findChannel } from "./channels/shared/accounts.ts";
import { TelegramService } from "./channels/telegram/index.ts";
import { ZaloService } from "./channels/zalo/index.ts";
import type {
  ChannelGateway,
  ChannelInput,
  ChannelService,
  ChatChoices,
  ChatPick,
  ChatPickKind,
  ResearchResult,
  TurnHooks,
  TurnResult,
} from "./channels/types.ts";
import {
  buildPrompt,
  type BuiltPrompt,
  splitAttachedFiles,
  withAttachedFiles,
} from "./attachments.ts";
import { BROWSER_TOOL, browserActionTier, createBrowserTool } from "./browser-tool.ts";
import { isInside } from "./office/files.ts";
import {
  listWorkspaceFolder,
  previewWorkspaceFile,
  searchWorkspaceFiles,
} from "./workspace-files.ts";
import { deniedFolders, pathAccess, type PathRules } from "./path-access.ts";
import {
  COMPUTER_TOOL,
  type ComputerAppNames,
  computerActionTier,
  createComputerTool,
} from "./computer-tool.ts";
import { checkApp, computerAppAccess, rememberApproval, withAccess } from "./computer-apps.ts";
import {
  newProfileId,
  sortBrowserProfiles,
  validateImport,
  validateProfileName,
} from "./browser-profiles.ts";
import { AuthPrompts } from "./auth-prompts.ts";
import { createContextPruner } from "./context.ts";
import { VaultCredentialStore } from "./credentials.ts";
import { createReadDocumentTool } from "./documents.ts";
import { createOfficeTools } from "./office/tools.ts";
import { configureResourcesDir, resourcePath } from "./resources.ts";
import { conversationToHtml, conversationToMarkdown, exportFileName } from "./export.ts";
import {
  branchEntries,
  chatEntryIds,
  endOfTurnEntry,
  pinKey,
  searchSessions,
  sessionTitle,
  summarizeUsage,
  userContent,
} from "./history.ts";
import { configureLanguage, currentLanguage, t } from "./i18n.ts";
import type {
  BrowserBridge,
  ComputerBridge,
  HostEnvironment,
  RemoteAccessControl,
  ServiceControl,
} from "./host-io.ts";
import { PluginLibrary } from "./plugins.ts";
import { configureOutput, emit, errorMessage, openUrl } from "./ipc.ts";
import { buildOverview, McpCommands, McpConfigFile, McpRegistrations } from "./mcp.ts";
import { testMailAccount } from "./email/client.ts";
import { EmailConfigFile } from "./email/config.ts";
import { emailSecretId } from "./email/names.ts";
import { createEmailTools } from "./email/tools.ts";
import {
  useAppClientMetadata,
  VaultMcpAuthStore,
  signInUrl,
  useAppSignInPage,
} from "./mcp-auth.ts";
import {
  authInteraction,
  availableModels,
  cheapestModel,
  fetchGatewayModels,
  findAvailable,
  gatewayNeedingKey,
  listProviders,
  newGatewayId,
  normalizeBaseUrl,
  summarizeModel,
  syncGateways,
} from "./providers.ts";
import {
  applyDroppedConfig,
  exportConfigBundle,
  mergeConfigBundle,
  parseConfigBundle,
} from "./config-bundle.ts";
import { SettingsStore } from "./settings-store.ts";
import { newTaskId, runTitle, validateTaskInput } from "./scheduled-tasks.ts";
import { decide, nextRun, Scheduler, schedulableOf } from "./scheduler.ts";
import { VoiceService } from "./transcription.ts";
import {
  listWorkspaceSkills,
  SkillLibrary,
  skillsFingerprint,
  workspaceSkillsDir,
} from "./skills.ts";
import { parseSkillBlocks, skillChainExtension } from "./skill-chain.ts";
import { seedBuiltInSkills } from "./skills-builtin.ts";
import { createDelegateTool, DELEGATE_TOOL } from "./subagent.ts";
import { RunTracer, type SpanSink } from "./run-trace.ts";
import { messageText } from "./one-shot.ts";
import { WEB_FETCH_TOOL, WEB_SEARCH_TOOL } from "./web/names.ts";
import {
  extractMemory,
  isRunSession,
  MEMORY_ENTRY_TYPE,
  ORIGIN_ENTRY_TYPE,
  unreadMessages,
} from "./memory-extraction.ts";
import { proposeSessionTitle } from "./session-title.ts";
import {
  createMemoryTools,
  MEMORY_FORGET_TOOL,
  MEMORY_TOOLS,
  MemoryStore,
  memoryPlaces,
  memorySection,
  migrateMemoryJson,
  noteKey,
  type NoteInput,
} from "./memory.ts";
import {
  activeToolsFor,
  agentAllowsTool,
  callRule,
  type ChatAccess,
  currentDateTimeTool,
  describeToolCall,
  helperTools,
  isListedTool,
  parseMcpToolName,
  planningSection,
  visualSection,
  SHELL_TOOL,
  SYSTEM_PROMPT,
  toolRule,
  toolSelection,
  toolTier,
} from "./tools.ts";
import { createTodoTool, TODO_REMINDER_TYPE, todoReminder, unfinishedTodos } from "./todo.ts";
import {
  createGoalTool,
  GOAL_CONTINUE_TYPE,
  GOAL_ENTRY_TYPE,
  GOAL_TOOL,
  type Goal,
  goalContinuation,
  goalEntry,
  type GoalHost,
  goalOutcome,
  goalSection,
  MAX_OBJECTIVE_LENGTH,
  readGoal,
} from "./goal.ts";
import {
  addSources,
  createResearchTools,
  MAX_RESEARCH_TURNS,
  type PreviousResearch,
  previousOf,
  readPreviousResearch,
  readResearch,
  RESEARCH_CONTINUE_TYPE,
  RESEARCH_ENTRY_TYPE,
  RESEARCH_TOOLS,
  researchContinuation,
  researchEntry,
  openedPages,
  settleResearchTurn,
  researchSection,
  type ResearchHost,
  type ResearchState,
  writeNotes,
} from "./research.ts";
import {
  createScheduleTool,
  SCHEDULE_TOOL,
  type ScheduleHost,
  type TaskListEntry,
} from "./schedule-tool.ts";
import { createSessionsTool, SESSIONS_TOOL, type PeerRow } from "./sessions-tool.ts";
import {
  createSkillManageTool,
  SKILL_MANAGE_TOOL,
  skillManageActionTier,
} from "./skill-manage-tool.ts";
import {
  classifySession,
  historyLines,
  previewOf,
  sessionContextSection,
  sessionRef,
  type HistoryLine,
  type SessionKind,
  type SessionRow,
  type SessionVisibility,
} from "./session-index.ts";
import { SessionInfoCache, type SavedSession } from "./session-info-cache.ts";
import { ASK_TOOL, askSection, checkAnswers, createAskTool, type AskUser } from "./ask.ts";
import { Transcript } from "./transcript.ts";
import type { PageRenderer } from "./web/fetch.ts";
import { createWebFetchTool, createWebSearchTool } from "./web/tools.ts";
import { WebSearchService } from "./web/search.ts";

/** Sent to the model when a message has attachments but no text. The model reads English. */
const ATTACHMENTS_ONLY_PROMPT = "Please take a look at the attached files.";

/** What `resend` and `startRun` need of a built message: `buildPrompt`'s `copied` is not theirs to track. */
type PromptMessage = Pick<BuiltPrompt, "text" | "images">;

/** A message queued behind a running answer: how it was sent, and what was sent. */
interface QueuedEntry {
  delivery: "steer" | "followUp";
  message: PromptMessage;
}

/** Changes to apply to the open conversation once no run is active. */
interface PendingChanges {
  /** Skills, the agent's skill list: reload the session's resources and extensions. */
  reload: boolean;
  /** Tool policies, shell, the agent's tool list: update the active tool set. */
  tools: boolean;
  /** Providers, gateways: make sure the conversation still has a usable model. */
  model: boolean;
  /** mcp.json, the agent's servers: connect and disconnect MCP servers. */
  mcp: boolean;
  /** The conversation's workspace was deleted: move to the default workspace's folder. */
  workspace: boolean;
  /** The conversation switched to an agent with its own model: use that model. */
  agentModel: boolean;
}

const NO_CHANGES: PendingChanges = {
  reload: false,
  tools: false,
  model: false,
  mcp: false,
  workspace: false,
  agentModel: false,
};

/** What `runMemoryExtraction` needs, gathered while the conversation's session is still alive. */
interface MemoryPass {
  file: string;
  /** Newest message entry the pass reads; recorded on the branch only on success. */
  lastEntryId: string;
  messages: AgentMessage[];
  cwd: string;
  model: Model<Api>;
  workspaceId: string;
  /** The built-in Personal workspace: every note the pass writes is global. */
  personal: boolean;
  /** True when the conversation is gone (deleted) while the call ran: apply nothing. */
  cancelled: () => boolean;
}

/** What `runSessionTitle` needs, gathered while the conversation's session is still alive. */
interface TitlePass {
  messages: AgentMessage[];
  cwd: string;
  model: Model<Api>;
}

/** Both passes that follow a settled conversation; either is null when it has nothing to do. */
interface SettledPasses {
  file: string;
  memory: MemoryPass | null;
  title: TitlePass | null;
}

/** Everything that exists once `init` has finished. */
interface Services {
  paths: AgentPaths;
  runtime: ModelRuntime;
  settings: SettingsStore;
  skills: SkillLibrary;
  plugins: PluginLibrary;
  webSearch: WebSearchService;
  mcpConfig: McpConfigFile;
  /** Mailboxes the agent may read and send from (`email.json`); their passwords are in the vault. */
  emailConfig: EmailConfigFile;
  /** Long-term notes: a MEMORY.md for every workspace and one per workspace folder. */
  memory: MemoryStore;
  /** Speech to text for the message box. */
  voice: VoiceService;
  /** Which saved conversation each chat of a channel continues (`channels.json`). */
  chatSessions: ChatSessionMap;
}

/**
 * What one Pi session is built for: the open conversation, or a headless scheduled run. The agent
 * and workspace decide its model, tools, skills, and prompt; `mcpServers` connects the agent's
 * servers for this session alone.
 */
interface SessionScope {
  agent: () => AgentProfile;
  workspace: () => WorkspaceProfile;
  mcpServers: McpRegistrations;
  approvalGate: ExtensionFactory;
  /**
   * How `ask_user` reaches the person. Absent when nobody can answer (a scheduled run): the tool is
   * then not offered at all.
   */
  askUser?: AskUser;
  /** Chats only: the chat key (`telegram:123`), so a task made there can find its way back. */
  chatKey?: string;
  /** Extra system prompt section: headless runs tell the model nobody is watching, chats where it replies. */
  systemNote?: { section: string; text: string };
  /** The goal of a window conversation; absent elsewhere, where nobody can set one. */
  goal?: GoalHost;
  /** The research run of a window conversation or an owner's chat; absent elsewhere. */
  research?: ResearchHost;
  /** What kind of session this is and how the model should call it ("a Telegram chat"). */
  surface: { kind: SessionKind; label: string };
  /** Which saved sessions the `sessions` tool shows: every one, or only the one running. */
  visibility: SessionVisibility;
  /**
   * Chats only: whether people other than the paired owner may talk in it. Such a chat ignores
   * yolo mode, asks the owner before tools, and leaves the owner's memory out of the prompt.
   */
  chatAccess?: () => ChatAccess;
  /** Window conversations: the run trace helpers of `delegate_task` add their spans to. */
  trace?: () => SpanSink | undefined;
}

/** What a chat's turn is doing right now; the session events and the approval gate read it. */
interface ChatTurn {
  hooks: TurnHooks;
  /**
   * Finished assistant messages' text, joined by blank lines; the streamed text is this plus the
   * live one. Kept joined so a token does not rebuild it.
   */
  done: string;
  /** The last assistant message of the turn. */
  reply?: AssistantMessage;
}

interface ChatRuntime {
  turn: ChatTurn | null;
  /** Approvals waiting on the person in the chat; `false` is sent when the turn stops. */
  pending: Set<(approved: boolean) => void>;
  /** Questions of `ask_user` waiting on the person in the chat; each settles as skipped. */
  cancelQuestions: Set<() => void>;
  /** The person stopped the turn. */
  stopped: boolean;
  /** Tool calls in the current turn; a research turn without any is not continued. */
  toolCalls: number;
  /** The research run of this chat, while `/research` is working; null otherwise. */
  research?: ResearchState | null;
}

/**
 * What belongs to one conversation of the window. The open one shows in the window; one that was
 * still answering when the person moved on keeps running in the background until it settles.
 */
interface ConversationState {
  /** Projection of the session's messages for the renderer; only the open one emits. */
  transcript: Transcript;
  /** Tool calls waiting for the person's approval. */
  approvals: Map<string, { request: ApprovalRequest; resolve: (approved: boolean) => void }>;
  /** Questions of `ask_user` that wait for an answer. */
  questions: Map<
    string,
    { request: QuestionRequest; resolve: (answers: QuestionAnswer[] | null) => void }
  >;
  /** MCP servers connected for this conversation's agent. */
  mcpServers: McpRegistrations;
  /** Ids of the apps the person let the `computer` tool use for the rest of this conversation. */
  computerApps: Set<string>;
  /** This conversation's own yolo switch; off until the person turns it on, lost when it closes. */
  yolo: boolean;
  /** Goal the agent keeps working toward; null when there is none. Saved with the conversation, resumed paused. */
  goal: Goal | null;
  /** What the conversation's branch records of the goal (JSON of its entry), to save changes only. */
  goalSaved: string;
  /** Research run the agent works through; null when there is none. Saved with the conversation, resumed paused. */
  research: ResearchState | null;
  /** What the branch records of the research run (JSON of its entry), to save changes only. */
  researchSaved: string;
  /**
   * The messages sent while a run was active, as sent (with their images), oldest first. Pi's
   * queues keep only their text, and a message cannot be moved from one queue to the other
   * without the rest. `waitingQueued` tells which of these Pi still holds.
   */
  queued: QueuedEntry[];
  /** The run that is settling was interrupted by a message, so its goal or research run goes on. */
  interrupted: boolean;
  /** Tool calls so far in the current run; a goal turn without any is not continued. */
  toolCalls: number;
  /** The run that just settled was the checklist reminder, so another one is not sent after it. */
  todoReminded: boolean;
  /** The skill folders' fingerprint when the current run started, to reload skills the run created. */
  skillsBefore: Promise<string>;
  running: boolean;
  /**
   * A title proposed while a turn was running, shown in the list at once but written to the
   * session when the turn settles: a name entry in the middle of a turn would sit between a tool
   * call and its result in the branch.
   */
  pendingTitle: string | null;
  /** Runs the memory pass once the conversation has been idle for `MEMORY_IDLE_MS`. */
  memoryTimer: NodeJS.Timeout | null;
  /** How far a memory pass read, waiting for the turn to settle like `pendingTitle`. */
  pendingMemoryCursor: string | null;
  /** Whether the background memory pass may still read this conversation; false once deleted. */
  memoryPass: boolean;
  /** Agent and workspace as of when it left the window; the host's own fields are the open one's. */
  agentId: string;
  workspaceId: string;
  /** Spans of its runs for the Run tab: turns, agents, helpers and tool calls with their timing. */
  trace: RunTracer;
}

type Conversation = ConversationState & {
  session: AgentSession;
  unsubscribe: () => void;
};

/** A chat's own Pi session, apart from the conversation open in the window. */
type ChatSession = ChatRuntime & {
  session: AgentSession;
  mcpServers: McpRegistrations;
  unsubscribe: () => void;
  /** Agent and workspace the session was built for; a change in Settings rebuilds it. */
  agentId: string;
  workspaceId: string;
};

/** How often idle chat sessions are looked for. */
const CHAT_SWEEP_MS = 60_000;

/** What a queued message shows as: the person's text, without the skill and file blocks added for the model. */
function queuedText(raw: string): string {
  const skills = parseSkillBlocks(raw);
  const text = splitAttachedFiles(skills ? (skills.userMessage ?? "") : raw).text.trim();
  return text || (skills?.names.map((name) => `/${name}`).join(" ") ?? raw);
}

/** The model's newest message in `session`, which says how the last turn ended. */
function lastReply(session: AgentSession): AssistantMessage | undefined {
  return session.messages.findLast(
    (message): message is AssistantMessage => message.role === "assistant",
  );
}

/** Messages sent while `session` answers that it has not read yet. */
function queuedMessages(session: AgentSession): QueuedMessages {
  return {
    steering: session.getSteeringMessages().map(queuedText),
    followUp: session.getFollowUpMessages().map(queuedText),
  };
}

/**
 * Idle time after a window conversation's last turn before its memory pass runs (five minutes;
 * `PP_AGENT_MEMORY_IDLE_MS` overrides it, for trying the pass out).
 */
function memoryIdleMs(): number {
  const override = Number(process.env.PP_AGENT_MEMORY_IDLE_MS);
  return Number.isFinite(override) && override > 0 ? override : 5 * 60_000;
}
/** How long the changes of a background memory pass can be undone. */
const MEMORY_UNDO_MS = 10 * 60_000;

/** System prompt section of a chat session: where the answer is shown. */
function channelNote(label: string): string {
  return [
    `You are replying to the person through ${label}, in a chat on their phone.`,
    "Keep answers short and plain; avoid long tables and heavy formatting. This chat shows text only: mermaid, svg and html code blocks are not drawn, so describe things in words or save a file instead.",
    "Tools that need the person's approval will ask them in this chat; wait for the answer.",
  ].join("\n");
}

/** Pi's error when the messages it keeps already cover the whole conversation. */
const NOTHING_TO_COMPACT = /nothing to compact/i;
/** Pi's default `compaction.keepRecentTokens`; manual compaction retries with less. */
const DEFAULT_KEEP_TOKENS = 20_000;
const MANUAL_KEEP_TOKENS = 2_000;
/** A scheduled run that takes longer than this is stopped and recorded as failed. */
/** One line of `deliveries.json`: a message to a chat, recorded before it is sent. */
interface DeliveryEntry {
  id: string;
  peer: string;
  message: string;
  sent: boolean;
  /** The scheduled task whose result this is, so a late delivery can update its last run. */
  taskId?: string;
  /** When it was recorded, epoch milliseconds; absent in entries from before this was kept. */
  at?: number;
}

const TASK_RUN_LIMIT_MS = 30 * 60_000;
/** After the limit aborts a run, how long it may take to wind down before it is given up on. */
const TASK_ABORT_GRACE_MS = 60_000;
/** A run the app died in is started this many times in all before it is recorded as failed. */
const TASK_RUN_ATTEMPTS = 2;
/** How often a message a chat app could not take is sent again, and for how long after it was written. */
const REDELIVER_MS = 5 * 60_000;
const REDELIVER_WINDOW_MS = 24 * 60 * 60_000;
/** How long a result waits for the conversation it is added to to finish answering. */
const COMMIT_IDLE_WAIT_MS = 60_000;
/** Longest a scheduled run or a chat's first turn waits for its MCP servers to connect. */
const MCP_READY_WAIT_MS = 5_000;
/** Why a tool call was blocked in a scheduled run; the model sees it as the tool result. */
const SCHEDULED_DENIED_REASON =
  "Nobody is available to approve this action because this is a scheduled run, so it was not carried out. Continue without it and mention it in your answer.";

/** System prompt section of a scheduled run: nobody is watching, and what that means. */
function formatSchedule(schedule: TaskSchedule): string {
  if (schedule.kind === "once") return `once at ${new Date(schedule.at).toISOString()}`;
  return `cron "${schedule.expr}" (local time)`;
}

/** What a run replies with when there is nothing to report and the task is `silentIfEmpty`. */
const SILENT_REPLY = "[SILENT]";

function scheduledTaskNote(name: string, silentIfEmpty = false): string {
  return [
    `This is the scheduled task "${name}". It runs automatically without anyone watching, so you cannot ask questions or wait for answers.`,
    "Do the task with what you have and write a complete answer the person reads later.",
    "Tools that need the person's approval are denied in this run. If one is denied, do not retry it; finish without it and say what you could not do.",
    ...(silentIfEmpty
      ? [
          `If there is nothing worth reporting, reply with exactly ${SILENT_REPLY} and nothing else; then nothing is delivered.`,
        ]
      : []),
  ].join("\n");
}

export class AgentHost {
  private services: Services | null = null;
  private readonly ready = Promise.withResolvers<Services>();
  readonly credentials: VaultCredentialStore;
  /**
   * Encrypted home of MCP sign-in tokens; null when the OS cannot encrypt, and Pi keeps its plain
   * `mcp-auth.json` (the MCP section tells the person).
   */
  private mcpAuth: VaultMcpAuthStore | null = null;
  private readonly prompts = new AuthPrompts();
  private readonly mcp = new McpCommands(this.prompts);
  private gatewayIds = new Set<string>();
  /** The conversation shown in the window. */
  private open: Conversation | null = null;
  /** Conversations moved out of the window while they answer, by session file. */
  private readonly background = new Map<string, Conversation>();
  /** Absolute paths of the attached files copied into the workspace for temporary conversations. */
  private readonly attachedCopies = new WeakMap<Conversation, string[]>();
  /** Changes of recent background memory passes, by pass id, for `undo_memory_pass`. */
  private readonly memoryPasses = new Map<string, MemoryChange[]>();
  /** Memory and title passes still running (`memory:<file>`, `title:<file>`): one at a time each. */
  private readonly passesInFlight = new Set<string>();
  /** Bumped whenever a memory switch turns off (or the host shuts down), dropping in-flight passes. */
  private memoryOff = 0;
  /** Per-agent memory switches turning off, so one agent's opt-out does not drop another's passes. */
  private readonly agentMemoryOff = new Map<string, number>();
  /** Set when the host starts shutting down: no new passes are prepared after it. */
  private disposed = false;
  /** Registrations of no session, for the MCP section before any conversation is open. */
  private idleMcp: McpRegistrations | null = null;
  /** Agent of the open conversation; resolves to the default agent once deleted. */
  private agentId: string = DEFAULT_AGENT_ID;
  /** Workspace of the open conversation; resolves to the default workspace once deleted. */
  private workspaceId: string = DEFAULT_WORKSPACE_ID;
  private status: AgentStatus = "starting";
  private pending: PendingChanges = { ...NO_CHANGES };
  /** Applying changes to the session happens one batch at a time. */
  private applying: Promise<void> = Promise.resolve();
  /** Runs scheduled tasks one at a time, each in its own Pi session. */
  private scheduler: Scheduler | null = null;
  /** Session of the scheduled task being run, by task id, so deleting the task can stop it. */
  private readonly taskSessions = new Map<string, AgentSession>();
  /** What each saved session file holds, read again only when the file changed. */
  private sessionInfoCache: SessionInfoCache | null = null;
  /** The chat apps (Telegram bot, Zalo bot); null until the services are ready. */
  private chatApps: {
    telegram: ChannelAccounts<TelegramStatus, SaveTelegramInput>;
    zalo: ChannelAccounts<ZaloStatus, SaveZaloInput>;
  } | null = null;
  /** Open Pi sessions of chats by chat key (`telegram:<id>`); idle ones are released. */
  private readonly chats = new Map<string, ChatSession>();
  /** When each open chat session last finished a turn. */
  private readonly chatUsed = new Map<string, number>();
  /** One turn at a time per chat. */
  private readonly chatQueue = new KeyedQueue();
  /** Turns of each chat that are running or waiting; a model or level cannot change meanwhile. */
  private readonly turnsPending = new Map<string, number>();
  private chatSweep: NodeJS.Timeout | null = null;
  /** Sends again the messages a chat app could not take; runs only while some are waiting. */
  private redeliverTimer: NodeJS.Timeout | null = null;
  private redelivering = false;
  /** Deliveries being sent right now, which the resend pass must leave alone. */
  private readonly deliveriesInFlight = new Set<string>();

  /** Conversation files deleted since the start; a chat never opens or keeps one again. */
  private readonly deletedFiles = new Set<string>();

  /** What chat channels use to talk to the agent. */
  readonly gateway: ChannelGateway = {
    runTurn: (chatKey, input, hooks) => {
      this.turnsPending.set(chatKey, (this.turnsPending.get(chatKey) ?? 0) + 1);
      return this.chatQueue
        .run(chatKey, () => this.chatTurn(chatKey, input, hooks))
        .finally(() => {
          const left = (this.turnsPending.get(chatKey) ?? 1) - 1;
          if (left > 0) this.turnsPending.set(chatKey, left);
          else this.turnsPending.delete(chatKey);
        });
    },
    newConversation: (chatKey) => this.newChat(chatKey),
    runResearch: (chatKey, input, hooks) => this.runChatResearch(chatKey, input, hooks),
    abort: (chatKey) => this.abortChat(chatKey),
    options: async (chatKey) => this.chatOptions(chatKey),
    choose: (chatKey, choice) => this.chooseForChat(chatKey, choice),
    pickOptions: (chatKey, kind) => this.chatPickOptions(chatKey, kind),
    pick: (chatKey, kind, id) => this.chatPick(chatKey, kind, id),
    // The size limit applies; the length of a Telegram voice note is not known here.
    transcribe: (data, mimeType) =>
      this.requireServices().voice.transcribe(Buffer.from(data).toString("base64"), mimeType, 0),
    listChatSessions: async (chatKey) => {
      const { chatSessions } = this.requireServices();
      const currentFile = chatSessions.get(chatKey);
      const historyFiles = chatSessions.history(chatKey);
      const allFiles = currentFile ? [currentFile, ...historyFiles] : historyFiles;
      const infos = await this.savedSessions();
      const infoByPath = new Map(infos.map((info) => [info.path, info]));
      return allFiles.flatMap((file) => {
        const info = infoByPath.get(file);
        if (!info && file !== currentFile) return [];
        return [
          {
            id: sessionRef(file),
            title: info
              ? sessionTitle(info.name, info.firstMessage, this.titleFallbacks())
              : t("conversations.untitled"),
            isCurrent: file === currentFile,
          },
        ];
      });
    },
    resumeChatSession: async (chatKey, sessionId) => {
      const { chatSessions } = this.requireServices();
      const file = this.findSessionPath(sessionId);
      if (!file) throw new Error(`Session ${sessionId} not found.`);
      if (!chatSessions.resume(chatKey, file))
        throw new Error(`Session ${sessionId} is not in this chat's history.`);
      this.closeChat(chatKey);
    },
    steerTurn: async (chatKey, input) => {
      const chat = this.chats.get(chatKey);
      // Only the owner joins a running turn; anyone else's message waits for its own turn.
      if (input.sender && !input.sender.owner) return false;
      if (!chat?.turn || !chat.session.isStreaming) return false;
      const message = await buildPrompt(
        input.text || ATTACHMENTS_ONLY_PROMPT,
        input.attachments,
        chat.session.sessionManager.getCwd(),
      );
      // Attachment preparation can outlive the running turn or streaming state.
      if (!chat.turn || this.chats.get(chatKey) !== chat || !chat.session.isStreaming) return false;
      // Steering joins the running turn at the next tool boundary.
      await chat.session.prompt(message.text, {
        images: message.images,
        streamingBehavior: "steer",
      });
      return true;
    },
  };

  /** Registers the daemon with the OS as a login service; the service commands call it. */
  readonly service: ServiceControl;
  /** The window's side panel browser, for the agent's browser tool. */
  private readonly browser: BrowserBridge | undefined;
  /**
   * `web_fetch` loads script-built pages in the window's hidden browser (no sign-ins); null while
   * no window offers a browser.
   */
  private readonly renderPage: PageRenderer = async (url, signal) => {
    const bridge = this.browser;
    if (!bridge?.available()) return null;
    const result = await bridge.request({ action: BROWSER_RENDER_ACTION, url }, signal);
    return { url: result.url ?? url, html: result.text };
  };
  /** The window's cua-driver, for the agent's computer tool. */
  private readonly computer: ComputerBridge | undefined;
  /** The web app on the local network; the remote access commands call it. */
  private readonly remote: RemoteAccessControl | undefined;
  /** App names the computer tool has seen, so its approvals name the app. */
  private readonly computerAppNames: ComputerAppNames = new Map();

  constructor(environment: HostEnvironment) {
    configureOutput(environment.output);
    this.credentials = new VaultCredentialStore(environment.vault);
    this.service = environment.service;
    this.browser = environment.browser;
    this.computer = environment.computer;
    this.remote = environment.remote;
    // Commands wait for `ready`; a failed init must not also surface as an unhandled rejection.
    this.ready.promise.catch(() => undefined);
  }

  /**
   * Stores credentials from the old desktop vault that the vault does not have yet; nothing already
   * saved is overwritten. Goes through the credential store so its cache stays accurate.
   */
  async importCredentials(entries: Record<string, StoredCredential>): Promise<void> {
    let imported = false;
    for (const [id, credential] of Object.entries(entries)) {
      await this.credentials.modify(id, async (current) => {
        if (current !== undefined) return undefined;
        imported = true;
        return credential as Credential;
      });
    }
    if (imported) this.changed(["providers", "models"], { model: true });
  }

  async init(paths: AgentPaths, systemLocale: string): Promise<void> {
    try {
      configureResourcesDir(paths.resourcesDir);
      // Pi's built-in extensions (MCP config, MCP OAuth tokens, logs) resolve the agent directory
      // from this variable rather than the session options; point them at the app's folder.
      process.env.PI_CODING_AGENT_DIR = paths.agentDir;
      useAppSignInPage();
      const skillsDir = join(paths.agentDir, "skills");
      for (const dir of [paths.workspaceDir, paths.agentDir, paths.sessionDir, skillsDir])
        mkdirSync(dir, { recursive: true });
      // The library resolves its folder, so it is created after the folder exists.
      const skills = new SkillLibrary(skillsDir);
      // Copy the skills that ship with the app (OfficeCLI's, skill-creator), leaving anything the person edited.
      const builtIn = await seedBuiltInSkills(
        resourcePath("skills"),
        skillsDir,
        join(paths.agentDir, "builtin-skills.json"),
      ).catch((error: unknown) => {
        emit({ type: "error", message: errorMessage(error) });
        return new Set<string>();
      });
      for (const name of builtIn) skills.builtIn.add(name);
      const settings = new SettingsStore(paths.settingsFile);
      const mcpConfig = new McpConfigFile(join(paths.agentDir, "mcp.json"));
      const emailConfig = new EmailConfigFile(join(paths.agentDir, "email.json"));
      // A setup script or MDM may drop settings.import.json here to configure the app unattended.
      applyDroppedConfig(settings, mcpConfig, dirname(paths.settingsFile), (message) =>
        emit({ type: "error", message }),
      );
      const memory = new MemoryStore(() =>
        memoryPlaces(paths.agentDir, paths.workspaceDir, settings.get().workspaces),
      );
      // Notes that older versions kept in memory.json now live in MEMORY.md files.
      const movedMemory = migrateMemoryJson(
        join(dirname(paths.settingsFile), "memory.json"),
        memory,
      );
      if (movedMemory && !movedMemory.enabled)
        settings.update((draft) => {
          draft.memoryEnabled = false;
        });
      // Rules that older versions kept per workspace in settings.json now live in AGENTS.md.
      if (settings.legacyInstructions.length > 0) {
        migrateWorkspaceInstructions(
          settings.legacyInstructions,
          paths.workspaceDir,
          dirname(paths.settingsFile),
        );
        settings.update(() => {}); // Saves the file without them.
      }
      configureLanguage(settings.get().language, systemLocale);
      const runtime = await ModelRuntime.create({
        credentials: this.credentials,
        modelsPath: null,
        refreshOnCreate: false,
      });
      this.mcpAuth = await VaultMcpAuthStore.open(this.credentials, paths.agentDir);
      const services: Services = {
        paths,
        runtime,
        settings,
        skills,
        plugins: new PluginLibrary(paths.agentDir, skills, mcpConfig),
        webSearch: new WebSearchService(settings, this.credentials),
        mcpConfig,
        emailConfig,
        voice: new VoiceService(runtime, settings, join(dirname(paths.settingsFile), "models")),
        memory,
        chatSessions: new ChatSessionMap(join(dirname(paths.settingsFile), "channels.json")),
      };
      this.services = services;
      try {
        this.gatewayIds = await syncGateways(runtime, settings.get().gateways, new Set());
      } catch (error) {
        // Registration happened; only reading saved sign-ins failed.
        this.gatewayIds = new Set(settings.get().gateways.map((gateway) => gateway.id));
        emit({
          type: "error",
          message: t("app.signInsUnreadable", { error: errorMessage(error) }),
        });
      }
      await this.startSession(this.newSessionManager());
      const changed = () => emit({ type: "settings_changed", scopes: ["background"] });
      this.chatApps = {
        telegram: new ChannelAccounts({
          saved: () => settings.get().channels.telegram,
          create: (accountId) =>
            new TelegramService({
              accountId,
              dataDir: paths.agentDir,
              settings,
              credentials: this.credentials,
              gateway: this.gateway,
              changed,
              t: (key, vars) => (vars ? t(key, vars) : t(key)),
            }),
          tokenInUse: () => t("channels.tokenInUse"),
          unknownAccount: (id) => t("channels.unknownAccount", { id }),
        }),
        zalo: new ChannelAccounts({
          saved: () => settings.get().channels.zalo,
          create: (accountId) =>
            new ZaloService({
              accountId,
              settings,
              credentials: this.credentials,
              gateway: this.gateway,
              changed,
              t: (key, vars) => (vars ? t(key, vars) : t(key)),
            }),
          tokenInUse: () => t("channels.tokenInUse"),
          unknownAccount: (id) => t("channels.unknownAccount", { id }),
        }),
      };
      this.ready.resolve(services);
      emit({ type: "snapshot", snapshot: this.snapshot() });
      this.startScheduler();
      const enabled = this.channelServices().filter((channel) => channel.summary().enabled);
      if (enabled.length > 0)
        Promise.all(enabled.map((channel) => channel.start()))
          .then(() => this.redeliverPending())
          .catch((error: unknown) => emit({ type: "error", message: errorMessage(error) }));
    } catch (error) {
      this.ready.reject(error);
      throw error;
    }
  }

  /**
   * Stops everything the host started: the Telegram bot, the scheduler, running scheduled tasks,
   * chat sessions, and the open conversation. The process may exit afterwards.
   */
  async dispose(): Promise<void> {
    // No new passes from here on; the ones in flight drop their changes instead of applying them.
    this.disposed = true;
    this.memoryOff += 1;
    for (const channel of this.channelServices())
      await channel.stop().catch((error: unknown) => console.error(error));
    this.scheduler?.stop();
    if (this.redeliverTimer) clearInterval(this.redeliverTimer);
    this.redeliverTimer = null;
    for (const session of this.taskSessions.values()) void session.abort().catch(() => undefined);
    for (const chat of this.chats.values()) {
      chat.stopped = true;
      this.denyChatApprovals(chat);
    }
    await Promise.allSettled([...this.chats.values()].map((chat) => chat.session.abort()));
    for (const chatKey of [...this.chats.keys()]) this.closeChat(chatKey);
    await Promise.allSettled(this.conversations().map((conversation) => this.stop(conversation)));
    for (const conversation of this.background.values()) this.release(conversation);
    this.background.clear();
    this.disposeSession();
  }

  async handle(command: AgentCommand): Promise<unknown> {
    if (command.type === "get_snapshot") return this.snapshot();
    const services = await this.ready.promise;
    switch (command.type) {
      case "prompt":
        return this.prompt(
          command.text,
          command.attachments,
          undefined,
          command.delivery ?? "steer",
        );
      case "abort":
        return this.abort();
      case "change_queued":
        return this.changeQueued(command.from, command.index, command.text, command.to);
      case "set_goal":
        return this.setGoal(command);
      case "set_research":
        return this.setResearch(command);
      case "get_research_report":
        return this.getResearchReport();
      case "new_chat":
        return this.openSession(null, command.workspaceId ?? null, command.temporary === true);
      case "respond_approval":
        return this.resolveApproval(command.requestId, command.approved, command.remember);
      case "respond_question":
        return this.resolveQuestion(command.requestId, command.answers);
      case "list_sessions":
        return this.listSessions();
      case "compact":
        return this.compact();
      case "open_session":
        return this.openSession(this.requireSessionPath(command.path));
      case "rename_session":
        return this.renameSession(this.requireSessionPath(command.path), command.name);
      case "delete_session":
        return this.deleteSession(this.requireSessionPath(command.path));
      case "clear_sessions":
        return this.clearWorkspaceSessions(command.workspaceId);
      case "pin_session":
        return this.pinSession(this.requireSessionPath(command.path), command.pinned);
      case "search_sessions":
        return this.searchSessions(command.query);
      case "export_session":
        return this.exportSession(this.requireSessionPath(command.path), command.format);
      case "get_usage":
        return this.usage();
      case "regenerate":
        return this.regenerate();
      case "edit_message":
        return this.editMessage(command);
      case "branch_session":
        return this.branchSession(command.entryId);

      case "get_settings":
        return appSettings(services.settings);
      case "update_settings":
        return this.updateSettings(command.patch);

      case "list_providers":
        return listProviders(services.runtime, this.gatewayIds);
      case "connect_provider":
        return this.connectProvider(command.providerId);
      case "disconnect_provider":
        return this.disconnectProvider(command.providerId);
      case "respond_auth_prompt":
        return this.prompts.respond(command.promptId, command.value);
      case "list_gateways":
        return Promise.all(
          services.settings.get().gateways.map((gateway) => this.gatewayView(gateway)),
        );
      case "save_gateway":
        return this.saveGateway(command.gateway);
      case "delete_gateway":
        return this.deleteGateway(command.id);
      case "fetch_gateway_models":
        return this.fetchModels(command.api, command.baseUrl, command.apiKey, command.gatewayId);
      case "list_models":
        return availableModels(services.runtime, this.gatewayIds);
      case "set_model":
        return this.setModel({ provider: command.provider, modelId: command.modelId });

      case "list_web_search":
        return services.webSearch.view();
      case "save_web_search":
        return services.webSearch.save(command.config);
      case "test_web_search":
        return services.webSearch.test(command.provider);
      case "list_tools":
        return this.listTools();
      case "set_tool_policy":
        return this.setToolPolicy(command.name, command.policy);

      case "list_skills":
        return services.skills.list(services.settings.get().disabledSkills);
      case "list_workspace_skills":
        return this.session ? this.loadedWorkspaceSkills(this.session.sessionManager.getCwd()) : [];
      case "list_workspace_skill_options":
        return this.allWorkspaceSkills();
      case "get_skill":
        return services.skills.get(command.name, services.settings.get().disabledSkills);
      case "save_skill":
        return this.saveSkill(command.skill);
      case "delete_skill":
        return this.deleteSkill(command.name);
      case "set_skill_enabled":
        return this.setSkillEnabled(command.name, command.enabled);
      case "import_skill":
        return this.importSkill(command.path);
      case "preview_skill_source":
        return services.skills.previewSource(command.source);
      case "import_skill_source":
        return this.importSkillSource(command.source, command.names);

      case "list_plugins":
        return services.plugins.list();
      case "preview_plugin_source":
        return services.plugins.preview(command.source);
      case "install_plugin":
        await services.plugins.install(
          command.source,
          command.name,
          services.settings.get().disabledSkills,
          command.scope,
        );
        this.changed(["skills", "mcp"], { reload: true, mcp: true });
        this.refreshIdleChats();
        return services.plugins.list();
      case "set_plugin_scope":
        await services.plugins.setScope(command.name, command.scope);
        this.changed(["skills", "mcp"], { reload: true, mcp: true });
        this.refreshIdleChats();
        return services.plugins.list();
      case "remove_plugin":
        await services.plugins.remove(command.name);
        this.changed(["skills", "mcp"], { reload: true, mcp: true });
        this.refreshIdleChats();
        return services.plugins.list();

      case "list_mcp_servers":
        return buildOverview(
          services.mcpConfig,
          await this.mcpStatus(),
          this.mcpServers,
          this.currentAgent().name,
          this.mcpAuth ? "encrypted" : "file",
        );
      case "save_mcp_server":
        return this.saveMcpServer(command.originalName, command.server);
      case "delete_mcp_server":
        services.mcpConfig.deleteServer(command.name);
        return this.changed(["mcp"], { mcp: true });
      case "reconnect_mcp_server":
        this.requireUsedServer(command.name);
        await this.mcp.reconnect(this.requireSession(), command.name);
        return this.changed(["mcp", "tools"], {});
      case "mcp_sign_in":
        this.requireUsedServer(command.name);
        await this.mcp.signIn(this.requireSession(), command.name);
        return this.changed(["mcp", "tools"], {});
      case "mcp_sign_out":
        this.requireUsedServer(command.name);
        await this.mcp.signOut(this.requireSession(), command.name);
        await this.mcpAuth?.flush();
        return this.changed(["mcp", "tools"], {});
      case "get_mcp_json":
        return services.mcpConfig.readText();
      case "save_mcp_json":
        services.mcpConfig.saveText(command.text);
        return this.changed(["mcp"], { mcp: true });

      case "list_email_accounts":
        return this.emailAccounts();
      case "save_email_account":
        return this.saveEmailAccount(command.originalName, command.account, command.password);
      case "delete_email_account":
        return this.deleteEmailAccount(command.name);
      case "test_email_account":
        return this.testEmailAccount(command.name);

      case "list_agents":
        return sortAgents(services.settings.get().agents);
      case "list_agent_tool_options":
        return agentToolOptions(services.settings.get());
      case "save_agent":
        return this.saveAgent(command.agent);
      case "delete_agent":
        return this.deleteAgent(command.id);
      case "set_agent":
        return this.setAgent(command.id);
      case "set_thinking_level":
        return this.setThinkingLevel(command.level);
      case "set_conversation_yolo":
        return this.setConversationYolo(command.active);
      case "export_agent":
        return exportAgent(this.requireAgent(command.id));
      case "import_agent":
        return this.importAgent(command.json);

      case "export_config":
        return exportConfigBundle(services.settings.get(), services.mcpConfig.servers());
      case "import_config":
        return this.importConfig(command.json);

      case "list_workspaces":
        return this.listWorkspaces();
      case "reorder_workspaces":
        return this.reorderWorkspaces(command.ids);
      case "list_workspace_files":
        return listWorkspaceFolder(
          this.filesRoot(command.workspaceId),
          command.dir,
          this.pathRules().denied,
        );
      case "search_workspace_files":
        return searchWorkspaceFiles(
          this.filesRoot(command.workspaceId),
          command.query,
          this.pathRules().denied,
        );
      case "preview_workspace_file":
        return previewWorkspaceFile(
          this.filesRoot(command.workspaceId),
          command.path,
          this.pathRules().denied,
        );
      case "save_workspace":
        return this.saveWorkspace(command.workspace);
      case "read_workspace_instructions":
        return this.readWorkspaceInstructions(command.id);
      case "save_workspace_instructions":
        return this.saveWorkspaceInstructions(command.id, command.content);
      case "get_workspace_skills_trust":
        return this.skillsTrusted(
          workspaceFolder(this.requireWorkspace(command.id), services.paths.workspaceDir),
        );
      case "set_workspace_skills_trust":
        return this.setWorkspaceSkillsTrust(command.id, command.trusted);
      case "delete_workspace":
        return this.deleteWorkspace(command.id);

      case "get_memory":
        return this.memoryView();
      case "set_memory_enabled":
        return this.setMemoryEnabled(command.enabled);
      case "save_memory_entry":
        return this.saveMemoryEntry(command.id, {
          text: command.text,
          tag: command.tag ?? null,
          workspaceId: command.workspaceId,
          pinned: command.pinned,
        });
      case "delete_memory_entry":
        return this.deleteMemoryEntry(command.id);
      case "undo_memory_pass":
        return this.undoMemoryPass(command.passId);
      case "clear_memory":
        return this.clearMemory();

      case "list_scheduled_tasks":
        return this.listScheduledTasks();
      case "save_scheduled_task":
        return this.saveScheduledTask(command.task);
      case "delete_scheduled_task":
        return this.deleteScheduledTask(command.id);
      case "set_scheduled_task_enabled":
        return this.setScheduledTaskEnabled(command.id, command.enabled);
      case "run_scheduled_task":
        return this.runScheduledTaskNow(command.id);

      case "get_voice":
        return services.voice.view();
      case "save_voice":
        return this.saveVoice(command.config);
      case "install_voice_model":
        return this.requireServices().voice.installModel(command.model);
      case "transcribe_audio":
        return {
          text: await services.voice.transcribe(command.data, command.mimeType, command.durationMs),
        };

      case "get_service_status":
        return this.service.status();
      case "set_service_installed":
        return this.setServiceInstalled(command.installed);

      case "list_telegram_accounts":
        return this.requireChatApps().telegram.list();
      case "save_telegram":
        return this.requireChatApps().telegram.save(command.config);
      case "start_telegram_pairing":
        return this.requireChatApps().telegram.startPairing(command.accountId);
      case "forget_telegram":
        return this.requireChatApps().telegram.forget(command.accountId);
      case "list_zalo_accounts":
        return this.requireChatApps().zalo.list();
      case "save_zalo":
        return this.requireChatApps().zalo.save(command.config);
      case "start_zalo_pairing":
        return this.requireChatApps().zalo.startPairing(command.accountId);
      case "forget_zalo":
        return this.requireChatApps().zalo.forget(command.accountId);

      case "get_remote_access":
        return this.requireRemote().status();
      case "set_remote_access":
        return this.requireRemote().set(command.enabled, command.port);
      case "start_remote_pairing":
        return this.requireRemote().startPairing();
      case "forget_remote_device":
        return this.requireRemote().forgetDevice(command.id);

      case "list_browser_profiles":
        return sortBrowserProfiles(services.settings.get().browserProfiles);
      case "save_browser_profile":
        return this.saveBrowserProfile(command.profile);
      case "delete_browser_profile":
        return this.deleteBrowserProfile(command.id);
      case "record_browser_import":
        return this.recordBrowserImport(command.id, command.lastImport);

      case "list_computer_apps":
        return services.settings.get().computerApps;
      case "set_computer_app_access":
        return this.setComputerAppAccess(command.app, command.access);

      default: {
        const unknown: never = command;
        throw new Error(t("app.unknownCommand", { command: JSON.stringify(unknown) }));
      }
    }
  }

  // -------------------------------------------------------------------------------------------
  // Conversation
  // -------------------------------------------------------------------------------------------

  /** Session of the open conversation. */
  private get session(): AgentSession | null {
    return this.open?.session ?? null;
  }

  /** Whether the open conversation is answering. */
  private get running(): boolean {
    return this.open?.running ?? false;
  }

  /** MCP servers of the open conversation. */
  private get mcpServers(): McpRegistrations {
    if (this.open) return this.open.mcpServers;
    const { mcpConfig } = this.requireServices();
    return (this.idleMcp ??= new McpRegistrations(mcpConfig, () => false));
  }

  /** The open conversation and those still answering in the background. */
  private conversations(): Conversation[] {
    return this.open ? [this.open, ...this.background.values()] : [...this.background.values()];
  }

  private requireOpen(): Conversation {
    if (!this.open) throw new Error(t("app.starting"));
    return this.open;
  }

  /** Agent of a conversation: the open one follows the host, the others keep theirs. */
  private agentOf(conversation: ConversationState): AgentProfile {
    const agents = this.services?.settings.get().agents ?? [];
    return findAgent(agents, conversation === this.open ? this.agentId : conversation.agentId);
  }

  private workspaceOf(conversation: ConversationState): WorkspaceProfile {
    const workspaces = this.services?.settings.get().workspaces ?? [];
    return findWorkspace(
      workspaces,
      conversation === this.open ? this.workspaceId : conversation.workspaceId,
    );
  }

  /** Which conversations answer now, and which of those wait for the person. */
  private activity(): SessionActivity {
    const activity: SessionActivity = { running: [], waiting: [] };
    for (const conversation of this.conversations()) {
      const file = conversation.session.sessionFile;
      if (!file || !conversation.running) continue;
      activity.running.push(file);
      if (conversation.approvals.size > 0 || conversation.questions.size > 0)
        activity.waiting.push(file);
    }
    return activity;
  }

  private emitActivity(): void {
    emit({ type: "activity", activity: this.activity() });
  }

  /**
   * A snapshot for a change of the open conversation's settings: without the messages, which did
   * not change (they can be megabytes with screenshots), flagged so a listener keeps its own.
   */
  private settingsSnapshot(): AgentSnapshot {
    return { ...this.snapshot({ withMessages: false }), messagesUnchanged: true };
  }

  private snapshot({ withMessages = true } = {}): AgentSnapshot {
    const open = this.open;
    return {
      status: this.status,
      messages: withMessages ? (open?.transcript.list() ?? []) : [],
      approvals: [...(open?.approvals.values() ?? [])].map((entry) => entry.request),
      questions: [...(open?.questions.values() ?? [])].map((entry) => entry.request),
      queue: open ? queuedMessages(open.session) : { steering: [], followUp: [] },
      model: this.currentModel(),
      agent: this.services ? summarizeAgent(this.currentAgent()) : null,
      thinking: this.thinking(),
      workspace: this.services ? summarizeWorkspace(this.currentWorkspace()) : null,
      workspaceDir: this.session?.sessionManager.getCwd() ?? null,
      sessionPath: this.session?.sessionFile ?? null,
      temporary: this.session ? !this.session.sessionManager.isPersisted() : false,
      context: this.contextUsage(),
      activity: this.activity(),
      yolo: this.yoloState(open),
      goal: open?.goal
        ? { objective: open.goal.objective, status: open.goal.status, waiting: open.goal.stalled }
        : null,
      research: open?.research ? this.summarizeResearch(open.research) : null,
      ...(open?.trace.live() ? { runTrace: open.trace.live() } : {}),
    };
  }

  /** Yolo state of `open`: forced on by Settings, or this conversation's own switch. */
  private yoloState(open: ConversationState | null): AgentSnapshot["yolo"] {
    if (this.services?.settings.get().yoloMode) return { active: true, source: "settings" };
    return { active: open?.yolo === true, source: "conversation" };
  }

  /** Context window usage of the open conversation, null while it has no model. */
  private contextUsage(): ContextUsage | null {
    const usage = this.session?.getContextUsage();
    return usage ? { tokens: usage.tokens, window: usage.contextWindow } : null;
  }

  /** Agent of the open conversation (the default agent when its agent was deleted). */
  private currentAgent(): AgentProfile {
    return findAgent(this.services?.settings.get().agents ?? [], this.agentId);
  }

  /** Workspace of the open conversation (the default workspace when it was deleted). */
  private currentWorkspace(): WorkspaceProfile {
    return findWorkspace(this.services?.settings.get().workspaces ?? [], this.workspaceId);
  }

  /** Model of the open conversation, when it is still usable. */
  private currentModel(): ModelSummary | null {
    const model = this.session?.model;
    const runtime = this.services?.runtime;
    if (!model || !runtime) return null;
    return findAvailable(runtime, { provider: model.provider, modelId: model.id })
      ? summarizeModel(runtime, model)
      : null;
  }

  private async prompt(
    text: string,
    attachments: Attachment[],
    onRunError?: (error: unknown) => void,
    delivery: "steer" | "followUp" | "interrupt" = "followUp",
  ): Promise<void> {
    const session = this.requireSession();
    const trimmed = text.trim();
    if (!trimmed && attachments.length === 0) return;
    if (!this.currentModel()) throw new Error(t("models.noneChosen"));
    const promptedOn = this.open;
    // Copy files and encode images before acknowledging, so a bad attachment fails the send.
    const message = await buildPrompt(
      trimmed || ATTACHMENTS_ONLY_PROMPT,
      attachments,
      session.sessionManager.getCwd(),
    );
    this.keepTemporaryCopies(promptedOn, session, message.copied);
    // Writing to the agent again picks up a goal that was waiting on the person.
    if (this.open?.goal) this.open.goal.stalled = false;
    // The same for a research run waiting on the person.
    if (this.open?.research) this.open.research.stalled = false;
    // The session belongs to the conversation the message was written in, which the window may
    // have left while the attachments were copied.
    if (!promptedOn) throw new Error(t("app.starting"));
    if (delivery === "interrupt" && (this.running || session.isStreaming)) {
      // Stop the answer where it is, as Stop does but without pausing a goal: the message carries
      // on from there. Pending approvals and questions block the run; settle them first.
      await this.interrupt(promptedOn);
    }
    const queuedAs = delivery === "interrupt" ? "followUp" : delivery;
    // Still running: the message goes into Pi's queue (nothing awaits between here and `startRun`).
    if (session.isStreaming) promptedOn.queued.push({ delivery: queuedAs, message });
    this.startRun(session, message, onRunError, queuedAs);
  }

  /**
   * Files copied into the workspace for a temporary conversation are removed when it ends; a saved
   * conversation keeps its attachments, which its messages list. `promptedOn` is the conversation
   * open when `buildPrompt` started: if the window has since moved to a different conversation (a
   * `new_chat` or `open_session` landed while the copy was in flight), these copies belong to
   * nobody still open, so they are removed instead of attached to whatever replaced it.
   */
  private keepTemporaryCopies(
    promptedOn: Conversation | null,
    session: AgentSession,
    copied: string[],
  ): void {
    if (copied.length === 0 || session.sessionManager.isPersisted()) return;
    if (promptedOn && promptedOn === this.open) {
      this.attachedCopies.set(this.open, [
        ...(this.attachedCopies.get(this.open) ?? []),
        ...copied,
      ]);
    } else {
      for (const file of copied) rmSync(file, { force: true });
    }
  }

  /** Sends a message to the model without waiting for the run; progress arrives as events. */
  private startRun(
    session: AgentSession,
    message: PromptMessage,
    onError: (error: unknown) => void = (error) =>
      emit({ type: "error", message: errorMessage(error) }),
    delivery: "steer" | "followUp" = "followUp",
  ): void {
    // prompt() resolves when the whole run finishes. While the agent answers, the message is
    // queued: a steering message is read after the tool calls running now, a follow-up at the end.
    const run = session.prompt(message.text, {
      images: message.images,
      ...(session.isStreaming ? { streamingBehavior: delivery } : {}),
    });
    run.catch(onError);
  }

  private async compact(): Promise<void> {
    const conversation = this.requireOpen();
    const session = conversation.session;
    if (this.running || session.isStreaming) throw new Error(t("conversations.waitForAnswer"));
    if (session.isCompacting) return;
    const short = t("conversations.tooShort");
    if (session.messages.length === 0) throw new Error(short);
    // Snapshot unread messages for memory extraction before compaction summarizes them away.
    const preCompactPasses = this.preparePasses(conversation, true);
    if (preCompactPasses?.memory) {
      this.launchPasses({
        file: preCompactPasses.file,
        memory: preCompactPasses.memory,
        title: null,
      });
    }
    try {
      await session.compact().catch(async (error: unknown) => {
        if (!NOTHING_TO_COMPACT.test(errorMessage(error))) throw error;
        // Pi keeps the newest 20,000 tokens, which can be the whole chat. The person asked for it,
        // so retry keeping less; the default comes back afterwards for automatic compaction.
        const { settingsManager } = session;
        settingsManager.applyOverrides({ compaction: { keepRecentTokens: MANUAL_KEEP_TOKENS } });
        try {
          await session.compact();
        } finally {
          settingsManager.applyOverrides({ compaction: { keepRecentTokens: DEFAULT_KEEP_TOKENS } });
        }
      });
    } catch (error) {
      // Even with the smaller window the conversation is a single exchange.
      if (NOTHING_TO_COMPACT.test(errorMessage(error))) throw new Error(short);
      throw error;
    }
    emit({ type: "sessions_changed" });
    emit({ type: "context", context: this.contextUsage() });
  }

  /**
   * The messages Pi still holds in its queues, per list, oldest first. Pi delivers from the front,
   * so they are the newest of what was queued. Null while a message is still on its way into the
   * queues.
   */
  private waitingQueued(
    conversation: Conversation,
  ): { steer: QueuedEntry[]; followUp: QueuedEntry[] } | null {
    const { session, queued } = conversation;
    const waiting = {
      steer: session.getSteeringMessages().length,
      followUp: session.getFollowUpMessages().length,
    };
    const lists = {
      steer: queued.filter((entry) => entry.delivery === "steer"),
      followUp: queued.filter((entry) => entry.delivery === "followUp"),
    };
    if (lists.steer.length < waiting.steer || lists.followUp.length < waiting.followUp) return null;
    return {
      steer: lists.steer.slice(lists.steer.length - waiting.steer),
      followUp: lists.followUp.slice(lists.followUp.length - waiting.followUp),
    };
  }

  /** Sends a message the agent has not read yet another way, or drops it. */
  private async changeQueued(
    from: "steer" | "followUp",
    index: number,
    text: string,
    to: "steer" | "followUp" | "interrupt" | "remove",
  ): Promise<void> {
    const conversation = this.requireOpen();
    const { session } = conversation;
    const waiting = this.waitingQueued(conversation);
    const picked = waiting?.[from][index];
    // The list may have moved on since the person saw it: never change another message.
    if (!waiting || !picked || queuedText(picked.message.text) !== text)
      throw new Error(t("conversations.queuedGone"));
    waiting[from].splice(index, 1);
    const rest = [...waiting.steer, ...waiting.followUp];
    // Pi cannot take one message out of a queue: empty both and queue the others again.
    session.clearQueue();
    conversation.queued = [];
    // Messages left when the answer finishes while they are queued again go out as a new one.
    const left: PromptMessage[] = [];
    for (const [at, entry] of rest.entries()) {
      if (!session.isStreaming) {
        left.push(...rest.slice(at).map((waitingEntry) => waitingEntry.message));
        break;
      }
      conversation.queued.push(entry);
      await session.prompt(entry.message.text, {
        images: entry.message.images,
        streamingBehavior: entry.delivery,
      });
    }
    if (to !== "remove") left.push(picked.message);
    if (left.length > 0 && !session.isStreaming) {
      this.startRun(session, {
        text: left.map((message) => message.text).join("\n\n"),
        images: left.flatMap((message) => message.images),
      });
      return;
    }
    if (to === "remove") return;
    if (to === "interrupt") {
      // As an interrupting message does: the rest stays queued and is read with this one.
      await this.interrupt(conversation);
      this.startRun(session, picked.message);
      return;
    }
    conversation.queued.push({ delivery: to, message: picked.message });
    await session.prompt(picked.message.text, {
      images: picked.message.images,
      streamingBehavior: to,
    });
  }

  /**
   * Stops the answer of `conversation` for a message that goes on from there. Unlike Stop it keeps
   * a goal or research run active. Pending approvals and questions block the run, so they are
   * settled first.
   */
  private async interrupt(conversation: Conversation): Promise<void> {
    conversation.interrupted = true;
    this.denyAllApprovals(conversation);
    this.skipAllQuestions(conversation);
    await conversation.session.abort();
    // Nothing was running, so no settling run will take the mark off.
    if (!conversation.running) conversation.interrupted = false;
  }

  /** Stops the answer of the open conversation. */
  private async abort(): Promise<void> {
    await this.stop(this.open);
  }

  /** Stops a conversation's answer. */
  private async stop(conversation: Conversation | null): Promise<void> {
    if (!conversation) return;
    // Stopping the answer pauses the goal, or the next turn would start right after.
    if (conversation.goal?.status === "active") {
      conversation.goal.status = "paused";
      this.goalChanged(conversation);
    }
    // The same for a research run.
    if (conversation.research?.status === "active") {
      conversation.research.status = "paused";
      this.researchChanged(conversation);
    }
    // Pending approvals and questions block the run; settle them first or abort() would wait forever.
    this.denyAllApprovals(conversation);
    this.skipAllQuestions(conversation);
    // Messages still waiting would start another turn; the composer takes them back instead.
    conversation.session.clearQueue();
    conversation.queued = [];
    await conversation.session.abort();
  }

  // -------------------------------------------------------------------------------------------
  // Goals
  // -------------------------------------------------------------------------------------------

  private async setGoal(command: AgentCommandMap["set_goal"]["params"]): Promise<void> {
    const conversation = this.requireOpen();
    const busy = conversation.running || conversation.session.isStreaming;
    const { goal } = conversation;
    switch (command.action) {
      case "start": {
        const objective = command.objective.trim();
        if (!objective) throw new Error(t("goal.empty"));
        if (objective.length > MAX_OBJECTIVE_LENGTH)
          throw new Error(t("goal.tooLong", { max: MAX_OBJECTIVE_LENGTH }));
        if (goal) throw new Error(t("goal.exists"));
        if (busy) throw new Error(t("conversations.waitForAnswer"));
        if (!this.currentModel()) throw new Error(t("models.noneChosen"));
        conversation.goal = { objective, status: "active", stalled: false };
        this.goalChanged(conversation);
        // The objective is the first message; the agent carries on by itself after each turn.
        try {
          // A run that cannot even start leaves nothing to carry the goal on: pause it.
          await this.prompt(objective, [], (error) => {
            if (conversation.goal?.status === "active") {
              conversation.goal.status = "paused";
              this.goalChanged(conversation);
            }
            emit({ type: "error", message: errorMessage(error) });
          });
        } catch (error) {
          conversation.goal = null;
          this.goalChanged(conversation);
          throw error;
        }
        return;
      }
      case "resume":
        if (goal?.status !== "paused") throw new Error(t("goal.nothingToResume"));
        if (busy) throw new Error(t("conversations.waitForAnswer"));
        if (!this.currentModel()) throw new Error(t("models.noneChosen"));
        goal.status = "active";
        goal.stalled = false;
        this.goalChanged(conversation);
        this.continueGoal(conversation);
        return;
      case "pause":
        if (goal?.status === "active") {
          goal.status = "paused";
          this.goalChanged(conversation);
        }
        return;
      case "clear":
        if (goal) {
          conversation.goal = null;
          this.goalChanged(conversation);
        }
        return;
    }
  }

  /**
   * The goal changed: records it on the conversation and gives the agent the `complete_goal` tool
   * while it is active. Mid-answer, both wait until the answer settles (a custom entry between a
   * tool call and its result would split them in the saved branch).
   */
  private goalChanged(conversation: Conversation): void {
    if (!conversation.running && !conversation.session.isStreaming) {
      this.persistGoal(conversation);
      this.applyActiveTools(conversation.session, this.liveScope(conversation));
    }
    if (conversation === this.open) emit({ type: "snapshot", snapshot: this.settingsSnapshot() });
  }

  private persistGoal(conversation: Conversation): void {
    const entry = goalEntry(conversation.goal);
    const saved = JSON.stringify(entry);
    if (saved === conversation.goalSaved) return;
    conversation.goalSaved = saved;
    conversation.session.sessionManager.appendCustomEntry(GOAL_ENTRY_TYPE, entry);
  }

  /** Starts the next turn of the active goal with a message the chat does not show. */
  private continueGoal(conversation: Conversation): void {
    const goal = conversation.goal;
    if (goal?.status !== "active") return;
    conversation.session
      .sendCustomMessage(
        { customType: GOAL_CONTINUE_TYPE, content: goalContinuation(goal), display: false },
        { triggerTurn: true },
      )
      .catch((error: unknown) => {
        if (conversation.goal === goal) {
          goal.status = "paused";
          this.goalChanged(conversation);
        }
        emit({ type: "error", message: errorMessage(error) });
      });
  }

  /**
   * A run settled: saves the goal, then decides what an active goal does next. A turn that was
   * stopped or failed pauses it, one without a tool call waits for the person, and any other one is
   * followed by the next turn.
   */
  private afterGoalTurn(conversation: Conversation): void {
    this.persistGoal(conversation);
    this.applyActiveTools(conversation.session, this.liveScope(conversation));
    const goal = conversation.goal;
    // The message that interrupted the run carries the goal on.
    if (goal?.status !== "active" || conversation.interrupted) return;
    const last = conversation.session.messages.findLast(
      (message): message is AssistantMessage => message.role === "assistant",
    );
    const outcome = goalOutcome({
      stopReason: last?.stopReason,
      toolCalls: conversation.toolCalls,
    });
    if (outcome === "pause") goal.status = "paused";
    else if (outcome === "stall") goal.stalled = true;
    if (outcome !== "continue") {
      this.goalChanged(conversation);
      return;
    }
    // Let the settled run finish unwinding before the next one starts.
    setImmediate(() => {
      if (conversation.goal !== goal || goal.status !== "active" || goal.stalled) return;
      if (conversation.running || conversation.session.isStreaming) return;
      this.continueGoal(conversation);
    });
  }

  /**
   * A run settled: when it wrote a checklist and ended with items still open, asks the agent once
   * (with a message the chat does not show) to bring it up to date. The reminder's own run is never
   * followed by another one, and goals and research runs carry on by themselves instead.
   */
  private afterTodoTurn(conversation: Conversation): void {
    if (conversation.todoReminded) {
      conversation.todoReminded = false;
      return;
    }
    if (conversation.goal?.status === "active" || conversation.research?.status === "active")
      return;
    const messages = conversation.session.messages;
    const last = messages.findLast(
      (message): message is AssistantMessage => message.role === "assistant",
    );
    if (last?.stopReason !== "stop") return;
    const open = unfinishedTodos(messages);
    if (open.length === 0) return;
    conversation.todoReminded = true;
    // Let the settled run finish unwinding before the next one starts.
    setImmediate(() => {
      if (conversation.running || conversation.session.isStreaming) {
        conversation.todoReminded = false;
        return;
      }
      conversation.session
        .sendCustomMessage(
          { customType: TODO_REMINDER_TYPE, content: todoReminder(open), display: false },
          { triggerTurn: true },
        )
        .catch(() => {
          conversation.todoReminded = false;
        });
    });
  }

  /**
   * Research runs: the person gives a question and a depth and the agent works through it in
   * rounds until it saves a report. Same shape as goals (state on the conversation, a saved entry,
   * hidden continuation turns) plus the plan question and the report files.
   */

  /** What the UI and channels see of a research run. */
  private summarizeResearch = (state: ResearchState): ResearchSummary => ({
    question: state.question,
    depth: state.depth,
    status: state.status,
    phase: state.phase,
    waiting: state.stalled,
    visited: state.visited.length,
    sources: state.sources,
    report: state.report
      ? { markdown: state.report.markdown, html: state.htmlSaved ? state.report.html : null }
      : null,
  });

  private async setResearch(command: AgentCommandMap["set_research"]["params"]): Promise<void> {
    const conversation = this.requireOpen();
    const busy = conversation.running || conversation.session.isStreaming;
    const run = conversation.research;
    switch (command.action) {
      case "start": {
        const question = command.question.trim();
        if (!question) throw new Error(t("research.empty"));
        if (question.length > MAX_RESEARCH_QUESTION_LENGTH)
          throw new Error(t("research.tooLong", { max: MAX_RESEARCH_QUESTION_LENGTH }));
        // A finished run gives way to the new one, which can build on its report.
        if (run && run.status !== "done") throw new Error(t("research.exists"));
        if (conversation.goal) throw new Error(t("research.goalRunning"));
        if (busy) throw new Error(t("conversations.waitForAnswer"));
        if (!this.currentModel()) throw new Error(t("models.noneChosen"));
        const previous = this.existingPrevious(
          conversation.session.sessionManager.getCwd(),
          previousOf(run) ?? readPreviousResearch(conversation.session.sessionManager),
        );
        conversation.research = {
          question,
          depth: command.depth,
          status: "active",
          phase: "planning",
          stalled: false,
          turns: 0,
          visited: [],
          sources: [],
          report: null,
          htmlSaved: false,
          ownedFiles: [],
          folder: null,
          notes: [],
          previous,
        };
        this.researchChanged(conversation);
        // The question is the first message; the agent carries on by itself after each turn.
        try {
          await this.prompt(question, [], (error) => {
            if (conversation.research?.status === "active") {
              conversation.research.status = "paused";
              this.researchChanged(conversation);
            }
            emit({ type: "error", message: errorMessage(error) });
          });
        } catch (error) {
          conversation.research = null;
          this.researchChanged(conversation);
          throw error;
        }
        return;
      }
      case "resume":
        if (run?.status !== "paused") throw new Error(t("research.nothingToResume"));
        if (busy) throw new Error(t("conversations.waitForAnswer"));
        if (!this.currentModel()) throw new Error(t("models.noneChosen"));
        run.status = "active";
        run.stalled = false;
        this.researchChanged(conversation);
        this.continueResearch(conversation);
        return;
      case "pause":
        if (run?.status === "active") {
          run.status = "paused";
          this.researchChanged(conversation);
        }
        return;
      case "clear":
        if (run) {
          // A plan question still open belongs to the run being cleared: settle it, or the tool
          // would wait for an answer to a plan that no longer exists.
          this.skipAllQuestions(conversation);
          conversation.research = null;
          this.researchChanged(conversation);
        }
        return;
    }
  }

  /** `previous` when its report is still in the workspace; a run cannot build on a deleted one. */
  private existingPrevious(
    cwd: string,
    previous: PreviousResearch | null,
  ): PreviousResearch | null {
    if (!previous) return null;
    if (!existsSync(join(cwd, previous.report))) return null;
    return previous.notes && !existsSync(join(cwd, previous.notes))
      ? { ...previous, notes: null }
      : previous;
  }

  /** The saved report text of the open conversation's research run, for clients with no workspace. */
  private getResearchReport(): ResearchReport | null {
    const state = this.requireOpen().research;
    const dir = this.session?.sessionManager.getCwd() ?? this.services?.paths.workspaceDir ?? null;
    if (!state?.report || !dir) return null;
    const read = (rel: string): string | null => {
      try {
        const file = realpathSync(join(dir, rel));
        if (!file.startsWith(realpathSync(dir))) return null;
        return readFileSync(file, "utf8");
      } catch {
        return null;
      }
    };
    const markdown = read(state.report.markdown);
    if (markdown === null) return null;
    return {
      markdown,
      html: state.htmlSaved ? (read(state.report.html) ?? null) : null,
      markdownPath: state.report.markdown,
      htmlPath: state.htmlSaved ? state.report.html : null,
    };
  }

  /**
   * The research run changed: records it, gives the agent its tools while active, and tells the
   * open conversation's clients. Mid-answer both wait until the answer settles (a custom entry
   * between a tool call and its result would split them in the saved branch).
   */
  private researchChanged(conversation: Conversation): void {
    if (!conversation.running && !conversation.session.isStreaming) {
      this.persistResearch(conversation);
      this.applyActiveTools(conversation.session, this.liveScope(conversation));
    }
    if (conversation === this.open) {
      emit({
        type: "research",
        research: conversation.research ? this.summarizeResearch(conversation.research) : null,
      });
      emit({ type: "snapshot", snapshot: this.settingsSnapshot() });
    }
  }

  private persistResearch(conversation: Conversation): void {
    const entry = researchEntry(conversation.research);
    const saved = JSON.stringify(entry);
    if (saved === conversation.researchSaved) return;
    conversation.researchSaved = saved;
    conversation.session.sessionManager.appendCustomEntry(RESEARCH_ENTRY_TYPE, entry);
  }

  /** Starts the next turn of an active research run with a message the chat does not show. */
  private continueResearch(conversation: Conversation): void {
    const run = conversation.research;
    if (run?.status !== "active") return;
    conversation.session
      .sendCustomMessage(
        { customType: RESEARCH_CONTINUE_TYPE, content: researchContinuation(run), display: false },
        { triggerTurn: true },
      )
      .catch((error: unknown) => {
        if (conversation.research === run) {
          run.status = "paused";
          this.researchChanged(conversation);
        }
        emit({ type: "error", message: errorMessage(error) });
      });
  }

  /**
   * A run settled: saves it, then decides what an active run does next. A turn that was stopped or
   * failed pauses it, one without a tool call waits for the person, one past the turn cap pauses
   * with an error, and any other one is followed by the next turn.
   */
  private afterResearchTurn(conversation: Conversation): void {
    this.persistResearch(conversation);
    this.applyActiveTools(conversation.session, this.liveScope(conversation));
    const run = conversation.research;
    if (run?.status !== "active" || conversation.interrupted) return;
    const next = settleResearchTurn(run, {
      stopReason: lastReply(conversation.session)?.stopReason,
      toolCalls: conversation.toolCalls,
    });
    if (next !== "continue") {
      this.researchChanged(conversation);
      if (next === "turnCap")
        emit({
          type: "error",
          message: t("research.turnCap", { max: MAX_RESEARCH_TURNS[run.depth] }),
        });
      return;
    }
    // Let the settled run finish unwinding before the next one starts.
    setImmediate(() => {
      if (conversation.research !== run || run.status !== "active" || run.stalled) return;
      if (conversation.running || conversation.session.isStreaming) return;
      this.continueResearch(conversation);
    });
  }

  /** A chat's research host. Changes need no emit: a chat is not the window's conversation. */
  private chatResearchHost(chat: Pick<ChatRuntime, "research">): ResearchHost {
    return this.researchHost(
      () => chat.research ?? null,
      () => {},
    );
  }

  /** Counts the web pages a finished tool call opened, while a research run is active. */
  private noteOpenedPages(
    research: ResearchHost | undefined,
    event: Extract<AgentSessionEvent, { type: "tool_execution_end" }>,
  ): void {
    if (research?.current()?.status !== "active") return;
    const content: unknown = event.result?.content;
    research.noteVisited(
      openedPages(event.toolName, Array.isArray(content) ? content : [], event.result?.details),
    );
  }

  /**
   * The research host a scope exposes: the state of a conversation or chat, plus how a change
   * reaches the person (persist, reactivate tools, emit).
   */
  private researchHost(getState: () => ResearchState | null, changed: () => void): ResearchHost {
    return {
      current: getState,
      setPhase: (phase) => {
        const run = getState();
        if (run && run.phase !== phase) {
          run.phase = phase;
          changed();
        }
      },
      setDepth: (depth) => {
        const run = getState();
        if (run && run.depth !== depth) {
          run.depth = depth;
          changed();
        }
      },
      addSources: (sources) => {
        const run = getState();
        if (!run) return [];
        const numbers = addSources(run, sources);
        changed();
        return numbers;
      },
      noteVisited: (urls) => {
        const run = getState();
        if (!run) return;
        let added = false;
        for (const url of urls) {
          const trimmed = url.trim();
          if (trimmed && !run.visited.includes(trimmed)) {
            run.visited.push(trimmed);
            added = true;
          }
        }
        if (added) changed();
      },
      markChanged: changed,
      complete: () => {
        const run = getState();
        if (run && run.status !== "done") {
          run.status = "done";
          run.phase = "done";
          changed();
        }
      },
      forgetPrevious: () => {
        const run = getState();
        if (run?.previous) {
          run.previous = null;
          changed();
        }
      },
    };
  }

  /**
   * Switch to a saved conversation, or to a new one (in `workspaceId`, else the open workspace;
   * `temporary` keeps it out of history). An answer in progress carries on in the background, and
   * comes back when its conversation is opened again; a temporary conversation has no file to
   * come back to, so leaving it ends it.
   */
  private async openSession(
    path: string | null,
    workspaceId: string | null = null,
    temporary = false,
  ): Promise<void> {
    const resumed = path ? this.background.get(path) : undefined;
    if (resumed && resumed === this.open) return;
    await this.leaveOpen();
    if (resumed) {
      this.background.delete(path ?? "");
      this.open = resumed;
      this.agentId = resumed.agentId;
      this.workspaceId = resumed.workspaceId;
      this.refreshStatus();
    } else {
      await this.startSession(
        path ? this.savedSessionManager(path) : this.newSessionManager(workspaceId, temporary),
      );
      this.requireOpen().transcript.load(branchEntries(this.requireSession().sessionManager));
    }
    emit({ type: "snapshot", snapshot: this.snapshot() });
  }

  /**
   * Takes the open conversation out of the window: left to answer in the background, or closed.
   */
  private async leaveOpen(): Promise<void> {
    const conversation = this.open;
    if (!conversation) return;
    const file = conversation.session.sessionFile;
    if (file && (conversation.running || conversation.session.isStreaming)) {
      // Nobody watches it there: a goal or a research run waits for the person to come back and
      // resume it.
      if (conversation.goal?.status === "active") {
        conversation.goal.status = "paused";
        this.goalChanged(conversation);
      }
      if (conversation.research?.status === "active") {
        conversation.research.status = "paused";
        this.researchChanged(conversation);
      }
      conversation.agentId = this.agentId;
      conversation.workspaceId = this.workspaceId;
      this.background.set(file, conversation);
      this.open = null;
      return;
    }
    // A conversation that is left is done for now: its memory pass need not wait for the timer.
    const memoryPass = file ? this.prepareMemoryExtraction(conversation, file) : null;
    await this.abort();
    this.disposeSession();
    if (memoryPass) this.launchMemory(memoryPass);
  }

  /** Closes a background conversation, stopping its answer if it still has one. */
  private async closeBackground(file: string): Promise<void> {
    const conversation = this.background.get(file);
    if (!conversation) return;
    // Only deletions get here: a memory pass still in flight must not apply its changes.
    conversation.memoryPass = false;
    this.background.delete(file);
    await this.stop(conversation).catch(() => undefined);
    this.release(conversation);
    this.emitActivity();
  }

  /**
   * A new conversation in a workspace, with the workspace's agent (else the agent picked last).
   * Kept in memory until the first reply; a temporary one is never written at all.
   */
  private newSessionManager(workspaceId: string | null = null, temporary = false): SessionManager {
    const { paths, settings } = this.requireServices();
    const { agents, workspaces, activeAgentId } = settings.get();
    const workspace = findWorkspace(workspaces, workspaceId ?? this.workspaceId);
    this.agentId = findAgent(agents, workspace.agentId ?? activeAgentId).id;
    const cwd = this.workspaceFor(workspace);
    // The folder may have fallen back to the default one, so name the workspace it belongs to.
    this.workspaceId = workspaceForCwd(workspaces, cwd, paths.workspaceDir).id;
    const manager = temporary
      ? SessionManager.inMemory(cwd)
      : SessionManager.create(cwd, paths.sessionDir);
    manager.appendCustomEntry(AGENT_ENTRY_TYPE, { agentId: this.agentId });
    return manager;
  }

  /**
   * A saved conversation with its own agent, in the workspace its folder belongs to. One whose
   * workspace was deleted continues in the default workspace.
   */
  private savedSessionManager(path: string): SessionManager {
    const { paths, settings } = this.requireServices();
    const { agents, workspaces } = settings.get();
    const manager = SessionManager.open(path, paths.sessionDir);
    this.agentId = findAgent(agents, conversationAgentId(manager)).id;
    const workspace = workspaceForCwd(workspaces, manager.getCwd(), paths.workspaceDir);
    const cwd = this.workspaceFor(workspace);
    // The folder may have fallen back to the default one, so name the workspace it belongs to.
    this.workspaceId = workspaceForCwd(workspaces, cwd, paths.workspaceDir).id;
    return cwd === manager.getCwd() ? manager : SessionManager.open(path, paths.sessionDir, cwd);
  }

  /** The workspace's folder, created when missing; the app's folder when it cannot be. */
  private workspaceFor(workspace: WorkspaceProfile): string {
    const { paths } = this.requireServices();
    if (!workspace.dir) return paths.workspaceDir;
    try {
      mkdirSync(workspace.dir, { recursive: true });
      return workspace.dir;
    } catch (error) {
      emit({
        type: "error",
        message: t("workspaces.folderUnusable", {
          name: workspace.name,
          error: errorMessage(error),
        }),
      });
      return paths.workspaceDir;
    }
  }

  private async listSessions(): Promise<SessionSummary[]> {
    const { paths, settings } = this.requireServices();
    const { workspaces, pinnedSessions } = settings.get();
    const pins = new Set(pinnedSessions);
    // Conversations of every workspace and agent.
    const sessions = await this.savedSessions();
    const saved = new Set(sessions.map((info) => info.path));
    // Titles proposed during a turn, not yet written to their session.
    const proposed = new Map<string, string>();
    for (const { session, pendingTitle } of this.conversations())
      if (session.sessionFile && pendingTitle) proposed.set(session.sessionFile, pendingTitle);
    const rows: SessionSummary[] = sessions
      .filter((info) => info.messageCount > 0)
      .map((info) => ({
        path: info.path,
        workspaceId: workspaceForCwd(workspaces, info.cwd, paths.workspaceDir).id,
        title: sessionTitle(
          info.name || proposed.get(info.path),
          info.firstMessage,
          this.titleFallbacks(),
        ),
        modified: info.modified.getTime(),
        messageCount: info.messageCount,
        pinned: pins.has(pinKey(info.path)),
      }));
    // A first reply is still on its way: the file is written with it, but the chat is listed now.
    for (const conversation of this.conversations()) {
      const { session } = conversation;
      const file = session.sessionFile;
      if (!file || saved.has(file) || !conversation.running) continue;
      const first = session.sessionManager
        .getBranch()
        .find((entry) => entry.type === "message" && entry.message.role === "user");
      rows.push({
        path: file,
        workspaceId: conversation === this.open ? this.workspaceId : conversation.workspaceId,
        title: sessionTitle(
          session.sessionName || conversation.pendingTitle || undefined,
          first?.type === "message" ? userContent(first.message).text : "",
          this.titleFallbacks(),
        ),
        modified: Date.now(),
        messageCount: session.messages.length,
        pinned: pins.has(pinKey(file)),
      });
    }
    return rows.sort((a, b) => b.modified - a.modified);
  }

  /** Translated titles for conversations that have no name and no text of their own. */
  private titleFallbacks(): Parameters<typeof sessionTitle>[2] {
    return {
      skillTitle: (name) => t("conversations.skillTitle", { name }),
      untitled: t("conversations.untitled"),
    };
  }

  /** Every saved session as the agent sees it, newest first; `currentFile` marks the one running. */
  private async sessionRows(currentFile: string | undefined): Promise<SessionRow[]> {
    const { paths, settings, chatSessions } = this.requireServices();
    const { workspaces, scheduledTasks } = settings.get();
    const chatFiles = new Map(chatSessions.entries().map(([key, file]) => [file, key]));
    const taskFiles = new Set(
      scheduledTasks.flatMap((task) =>
        task.lastRun?.sessionPath ? [task.lastRun.sessionPath] : [],
      ),
    );
    const infos = await this.savedSessions();
    return infos
      .filter((info) => info.messageCount > 0)
      .sort((a, b) => b.modified.getTime() - a.modified.getTime())
      .map((info) => {
        // A scheduled run's title starts with the clock, so older runs are found too.
        if (info.name?.startsWith("⏰")) taskFiles.add(info.path);
        const { kind, peer } = classifySession(info.path, chatFiles, taskFiles);
        return {
          id: sessionRef(info.path),
          title: sessionTitle(info.name, info.firstMessage, this.titleFallbacks()),
          kind,
          peer,
          workspaceId: workspaceForCwd(workspaces, info.cwd, paths.workspaceDir).id,
          modified: info.modified.getTime(),
          messageCount: info.messageCount,
          preview: previewOf(info.firstMessage),
          isCurrent: info.path === currentFile,
        };
      });
  }

  /** The messages of the saved session with `id`; only files in the session folder are read. */
  private async sessionHistory(id: string): Promise<HistoryLine[]> {
    const file = this.findSessionPath(id);
    if (!file) return [];
    const manager = SessionManager.open(file, this.requireServices().paths.sessionDir);
    return historyLines(
      manager.getBranch().flatMap((entry) => (entry.type === "message" ? [entry.message] : [])),
    );
  }

  /** The person's own chat on a channel, when one is paired and on. */
  private homePeer(): PeerRow | null {
    return this.ownerPeers()[0] ?? null;
  }

  /** The owner's private chat on each channel that is paired and on, Telegram first. */
  private ownerPeers(): PeerRow[] {
    const rows: PeerRow[] = [];
    for (const channel of this.channelServices()) {
      const { enabled, ownerKey, ownerName } = channel.summary();
      if (!enabled || ownerKey === null) continue;
      rows.push({
        id: rows.length === 0 ? "home" : ownerKey,
        label: `${channel.label}${ownerName ? ` – ${ownerName}` : ""}`,
        key: ownerKey,
      });
    }
    return rows;
  }

  private peerRows(): PeerRow[] {
    return this.ownerPeers();
  }

  private renameSession(path: string, name: string): void {
    const trimmed = name.trim();
    if (!trimmed) throw new Error(t("conversations.enterName"));
    const live = this.conversations().find((entry) => entry.session.sessionFile === path);
    if (live) live.session.setSessionName(trimmed);
    else
      SessionManager.open(path, this.requireServices().paths.sessionDir).appendSessionInfo(trimmed);
    emit({ type: "sessions_changed" });
  }

  private async deleteSession(path: string): Promise<void> {
    const open = this.open;
    if (open?.session.sessionFile === path) {
      // A conversation being deleted is never read: its run may still settle on the way out.
      open.memoryPass = false;
      await this.openSession(null);
    }
    await this.closeBackground(path);
    await this.closeChatsHolding(path);
    await rm(path, { force: true });
    this.setPinned(path, false);
    emit({ type: "sessions_changed" });
  }

  /** Deletes every saved conversation that belongs to `workspaceId`, open or in the background. */
  private async clearWorkspaceSessions(workspaceId: string): Promise<void> {
    this.requireWorkspace(workspaceId);
    const { paths, settings } = this.requireServices();
    const { workspaces } = settings.get();
    const infos = await this.savedSessions();
    const targets = infos
      .filter(
        (info) => workspaceForCwd(workspaces, info.cwd, paths.workspaceDir).id === workspaceId,
      )
      .map((info) => info.path);
    for (const conversation of this.conversations()) {
      const file = conversation.session.sessionFile;
      const belongs = conversation === this.open ? this.workspaceId : conversation.workspaceId;
      if (file && belongs === workspaceId && !targets.includes(file)) targets.push(file);
    }
    for (const path of targets) {
      const open = this.open;
      if (open?.session.sessionFile === path) {
        // A conversation being deleted is never read: its run may still settle on the way out.
        open.memoryPass = false;
        await this.openSession(null);
      }
      await this.closeBackground(path);
      await this.closeChatsHolding(path);
      await rm(path, { force: true });
      this.setPinned(path, false);
    }
    emit({ type: "sessions_changed" });
  }

  /** Pins are kept by file name in settings.json; deleting a conversation forgets its pin. */
  private setPinned(path: string, pinned: boolean): boolean {
    const { settings } = this.requireServices();
    const key = pinKey(path);
    if (settings.get().pinnedSessions.includes(key) === pinned) return false;
    settings.update((draft) => {
      draft.pinnedSessions = pinned
        ? [...draft.pinnedSessions, key]
        : draft.pinnedSessions.filter((name) => name !== key);
    });
    return true;
  }

  private pinSession(path: string, pinned: boolean): void {
    if (this.setPinned(path, pinned)) emit({ type: "sessions_changed" });
  }

  private searchSessions(query: string): Promise<SessionSearchHit[]> {
    const { paths, settings } = this.requireServices();
    const { workspaces } = settings.get();
    return searchSessions(
      paths.sessionDir,
      query,
      (cwd) => workspaceForCwd(workspaces, cwd, paths.workspaceDir).id,
      this.titleFallbacks(),
    );
  }

  /** A saved conversation as a Markdown or HTML document, in the app's language. */
  private exportSession(path: string, format: "md" | "html"): SessionExport {
    const { paths, settings } = this.requireServices();
    const manager = SessionManager.open(path, paths.sessionDir);
    const messages = new Transcript(() => {});
    messages.load(branchEntries(manager));
    const firstUser = manager
      .getBranch()
      .find((entry) => entry.type === "message" && entry.message.role === "user");
    const title = sessionTitle(
      manager.getSessionName(),
      firstUser?.type === "message" ? userContent(firstUser.message).text : "",
      this.titleFallbacks(),
    );
    const source = {
      title,
      workspaceName: workspaceForCwd(
        settings.get().workspaces,
        manager.getCwd(),
        paths.workspaceDir,
      ).name,
      date: new Date().toLocaleDateString("sv-SE"), // yyyy-mm-dd in local time
      messages: messages.list(),
    };
    const labels = {
      user: t("conversations.export.you"),
      assistant: t("conversations.export.assistant"),
      image: t("conversations.export.image"),
      skill: (name: string) => t("conversations.export.skill", { name }),
      attachment: (name: string) => t("conversations.export.attachment", { name }),
      tool: (name: string, target: string) =>
        target
          ? t("conversations.export.toolOn", { name, target })
          : t("conversations.export.tool", { name }),
      exportedOn: (date: string) => t("conversations.export.exportedOn", { date }),
      workspace: (name: string) => t("conversations.export.workspace", { name }),
    };
    return {
      suggestedName: exportFileName(title),
      content:
        format === "md"
          ? conversationToMarkdown(source, labels)
          : conversationToHtml(source, labels, currentLanguage()),
    };
  }

  /** Tokens and estimated cost over every reply of the open conversation, as billed. */
  private usage(): SessionUsage {
    const entries = this.session?.sessionManager.getEntries() ?? [];
    const runtime = this.services?.runtime;
    return summarizeUsage(
      entries.flatMap((entry) => (entry.type === "message" ? [entry.message] : [])),
      (reply) => {
        const model = runtime
          ?.getModels()
          .find((known) => known.provider === reply.provider && known.id === reply.model);
        // Pi's own pricing (tiers, one-hour cache writes); it fills the cost of a copy of the usage.
        return model ? calculateCost(model, structuredClone(reply.usage)).total : undefined;
      },
    );
  }

  // -------------------------------------------------------------------------------------------
  // Message actions
  // -------------------------------------------------------------------------------------------

  private idleSession(): AgentSession {
    const session = this.requireSession();
    if (this.running || session.isStreaming || session.isCompacting)
      throw new Error(t("conversations.waitForAnswer"));
    return session;
  }

  /** The user message of `entryId` on the open conversation's branch. */
  private userEntry(session: AgentSession, entryId: string) {
    const manager = session.sessionManager;
    const entry = manager.getEntry(entryId);
    if (!entry || !chatEntryIds(manager).includes(entryId))
      throw new Error(t("conversations.messageNotFound"));
    if (entry.type !== "message" || entry.message.role !== "user")
      throw new Error(t("conversations.notEditable"));
    return entry.message;
  }

  /**
   * Continues from the entry before a user message, dropping it and everything after it (they stay
   * in the file as another branch), and sends `message` in its place.
   */
  private async resend(session: AgentSession, entryId: string, message: PromptMessage) {
    if (!this.currentModel()) throw new Error(t("models.noneChosen"));
    const manager = session.sessionManager;
    if (manager.getLeafId() === entryId) {
      // Pi does not move off the entry it is on, which is the case for a message nobody answered.
      const parent = manager.getEntry(entryId)?.parentId ?? null;
      if (parent === null) manager.resetLeaf();
      else manager.branch(parent);
      session.agent.state.messages = manager.buildSessionProjection().messages;
    } else {
      await session.navigateTree(entryId);
    }
    // The chosen branch decides the goal: one that is not on it ends here, `complete_goal` with it.
    const conversation = this.requireOpen();
    const onBranch = readGoal(manager);
    conversation.goal =
      onBranch && conversation.goal?.objective === onBranch.objective
        ? conversation.goal
        : onBranch;
    // Unknown what the branch recorded of a goal that stays: save it again with the next turn.
    conversation.goalSaved = conversation.goal ? "" : JSON.stringify(goalEntry(null));
    this.applyActiveTools(session, this.liveScope(conversation));
    conversation.transcript.load(branchEntries(manager));
    emit({ type: "snapshot", snapshot: this.snapshot() });
    this.startRun(session, message);
  }

  /** Asks again for the last answer: the last user message is sent anew from where it was. */
  private async regenerate(): Promise<void> {
    const session = this.idleSession();
    const branch = session.sessionManager.getBranch();
    const lastUser = branch.findLastIndex(
      (entry) => entry.type === "message" && entry.message.role === "user",
    );
    const user = branch[lastUser];
    const answered = branch
      .slice(lastUser + 1)
      .some((entry) => entry.type === "message" && entry.message.role === "assistant");
    if (!user || user.type !== "message" || !answered)
      throw new Error(t("conversations.noAnswerToRedo"));
    const { text, images } = userContent(user.message);
    await this.resend(session, user.id, { text, images });
  }

  private async editMessage(params: {
    entryId: string;
    text: string;
    attachments: Attachment[];
    keep: { files: string[]; images: number[] };
  }): Promise<void> {
    const session = this.idleSession();
    const original = userContent(this.userEntry(session, params.entryId));
    const skills = parseSkillBlocks(original.text);
    const oldFiles = splitAttachedFiles(skills ? (skills.userMessage ?? "") : original.text).files;
    const keptFiles = oldFiles
      .map((file) => file.path)
      .filter((path) => params.keep.files.includes(path));
    const keptImages = original.images.filter((_, index) => params.keep.images.includes(index));

    const typed = params.text.trim();
    const hasAttachments = keptFiles.length + keptImages.length + params.attachments.length > 0;
    if (!typed && !skills && !hasAttachments) return;
    // The skills stay invoked: they are expanded again as commands.
    const base = skills
      ? [...skills.names.map((name) => `/skill:${name}`), ...(typed ? [typed] : [])].join(" ")
      : typed || ATTACHMENTS_ONLY_PROMPT;
    // Files and images are prepared before anything is dropped, so a bad attachment fails the edit.
    const addedTo = this.open;
    const added = await buildPrompt(base, params.attachments, session.sessionManager.getCwd());
    this.keepTemporaryCopies(addedTo, session, added.copied);
    const addedFiles = splitAttachedFiles(added.text).files.map((file) => file.path);
    await this.resend(session, params.entryId, {
      text: withAttachedFiles(base, [...keptFiles, ...addedFiles]),
      images: [...keptImages, ...added.images],
    });
  }

  /** Starts a new conversation with the chat up to and including a message, and opens it. */
  private async branchSession(entryId: string): Promise<void> {
    const session = this.idleSession();
    const { paths } = this.requireServices();
    const file = session.sessionFile;
    const manager = session.sessionManager;
    if (!file || !existsSync(file)) throw new Error(t("conversations.cannotBranch"));
    if (!chatEntryIds(manager).includes(entryId))
      throw new Error(t("conversations.messageNotFound"));
    // A second manager over the same file: branching rewrites the manager it is called on.
    const fork = SessionManager.open(file, paths.sessionDir);
    const forked = fork.createBranchedSession(endOfTurnEntry(fork, entryId));
    if (!forked) throw new Error(t("conversations.cannotBranch"));
    const first = fork
      .getBranch()
      .find((entry) => entry.type === "message" && entry.message.role === "user");
    const title = sessionTitle(
      manager.getSessionName(),
      first?.type === "message" ? userContent(first.message).text : "",
      this.titleFallbacks(),
    );
    fork.appendSessionInfo(t("conversations.branchTitle", { title }));
    await this.openSession(forked);
  }

  /**
   * Model for a conversation: `preferred` (a saved chat's own model) when still usable, else the
   * agent's model, else the default model, else the first available one.
   */
  private chooseModel(
    preferred: ModelRef | null,
    scope: SessionScope = this.liveScope(this.requireOpen()),
  ): Model<Api> | undefined {
    const { runtime, settings } = this.requireServices();
    const first = [...runtime.getAvailableSnapshot()].sort((a, b) => {
      const providerA = runtime.getProvider(a.provider)?.name ?? a.provider;
      const providerB = runtime.getProvider(b.provider)?.name ?? b.provider;
      return providerA.localeCompare(providerB) || a.name.localeCompare(b.name);
    })[0];
    return (
      findAvailable(runtime, preferred) ??
      findAvailable(runtime, scope.agent().model) ??
      findAvailable(runtime, settings.get().defaultModel) ??
      first
    );
  }

  /** A window conversation's agent, workspace, MCP servers, and approval gate. */
  private liveScope(conversation: ConversationState): SessionScope {
    return {
      agent: () => this.agentOf(conversation),
      workspace: () => this.workspaceOf(conversation),
      mcpServers: conversation.mcpServers,
      approvalGate: this.gateFor({
        agent: () => this.agentOf(conversation),
        ask: (request) => this.requestApproval(conversation, request),
        computerApps: conversation.computerApps,
        yolo: () => conversation.yolo,
      }),
      askUser: (call, signal) => this.requestQuestion(conversation, call, signal),
      surface: { kind: "window", label: "in the desktop window" },
      visibility: "all",
      trace: () => conversation.trace,
      goal: {
        current: () => conversation.goal,
        complete: () => {
          conversation.goal = null;
          const live = this.conversations().find((other) => other === conversation);
          if (live) this.goalChanged(live);
        },
      },
      research: this.researchHost(
        () => conversation.research,
        () => {
          const live = this.conversations().find((other) => other === conversation);
          if (live) this.researchChanged(live);
        },
      ),
    };
  }

  /**
   * Builds a Pi session for `sessionManager` (its cwd is the workspace) from the same pieces for
   * the open conversation and for headless scheduled runs: the resource loader with its
   * extensions, skills filtered by the agent, model choice, tools, and bound extensions. It does
   * not touch the host's open conversation. `uiContext` wraps pi's UI context (live session only).
   */
  private async buildSession(
    sessionManager: SessionManager,
    preferredModel: ModelRef | null,
    scope: SessionScope,
    uiContext?: (base: ExtensionUIContext) => ExtensionUIContext,
  ): Promise<AgentSession> {
    const { paths, runtime, settings, skills, webSearch, memory } = this.requireServices();
    const cwd = sessionManager.getCwd();
    // Tools the delegate_task helper can use as well.
    const appTools = [
      currentDateTimeTool,
      createReadDocumentTool(cwd),
      createWebSearchTool(webSearch),
      createWebFetchTool(this.renderPage),
      createBrowserTool(this.browser, () => sessionManager.getSessionFile()),
      createComputerTool(this.computer, this.computerAppNames),
      ...createOfficeTools({
        workspaceDir: cwd,
        homeDir: join(paths.agentDir, "officecli"),
      }),
      ...createEmailTools({
        accounts: () => this.requireServices().emailConfig.accounts(),
        password: (name) => this.emailPassword(name),
        workspaceDir: cwd,
      }),
    ];
    const settingsManager = SettingsManager.inMemory({
      compaction: { enabled: true },
      retry: { enabled: true, maxRetries: 2 },
    });
    useAppClientMetadata();
    const resourceLoader = new DefaultResourceLoader({
      cwd,
      agentDir: paths.agentDir,
      settingsManager,
      // Only our own extensions run, and MCP servers come from <agentDir>/mcp.json (registered by
      // the agent extension). Skills come from two folders only: <agentDir>/skills (managed in
      // Settings) and the workspace's .agents/skills. Pi's own search (parent folders, the user's
      // ~/.agents/skills) is off. The installed folder is listed first, so a workspace skill never
      // replaces an installed one of the same name.
      noExtensions: true,
      noPromptTemplates: true,
      noThemes: true,
      noSkills: true,
      additionalSkillPaths: [skills.dir, workspaceSkillsDir(cwd)],
      extensionFactories: [
        { name: "approval-gate", factory: scope.approvalGate },
        // Two or more skills in one message: pi expands only one leading command.
        {
          name: "skill-chain",
          factory: skillChainExtension(() => resourceLoader.getSkills().skills),
        },
        { name: "pp-agent", factory: this.agentExtensionFor(scope, sessionManager) },
        createCodemodeExtension(),
        createToolSearchExtension(),
        // Pi's own mcp.json loading is off: the agent extension registers the agent's servers.
        createMcpExtension({
          loadConfig: () => ({ servers: [], errors: [] }),
          openUrl: (url) => openUrl(signInUrl(url)),
          ...(this.mcpAuth ? { credentials: this.mcpAuth.asPiStore() } : {}),
        }),
      ],
      // Read on every reload, so enabling or disabling a skill applies with `session.reload()`.
      skillsOverride: (base) => {
        const disabled = settings.get().disabledSkills;
        const allowed = scope.agent().skills;
        const plugins = this.pluginAccess(scope.agent().id, scope.workspace().id);
        // A folder's own skills load only once the person trusted that workspace for skills.
        const workspaceTrusted = this.skillsTrusted(cwd);
        return {
          skills: base.skills.filter(
            (skill) =>
              (workspaceTrusted || isInside(resolve(skills.dir), resolve(skill.filePath))) &&
              !disabled.includes(skill.name) &&
              // A plugin's skill follows where the plugin is used; the agent's list is the
              // filter over every other installed and workspace skill.
              (plugins.skill(skill.name) ?? (allowed === null || allowed.includes(skill.name))),
          ),
          diagnostics: base.diagnostics,
        };
      },
      systemPrompt: SYSTEM_PROMPT,
    });
    await resourceLoader.reload();

    const { session } = await createAgentSession({
      cwd,
      agentDir: paths.agentDir,
      modelRuntime: runtime,
      model: this.chooseModel(preferredModel, scope),
      // A saved conversation keeps its own level (pi restores it); a new one uses the last pick.
      thinkingLevel:
        sessionManager.buildSessionContext().messages.length > 0
          ? undefined
          : settings.get().thinkingLevel,
      tools: toolSelection(settings.get(), scope.agent().tools),
      customTools: [
        ...appTools,
        ...createMemoryTools({
          store: memory,
          isEnabled: () => this.memoryOn(scope.agent()),
          workspaceId: () => scope.workspace().id,
          onChanged: () => emit({ type: "settings_changed", scopes: ["memory"] }),
        }),
        createTodoTool(),
        ...(scope.goal ? [createGoalTool(scope.goal)] : []),
        ...(scope.research && scope.askUser
          ? createResearchTools(cwd, scope.research, scope.askUser, () =>
              this.helpersHaveWeb(scope) ? null : t("research.noHelperWeb"),
            )
          : []),
        ...(scope.askUser ? [createAskTool(scope.askUser)] : []),
        // Like ask_user, only where a person is present: a scheduled run cannot create tasks or edit skills.
        ...(scope.askUser ? [createScheduleTool(this.scheduleHost(scope, sessionManager))] : []),
        ...(scope.askUser ? [createSkillManageTool({ cwd })] : []),
        createSessionsTool({
          list: () => this.sessionRows(sessionManager.getSessionFile()),
          history: (id) => this.sessionHistory(id),
          currentId: () => {
            const file = sessionManager.getSessionFile();
            return file ? sessionRef(file) : null;
          },
          peers: () => (scope.visibility === "all" ? this.peerRows() : []),
          visibility: () => scope.visibility,
          locale: () => currentLanguage(),
        }),
        createDelegateTool({
          runtime,
          cwd,
          agentDir: paths.agentDir,
          customTools: appTools,
          allowedTools: () => helperTools(settings.get(), scope.agent().tools),
          agents: () =>
            settings.get().agents.map((agent) => ({
              name: agent.name,
              description: agent.description,
              prompt: agentPromptSection(agent),
              model: findAvailable(runtime, agent.model),
              tools: helperTools(settings.get(), agent.tools),
              skills: agent.skills,
              skillRule: this.pluginAccess(agent.id, scope.workspace().id).skill,
            })),
          pathRules: () => this.pathRules(),
          skillPaths: () =>
            this.skillsTrusted(cwd) ? [skills.dir, workspaceSkillsDir(cwd)] : [skills.dir],
          disabledSkills: () => settings.get().disabledSkills,
          trace: () => scope.trace?.(),
          // While a research run is active, every helper's full findings go to the run's notes.
          keepNotes: (helpers) => {
            const run = scope.research?.current();
            if (run?.status !== "active") return null;
            const paths = writeNotes(cwd, run, helpers);
            if (paths.some(Boolean)) scope.research?.markChanged();
            return paths;
          },
        }),
      ],
      resourceLoader,
      settingsManager,
      sessionManager,
    });
    // Emits session_start, which connects the MCP servers in the background. The UI context lets
    // Settings drive pi's `/mcp` command (status, reconnect, sign-in).
    await session.bindExtensions({
      ...(uiContext ? { uiContext: uiContext(session.extensionRunner.getUIContext()) } : {}),
      mode: "rpc",
      onError: (error) => emit({ type: "error", message: `${error.event}: ${error.error}` }),
    });
    this.applyActiveTools(session, scope);
    return session;
  }

  /** Starts the conversation of `sessionManager` (its cwd is the agent's workspace). */
  private async startSession(
    sessionManager: SessionManager,
    preferredModel: ModelRef | null = sessionManager.buildSessionContext().model,
  ): Promise<void> {
    const { mcpConfig } = this.requireServices();
    const restoredGoal = readGoal(sessionManager);
    const restoredResearch = readResearch(sessionManager);
    const state: ConversationState = {
      transcript: new Transcript(
        (message) => {
          if (this.open === conversation) emit({ type: "message", message });
        },
        (append) => {
          if (this.open === conversation) emit(append);
        },
      ),
      approvals: new Map(),
      computerApps: new Set(),
      yolo: false,
      goal: restoredGoal,
      goalSaved: JSON.stringify(goalEntry(restoredGoal)),
      research: restoredResearch,
      researchSaved: JSON.stringify(researchEntry(restoredResearch)),
      queued: [],
      interrupted: false,
      toolCalls: 0,
      todoReminded: false,
      skillsBefore: Promise.resolve(""),
      questions: new Map(),
      mcpServers: new McpRegistrations(mcpConfig, (name) =>
        this.usesServer(this.agentOf(state), this.workspaceOf(state).id, name),
      ),
      running: false,
      pendingTitle: null,
      memoryTimer: null,
      pendingMemoryCursor: null,
      memoryPass: true,
      agentId: this.agentId,
      workspaceId: this.workspaceId,
      // Every conversation reports its own: a background run keeps its trace for when it is opened.
      trace: new RunTracer((spans) =>
        emit({ type: "run_trace", session: conversation.session.sessionFile ?? "", spans }),
      ),
    };
    const session = await this.buildSession(
      sessionManager,
      preferredModel,
      this.liveScope(state),
      (base) => this.mcp.uiContext(base),
    );
    const conversation: Conversation = Object.assign(state, {
      session,
      unsubscribe: session.subscribe((event) => this.onSessionEvent(conversation, event)),
    });
    this.open = conversation;
    // The new session already reflects every setting.
    this.pending = { ...NO_CHANGES };
    this.refreshStatus();
    this.watchMcp(conversation);
  }

  /**
   * Closes the open conversation. A conversation that continues elsewhere (`keepFiles`) keeps its
   * attached files.
   */
  private disposeSession(keepFiles = false): void {
    const conversation = this.open;
    this.open = null;
    if (conversation) this.release(conversation, keepFiles);
  }

  /** Lets go of a conversation's session. */
  private release(conversation: Conversation, keepFiles = false): void {
    // Cancels a goal or research turn that was about to start.
    conversation.goal = null;
    conversation.research = null;
    clearTimeout(conversation.memoryTimer ?? undefined);
    conversation.memoryTimer = null;
    conversation.unsubscribe();
    conversation.trace.endRun("stopped");
    conversation.trace.dispose();
    conversation.mcpServers.detach();
    conversation.session.dispose();
    // A temporary conversation leaves nothing behind, the files it was given included.
    if (!keepFiles) {
      for (const file of this.attachedCopies.get(conversation) ?? []) rmSync(file, { force: true });
      this.attachedCopies.delete(conversation);
    }
  }

  /**
   * Copies attached files of a temporary conversation from `oldCwd` into `newCwd`, keeping each
   * file's path relative to its workspace so the `<attached_files>` references in carried entries
   * (not rewritten here) still resolve. Returns the new paths; the originals are the caller's to
   * remove. A path already taken in `newCwd`, or a copy that fails, stops the move with nothing
   * copied left behind: the transcript names those files, so none may be dropped silently. A file
   * already gone from `oldCwd` is skipped, as nothing could have read it there either.
   */
  private async moveCopies(files: string[], oldCwd: string, newCwd: string): Promise<string[]> {
    const targets = files.map((file) => ({ file, target: join(newCwd, relative(oldCwd, file)) }));
    for (const { file, target } of targets) {
      if (!existsSync(file)) continue;
      if (existsSync(target))
        throw new Error(t("conversations.attachmentExists", { path: target }));
    }
    const moved: string[] = [];
    try {
      for (const { file, target } of targets) {
        if (!existsSync(file)) continue;
        await mkdir(dirname(target), { recursive: true });
        // Exclusive: never replaces a file that appeared since the check above.
        await copyFile(file, target, constants.COPYFILE_EXCL);
        moved.push(target);
      }
    } catch (error) {
      for (const copy of moved) rmSync(copy, { force: true });
      throw error;
    }
    return moved;
  }

  private onSessionEvent(conversation: Conversation, event: AgentSessionEvent): void {
    const { transcript } = conversation;
    const inWindow = this.open === conversation;
    switch (event.type) {
      case "compaction_end":
        if (event.result && !event.aborted) transcript.addCompaction();
        break;
      case "agent_start":
        conversation.running = true;
        conversation.toolCalls = 0;
        conversation.skillsBefore = this.skillsFingerprintOf(conversation);
        conversation.trace.startRun("", {
          name: this.agentOf(conversation).name,
          ...(conversation.session.model
            ? { model: `${conversation.session.model.provider}/${conversation.session.model.id}` }
            : {}),
        });
        if (inWindow) this.refreshStatus();
        emit({ type: "sessions_changed" });
        this.emitActivity();
        break;
      case "agent_settled":
        conversation.running = false;
        // An interrupted run leaves its queue for the next one.
        const waiting = this.waitingQueued(conversation);
        conversation.queued = waiting ? [...waiting.steer, ...waiting.followUp] : [];
        conversation.trace.endRun();
        transcript.setEntryIds(chatEntryIds(conversation.session.sessionManager));
        transcript.flush();
        this.writePendingTitle(conversation);
        this.writePendingMemoryCursor(conversation);
        if (inWindow) {
          // Read what the title pass needs now: `applyPending` may rebuild the session.
          const passes = this.preparePasses(conversation, false);
          this.scheduleMemory(conversation);
          this.refreshStatus();
          void this.applyPending();
          void this.reloadCreatedSkills(conversation);
          this.launchPasses(passes);
        } else {
          // Nobody is looking at it: close it now. Opening it later builds a session from
          // the saved file with the settings of the time.
          setImmediate(() => this.finishBackground(conversation));
        }
        this.afterGoalTurn(conversation);
        this.afterResearchTurn(conversation);
        this.afterTodoTurn(conversation);
        conversation.interrupted = false;
        emit({ type: "sessions_changed" });
        this.emitActivity();
        break;
      case "message_start":
        if (event.message.role === "user") {
          transcript.addUser(event.message);
          conversation.trace.nameRun(messageText(event.message));
          this.titleFromFirstMessage(conversation, event.message);
          // A goal that was waiting for the person is running again: tell the banner.
          if (inWindow && conversation.goal)
            emit({ type: "snapshot", snapshot: this.settingsSnapshot() });
        } else if (event.message.role === "assistant") transcript.startAssistant();
        break;
      case "message_update":
        if (event.message.role === "assistant") transcript.updateAssistant(event.message, false);
        break;
      case "message_end":
        if (event.message.role === "assistant") {
          transcript.updateAssistant(event.message, true);
          const { stopReason } = event.message;
          conversation.trace.endStep(event.message);
          conversation.trace.noteOutcome(
            stopReason === "aborted" ? "stopped" : stopReason === "error" ? "error" : "done",
          );
        }
        if (inWindow) emit({ type: "context", context: this.contextUsage() });
        break;
      case "turn_start":
        conversation.trace.startStep();
        break;
      case "queue_update":
        if (inWindow) emit({ type: "queue", queue: queuedMessages(conversation.session) });
        break;
      case "tool_execution_start":
        transcript.setToolStatus(event.toolCallId, "running");
        conversation.trace.startTool(event.toolCallId, event.toolName, event.args);
        break;
      case "tool_execution_update": {
        // delegate_task reports the sub agents' status while they work; the final summaries replace it.
        if (event.toolName !== DELEGATE_TOOL) break;
        const details: unknown = event.partialResult?.details;
        const helpers =
          typeof details === "object" && details !== null && "helpers" in details
            ? details.helpers
            : undefined;
        if (Array.isArray(helpers)) transcript.setToolHelpers(event.toolCallId, helpers);
        break;
      }
      case "tool_execution_end": {
        conversation.toolCalls += 1;
        const content: unknown = event.result?.content;
        conversation.trace.endTool(event.toolCallId, content, event.isError);
        transcript.finishTool(
          event.toolCallId,
          Array.isArray(content) ? content : [],
          event.isError,
        );
        if (conversation.research)
          this.noteOpenedPages(this.liveScope(conversation).research, event);
        break;
      }
    }
  }

  /** A background conversation settled, unless it was opened or started anew in between. */
  private finishBackground(conversation: Conversation): void {
    const file = conversation.session.sessionFile;
    if (!file || this.background.get(file) !== conversation || conversation.running) return;
    this.background.delete(file);
    // Read what the memory and title passes need before `release` disposes the session.
    const passes = this.preparePasses(conversation, true);
    this.release(conversation);
    this.emitActivity();
    this.launchPasses(passes);
  }

  /**
   * Gathers the inputs of the title pass and, with `memory`, the memory pass while the
   * conversation's session is still alive. A window conversation's memory pass waits until it has
   * been idle (`scheduleMemory`) or is left (`leaveOpen`); a background one runs as it settles.
   */
  private preparePasses(conversation: Conversation, memory: boolean): SettledPasses | null {
    const file = conversation.session.sessionFile;
    if (!file) return null;
    return {
      file,
      memory: memory ? this.prepareMemoryExtraction(conversation, file) : null,
      title: this.prepareSessionTitle(conversation, file),
    };
  }

  /**
   * (Re)starts the idle timer of the open conversation's memory pass: every settled turn pushes it
   * back, so a pass reads a whole stretch of conversation instead of every single turn.
   */
  private scheduleMemory(conversation: Conversation): void {
    clearTimeout(conversation.memoryTimer ?? undefined);
    conversation.memoryTimer = null;
    if (!this.memoryOn(this.agentOf(conversation))) return;
    conversation.memoryTimer = setTimeout(() => {
      conversation.memoryTimer = null;
      const file = conversation.session.sessionFile;
      if (!file || conversation.running) return;
      const pass = this.prepareMemoryExtraction(conversation, file);
      if (pass) this.launchMemory(pass);
    }, memoryIdleMs());
    conversation.memoryTimer.unref();
  }

  /**
   * Starts the memory and title passes after a conversation settles, watched or not. Both are
   * best-effort: `.catch` keeps a failure from becoming an unhandled rejection, which would
   * otherwise crash the process.
   */
  private launchPasses(passes: SettledPasses | null): void {
    if (!passes) return;
    if (passes.memory) this.launchMemory(passes.memory);
    if (passes.title) this.launchTitle(passes.file, passes.title);
  }

  private launchMemory(pass: MemoryPass): void {
    const key = `memory:${pass.file}`;
    this.passesInFlight.add(key);
    this.runMemoryExtraction(pass)
      .catch((error: unknown) => console.error("Background memory extraction failed.", error))
      .finally(() => this.passesInFlight.delete(key));
  }

  /** Whether a background memory or title pass is still running (what `passesInFlight` tracks). */
  hasBackgroundPasses(): boolean {
    return this.passesInFlight.size > 0;
  }

  private launchTitle(file: string, pass: TitlePass): void {
    const key = `title:${file}`;
    this.passesInFlight.add(key);
    this.runSessionTitle(file, pass)
      .catch((error: unknown) => console.error("Background auto-titling failed.", error))
      .finally(() => this.passesInFlight.delete(key));
  }

  /**
   * Titles a new conversation from its first message, as soon as it is sent, so the sidebar does
   * not show the raw message until the reply is done. A first message too short to title is left
   * to the pass after the reply, which sees the whole turn.
   */
  private titleFromFirstMessage(conversation: Conversation, message: AgentMessage): void {
    const file = conversation.session.sessionFile;
    if (!file) return;
    if (conversation.session.messages.some((m) => m.role === "user" && m !== message)) return;
    const pass = this.prepareSessionTitle(conversation, file, [message]);
    if (pass) this.launchTitle(file, pass);
  }

  /**
   * Whether the background memory pass may read a session at all: never a chat's or a scheduled
   * run's session (marked at creation, wherever it is reopened), and — for files from before the
   * mark — never one the chat or task record still points at.
   */
  private memoryReadable(manager: SessionManager, file: string): boolean {
    if (isRunSession(manager)) return false;
    const { settings, chatSessions } = this.requireServices();
    if (chatSessions.entries().some(([, path]) => path === file)) return false;
    return !settings.get().scheduledTasks.some((task) => task.lastRun?.sessionPath === file);
  }

  /**
   * What `runMemoryExtraction` needs, gathered while the conversation's session is still alive;
   * null when there is nothing to do (memory off for its agent, a pass already running, or no
   * new messages since the last pass recorded on the branch).
   */
  private prepareMemoryExtraction(conversation: Conversation, file: string): MemoryPass | null {
    if (this.disposed) return null;
    const manager = conversation.session.sessionManager;
    if (!conversation.memoryPass || !this.memoryReadable(manager, file)) return null;
    if (!this.memoryOn(this.agentOf(conversation))) return null;
    if (this.passesInFlight.has(`memory:${file}`)) return null;
    const unread = unreadMessages(manager);
    if (!unread) return null;
    const model = this.chooseFastModel(conversation);
    if (!model) return null;
    const workspaceId = this.workspaceOf(conversation).id;
    const agentId = this.agentOf(conversation).id;
    const off = this.memoryOff;
    const agentOff = this.agentMemoryOff.get(agentId) ?? 0;
    let dropped = false;
    return {
      file,
      lastEntryId: unread.lastEntryId,
      messages: unread.messages,
      cwd: manager.getCwd(),
      model,
      workspaceId,
      personal: workspaceId === DEFAULT_WORKSPACE_ID,
      // Latched: once a pass learns it must not apply — its conversation deleted, Memory switched
      // off (globally or for its agent), or shutdown — it stays cancelled even if the switches
      // come back while the model is answering.
      cancelled: () =>
        (dropped ||=
          this.disposed ||
          this.memoryOff !== off ||
          (this.agentMemoryOff.get(agentId) ?? 0) !== agentOff ||
          !conversation.memoryPass ||
          !this.memoryOn(this.agentOf(conversation))),
    };
  }

  /**
   * Hands the gathered messages to the one-shot extraction call (`memory-extraction.ts`), which
   * changes the notes, then announces the changes (with an id `undo_memory_pass` takes) and
   * records how far it read on the conversation's branch. The cursor only moves once the call
   * succeeds, so a failure leaves these messages for the next pass.
   */
  private async runMemoryExtraction(pass: MemoryPass): Promise<void> {
    const { runtime, memory, paths } = this.requireServices();
    const changes = await extractMemory(pass.messages, {
      runtime,
      cwd: pass.cwd,
      agentDir: paths.agentDir,
      model: pass.model,
      store: memory,
      workspaceId: pass.workspaceId,
      personal: pass.personal,
      cancelled: pass.cancelled,
    });
    if (!changes) return;
    this.recordMemoryCursor(pass.file, pass.lastEntryId);
    if (changes.length === 0) return;
    const passId = randomUUID();
    this.memoryPasses.set(passId, changes);
    setTimeout(() => this.memoryPasses.delete(passId), MEMORY_UNDO_MS).unref();
    emit({ type: "settings_changed", scopes: ["memory"] });
    emit({ type: "memory_auto_saved", passId, changes });
  }

  /**
   * Writes the memory cursor to the conversation's branch: through its live session when it is
   * open (after the turn when one is running, like a title), else straight to the file, unless the
   * conversation was deleted while the pass ran.
   */
  private recordMemoryCursor(file: string, lastEntryId: string): void {
    const live = this.conversations().find((entry) => entry.session.sessionFile === file);
    try {
      if (live?.running) live.pendingMemoryCursor = lastEntryId;
      else if (live)
        live.session.sessionManager.appendCustomEntry(MEMORY_ENTRY_TYPE, { lastEntryId });
      else if (existsSync(file))
        SessionManager.open(file, this.requireServices().paths.sessionDir).appendCustomEntry(
          MEMORY_ENTRY_TYPE,
          { lastEntryId },
        );
    } catch (error) {
      console.error("Could not record how far the memory pass read.", error);
    }
  }

  /** Writes the memory cursor a pass recorded during a turn, now that the turn has settled. */
  private writePendingMemoryCursor(conversation: Conversation): void {
    const lastEntryId = conversation.pendingMemoryCursor;
    conversation.pendingMemoryCursor = null;
    if (!lastEntryId) return;
    try {
      conversation.session.sessionManager.appendCustomEntry(MEMORY_ENTRY_TYPE, { lastEntryId });
    } catch (error) {
      console.error("Could not record how far the memory pass read.", error);
    }
  }

  /**
   * Model of the background calls of `conversation`: the fast model of Settings when usable, else
   * the cheapest priced model of the conversation's provider, else the conversation's own model.
   */
  private chooseFastModel(conversation: Conversation): Model<Api> | undefined {
    const { runtime, settings } = this.requireServices();
    const main = conversation.session.model ?? this.chooseModel(this.agentOf(conversation).model);
    return (
      findAvailable(runtime, settings.get().fastModel) ??
      (main && cheapestModel(runtime, main)) ??
      main
    );
  }

  /**
   * What `runSessionTitle` needs, gathered while the conversation's session is still alive; null
   * when the conversation already has a name (typed by the person, or given one at creation) or no
   * model is available.
   */
  private prepareSessionTitle(
    conversation: Conversation,
    file: string,
    messages: AgentMessage[] = conversation.session.messages.slice(),
  ): TitlePass | null {
    if (conversation.session.sessionName?.trim() || conversation.pendingTitle) return null;
    if (this.passesInFlight.has(`title:${file}`)) return null;
    const model = this.chooseFastModel(conversation);
    if (!model) return null;
    return {
      messages,
      cwd: conversation.session.sessionManager.getCwd(),
      model,
    };
  }

  /**
   * Proposes a title for a conversation that has none yet (`session-title.ts`) and writes it to
   * the session file or, when it is open again, through the live session.
   * Best-effort: a failure here never surfaces to the person, and the conversation just keeps its
   * default (first-message) title.
   */
  private async runSessionTitle(file: string, pass: TitlePass): Promise<void> {
    const { runtime, paths } = this.requireServices();
    const title = await proposeSessionTitle(pass.messages, {
      runtime,
      cwd: pass.cwd,
      agentDir: paths.agentDir,
      model: pass.model,
    });
    if (!title) return;
    // The conversation may have been reopened (live again, its own session object) while the
    // call was running: write through it so its in-memory `sessionName` picks up the title too,
    // instead of only the file a fresh read of it would see.
    const live = this.conversations().find((entry) => entry.session.sessionFile === file);
    if (live) {
      if (live.session.sessionName?.trim() || live.pendingTitle) return;
      if (live.running) live.pendingTitle = title;
      else live.session.setSessionName(title);
    } else {
      // Nothing named it while the call was running (a rename, or the person naming it).
      const manager = SessionManager.open(file, paths.sessionDir);
      if (manager.getSessionName()?.trim()) return;
      manager.appendSessionInfo(title);
    }
    emit({ type: "sessions_changed" });
  }

  /**
   * Writes the title proposed during a turn to the session, now that the turn has settled. A
   * failed write is only logged: settling must go on, and the title is not worth a retry.
   */
  private writePendingTitle(conversation: Conversation): void {
    const { pendingTitle } = conversation;
    conversation.pendingTitle = null;
    if (!pendingTitle || conversation.session.sessionName?.trim()) return;
    try {
      conversation.session.setSessionName(pendingTitle);
    } catch (error) {
      console.error("Could not save the auto-generated title.", error);
    }
  }

  private refreshStatus(): void {
    if (this.running) this.setStatus("running");
    else this.setStatus(this.currentModel() ? "idle" : "unconfigured");
  }

  private setStatus(status: AgentStatus): void {
    if (this.status === status) return;
    this.status = status;
    emit({ type: "status", status });
  }

  // -------------------------------------------------------------------------------------------
  // Approvals
  // -------------------------------------------------------------------------------------------

  /**
   * Extension that applies tool policies for `agent` and settles tools that need approval through
   * `ask`: the open conversation asks the person, a chat asks its owner, a scheduled run (nobody
   * there) denies.
   * - `computerApps` (the window's conversations only) holds the apps the person allowed for the
   *   conversation; without it the computer tool is blocked.
   * - `yolo` (the window's conversations only) reports the conversation's own yolo switch; it runs
   *   every allowed tool without asking, on top of Settings › Advanced › Tools, and auto-allows a computer
   *   app's first use in the conversation too (an app that is protected or blocked still refuses).
   * - `chatAccess` (chats only): a chat other people may talk in ignores yolo mode and asks the
   *   owner before every tool that reaches beyond the chat (`callRule`).
   * File reads are rated by where they reach: the app's own folder and `~/.ssh` are refused, a
   * path outside the workspace asks unless yolo mode is on.
   */
  private gateFor(options: {
    agent: () => AgentProfile;
    ask: (request: ApprovalRequest) => Promise<boolean>;
    declinedReason?: string;
    computerApps?: Set<string>;
    yolo?: () => boolean;
    chatAccess?: () => ChatAccess;
    /** The chat this gate asks in, so an approval can say what a default means there. */
    chatKey?: string;
  }): ExtensionFactory {
    const { agent, ask, computerApps, yolo, chatAccess, chatKey } = options;
    const declinedReason = options.declinedReason ?? "The user declined this action.";
    return (pi) => {
      pi.on("tool_call", async (event, ctx) => {
        const info = pi.getAllTools().find((tool) => tool.name === event.toolName);
        const computer = event.toolName === COMPUTER_TOOL;
        const tier = computer
          ? computerActionTier(event.input.action)
          : event.toolName === BROWSER_TOOL
            ? browserActionTier(event.input.action)
            : event.toolName === SKILL_MANAGE_TOOL
              ? skillManageActionTier(event.input.action)
              : toolTier(
                  event.toolName,
                  info?.annotations,
                  (server) => this.services?.mcpConfig.trustedServers().has(server) ?? false,
                );
        const saved = this.services?.settings.get();
        if (!saved) return { block: true, reason: "The app is still starting." };
        const active = saved.yoloMode || yolo?.() === true;
        const settings = active ? { ...saved, yoloMode: true } : saved;
        const reach = await pathAccess(event.toolName, event.input, ctx.cwd, this.pathRules());
        // Tools that are off stay registered (codemode can reach any registered tool), so the gate
        // blocks them too.
        const rule = callRule(event.toolName, tier, settings, {
          path: reach,
          ...(chatAccess ? { chat: chatAccess() } : {}),
        });
        if (rule.effective === "off") return { block: true, reason: rule.reason };
        const profile = agent();
        if (!agentAllowsTool(profile.tools, event.toolName))
          return { block: true, reason: `${event.toolName} is not available to ${profile.name}.` };
        let app: ComputerApp | undefined;
        if (computer) {
          if (!computerApps) return { block: true, reason: t("computerApps.windowOnly") };
          const access = computerAppAccess(
            event.input.app,
            settings.computerApps,
            computerApps,
            (id) => this.computerAppNames.get(id),
          );
          if (access.kind === "refused") return { block: true, reason: access.reason };
          if (access.kind === "ask") {
            if (active) computerApps.add(access.app.id);
            else app = access.app;
          }
        }
        if (rule.effective === "allow" && !app) return undefined;
        const described = describeToolCall(
          event.toolName,
          this.approvalInput(event.toolName, event.input, chatKey),
        );
        const approved = await ask({
          requestId: randomUUID(),
          toolCallId: event.toolCallId,
          anchorToolCallId: event.parentToolCallId ?? event.toolCallId,
          toolName: event.toolName,
          tier,
          ...described,
          ...(reach?.access === "outside"
            ? { title: t("approvals.readOutside", { path: reach.path }) }
            : {}),
          ...(app ? { app } : {}),
        });
        if (!approved) return { block: true, reason: declinedReason };
        // The person may have blocked the app while the card waited; that wins over the approval.
        if (computer) {
          const again = computerAppAccess(
            event.input.app,
            this.services?.settings.get().computerApps ?? settings.computerApps,
            computerApps ?? new Set(),
            (id) => this.computerAppNames.get(id),
          );
          if (again.kind === "refused") return { block: true, reason: again.reason };
        }
        return undefined;
      });
    };
  }

  /** Folder of the workspace whose files a phone reads; the open conversation's when no id. */
  private filesRoot(workspaceId: string | undefined): string {
    const services = this.services;
    if (!services) throw new Error(t("panel.notWorkspace"));
    const workspace = workspaceId ? this.requireWorkspace(workspaceId) : this.currentWorkspace();
    return workspaceFolder(workspace, services.paths.workspaceDir);
  }

  /**
   * Folders file tools read freely besides the workspace (the installed skills, which the model
   * opens to follow them) and the ones they never read: the app's data folder and `~/.ssh`.
   */
  private pathRules(): PathRules {
    const services = this.services;
    if (!services) return { trusted: [], denied: [] };
    return {
      // A plugin's skills read the files kept with the plugin (`${CLAUDE_PLUGIN_ROOT}`).
      trusted: [services.skills.dir, join(services.paths.agentDir, "plugins")],
      denied: deniedFolders(dirname(services.paths.settingsFile)),
    };
  }

  /**
   * Whether the skills of the workspace folder `cwd` load: the app's own workspace folder always
   * does, any other unless the person turned them off for it.
   */
  private skillsTrusted(cwd: string): boolean {
    const services = this.services;
    if (services && resolve(cwd) === resolve(services.paths.workspaceDir)) return true;
    return !(services?.settings.get().untrustedSkillFolders ?? []).includes(resolve(cwd));
  }

  /** Fingerprint of the installed skills and the conversation's workspace skills. */
  private skillsFingerprintOf(conversation: Conversation): Promise<string> {
    const { skills } = this.requireServices();
    return skillsFingerprint([
      skills.dir,
      workspaceSkillsDir(conversation.session.sessionManager.getCwd()),
    ]).catch(() => "");
  }

  /** A run that added or rewrote a skill (a skill the agent just created): load it for the next message. */
  private async reloadCreatedSkills(conversation: Conversation): Promise<void> {
    const [before, after] = await Promise.all([
      conversation.skillsBefore,
      this.skillsFingerprintOf(conversation),
    ]);
    if (before !== after && this.open === conversation) this.changed(["skills"], { reload: true });
  }

  /** What the approval card describes: a note to forget is shown by its text, not its id. */
  private approvalInput(
    toolName: string,
    input: Record<string, unknown>,
    chatKey?: string,
  ): Record<string, unknown> {
    // A task made in a chat without `deliver` answers in that chat (see `scheduleHost`); the
    // approval names that destination instead of the tool's general default.
    if (
      toolName === SCHEDULE_TOOL &&
      chatKey &&
      input.action === "create" &&
      typeof input.deliver !== "string" &&
      input.target !== "current"
    )
      return { ...input, deliver: `peer:${chatKey}` };
    if (toolName === COMPUTER_TOOL && typeof input.app === "string") {
      const appName = this.computerAppNames.get(input.app.trim());
      return appName ? { ...input, appName } : input;
    }
    if (toolName !== MEMORY_FORGET_TOOL || typeof input.id !== "string") return input;
    const note = this.services?.memory.find(input.id.trim());
    return note ? { ...input, text: note.text } : input;
  }

  /**
   * Whether `delegate_task` helpers of this scope can search and read the web: both tools run
   * without asking under the settings and the scope's agent allows them.
   */
  private helpersHaveWeb(scope: SessionScope): boolean {
    const settings = this.services?.settings.get();
    if (!settings) return true;
    const tools = helperTools(settings, scope.agent().tools);
    return tools.includes(WEB_SEARCH_TOOL) && tools.includes(WEB_FETCH_TOOL);
  }

  /**
   * Extension of a session's agent: connects its MCP servers and adds its rules to the system
   * prompt (read on every prompt, so edits apply from the next message). A scope with a
   * `systemNote` (headless run) adds it as well.
   */
  private agentExtensionFor(scope: SessionScope, sessionManager: SessionManager): ExtensionFactory {
    return (pi) => {
      scope.mcpServers.attach(pi);
      // The memory profile is taken at the first turn and kept for the session's life, so a note
      // saved meanwhile (by a tool or the background pass) does not change the prompt and drop its
      // cache; it shows from the next session on. A workspace change takes it afresh.
      let profile: { workspaceId: string; shared: boolean; text: string } | null = null;
      // Old tool output and older screenshots are replaced by a note in what the model reads; the
      // chat keeps showing them.
      const pruneContext = createContextPruner();
      pi.on("context", (event) => ({ messages: pruneContext(event.messages) }));
      pi.on("before_agent_start", (event) => {
        const { sections } = event.systemPromptOptions;
        const agentSection = agentPromptSection(scope.agent());
        if (agentSection) sections.agent = agentSection;
        else delete sections.agent;
        if (scope.systemNote) sections[scope.systemNote.section] = scope.systemNote.text;
        const file = sessionManager.getSessionFile();
        sections.where = sessionContextSection({
          now: new Date(),
          timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
          sessionId: file ? sessionRef(file) : null,
          kind: scope.surface.kind,
          surface: scope.surface.label,
          home: scope.visibility === "all" ? (this.homePeer()?.label ?? null) : null,
          sessionsTool: pi.getActiveTools().includes(SESSIONS_TOOL),
        });
        const memory = this.services?.memory;
        const workspaceId = scope.workspace().id;
        // A chat other people talk in gets only the workspace's own notes, never the owner's
        // notes that every workspace shares.
        const shared = scope.chatAccess !== undefined && scope.chatAccess() !== "owner";
        if (memory && this.memoryOn(scope.agent())) {
          if (profile?.workspaceId !== workspaceId || profile.shared !== shared) {
            const global = new Set(memory.entriesFor(null).map((entry) => entry.id));
            const entries = memory
              .entriesFor(workspaceId)
              .filter((entry) => !shared || !global.has(entry.id));
            profile = { workspaceId, shared, text: memorySection(entries) };
          }
          sections.memory = profile.text;
        } else delete sections.memory;
        const planning = planningSection(pi.getActiveTools());
        if (planning) sections.planning = planning;
        else delete sections.planning;
        const ask = askSection(pi.getActiveTools());
        if (ask) sections.ask = ask;
        else delete sections.ask;
        const goal = goalSection(scope.goal?.current() ?? null);
        if (goal) sections.goal = goal;
        else delete sections.goal;
        const research = researchSection(scope.research?.current() ?? null, {
          helperWeb: this.helpersHaveWeb(scope),
        });
        if (research) sections.research = research;
        else delete sections.research;
        const visual = visualSection(scope.surface.kind);
        if (visual) sections.visual = visual;
        else delete sections.visual;
      });
    };
  }

  /** Asks the person before a tool of `conversation` that needs approval; shown when it is open. */
  private requestApproval(
    conversation: ConversationState,
    request: ApprovalRequest,
  ): Promise<boolean> {
    conversation.transcript.setToolStatus(request.toolCallId, "awaiting-approval");
    conversation.trace.setToolStatus(request.toolCallId, "waiting");
    const { promise, resolve } = Promise.withResolvers<boolean>();
    conversation.approvals.set(request.requestId, { request, resolve });
    if (conversation === this.open) emit({ type: "approval_requested", request });
    this.emitActivity();
    return promise;
  }

  /** The conversation that waits on a request; the person answers the ones in the window. */
  private waitingOn(requestId: string, kind: "approvals" | "questions"): Conversation | undefined {
    return this.conversations().find((conversation) => conversation[kind].has(requestId));
  }

  private resolveApproval(
    requestId: string,
    approved: boolean,
    remember?: ComputerAppRemember,
  ): void {
    const conversation = this.waitingOn(requestId, "approvals");
    const entry = conversation?.approvals.get(requestId);
    if (!conversation || !entry) return;
    conversation.approvals.delete(requestId);
    const { app } = entry.request;
    // An app blocked while the card waited stays blocked: "Always" must not take it off that list.
    // The approval gate then refuses the call.
    const blocked =
      app !== undefined &&
      (this.services?.settings.get().computerApps.blocked.some((other) => other.id === app.id) ??
        false);
    if (approved && app && !blocked) {
      const failed = rememberApproval(app, remember, conversation.computerApps, (always) =>
        this.setComputerAppAccess(always, "allowed"),
      );
      if (failed)
        emit({
          type: "error",
          message: t("computerApps.saveFailed", { name: app.name, error: failed.message }),
        });
    }
    conversation.transcript.setToolStatus(
      entry.request.toolCallId,
      approved ? "running" : "denied",
    );
    conversation.trace.setToolStatus(entry.request.toolCallId, approved ? "running" : "denied");
    if (conversation === this.open) emit({ type: "approval_resolved", requestId });
    this.emitActivity();
    entry.resolve(approved);
  }

  private denyAllApprovals(conversation: ConversationState | null = this.open): void {
    for (const requestId of [...(conversation?.approvals.keys() ?? [])])
      this.resolveApproval(requestId, false);
  }

  // -------------------------------------------------------------------------------------------
  // Questions (ask_user)
  // -------------------------------------------------------------------------------------------

  /**
   * Puts the questions to the person; shown when `conversation` is open. Resolves with the
   * answers, or null if skipped.
   */
  private requestQuestion(
    conversation: ConversationState,
    call: { toolCallId: string; questions: Question[]; plan?: string },
    signal?: AbortSignal,
  ): Promise<QuestionAnswer[] | null> {
    if (signal?.aborted) return Promise.resolve(null);
    const request: QuestionRequest = {
      requestId: randomUUID(),
      toolCallId: call.toolCallId,
      questions: call.questions,
      ...(call.plan ? { plan: call.plan } : {}),
    };
    conversation.transcript.setToolStatus(request.toolCallId, "awaiting-answer");
    conversation.trace.setToolStatus(request.toolCallId, "waiting");
    const { promise, resolve } = Promise.withResolvers<QuestionAnswer[] | null>();
    const onAbort = () => this.resolveQuestion(request.requestId, null);
    signal?.addEventListener("abort", onAbort, { once: true });
    conversation.questions.set(request.requestId, {
      request,
      resolve: (answers) => {
        signal?.removeEventListener("abort", onAbort);
        resolve(answers);
      },
    });
    if (conversation === this.open) emit({ type: "question_requested", request });
    this.emitActivity();
    return promise;
  }

  /**
   * Settles a question. Answers that do not fit the questions are refused (the command fails and
   * the card stays open); `null` skips them.
   */
  private resolveQuestion(requestId: string, answers: QuestionAnswer[] | null): void {
    const conversation = this.waitingOn(requestId, "questions");
    const entry = conversation?.questions.get(requestId);
    if (!conversation || !entry) return;
    const checked = answers === null ? null : checkAnswers(entry.request.questions, answers);
    conversation.questions.delete(requestId);
    // A skipped question is final, as a denied approval: the error the tool ends with must not replace it.
    conversation.transcript.setToolStatus(entry.request.toolCallId, checked ? "running" : "denied");
    conversation.trace.setToolStatus(entry.request.toolCallId, checked ? "running" : "denied");
    if (conversation === this.open) emit({ type: "question_resolved", requestId });
    this.emitActivity();
    entry.resolve(checked);
  }

  private skipAllQuestions(conversation: ConversationState | null = this.open): void {
    for (const requestId of [...(conversation?.questions.keys() ?? [])])
      this.resolveQuestion(requestId, null);
  }

  // -------------------------------------------------------------------------------------------
  // Live settings
  // -------------------------------------------------------------------------------------------

  /** Tells the renderer what changed and applies it to the conversation (after the run, if any). */
  private changed(scopes: SettingsScope[], apply: Partial<PendingChanges>): void {
    if (scopes.length > 0) emit({ type: "settings_changed", scopes });
    for (const key of Object.keys(this.pending) as (keyof PendingChanges)[])
      this.pending[key] ||= apply[key] === true;
    if (!this.running) void this.applyPending();
  }

  private applyPending(): Promise<void> {
    this.applying = this.applying.then(async () => {
      const session = this.session;
      if (this.running || !session) return;
      const changes = this.pending;
      if (!Object.values(changes).some(Boolean)) return;
      this.pending = { ...NO_CHANGES };
      try {
        let current = session;
        const moved =
          changes.workspace &&
          this.workspaceFor(this.currentWorkspace()) !== session.sessionManager.getCwd();
        if (moved) {
          // The new session reflects every setting already.
          current = await this.moveToWorkspace(session);
        } else {
          // A reload loads the extensions again, which registers the MCP servers anew.
          if (changes.reload) await session.reload();
          else if (changes.mcp) this.mcpServers.sync();
          if (this.session !== session) return;
          if (changes.reload || changes.tools) this.applyActiveTools(session);
          if (changes.reload || changes.mcp) this.watchMcp(this.requireOpen());
        }
        if (changes.model) await this.ensureModel(current);
        if (changes.agentModel) await this.useAgentModel(current);
        this.refreshStatus();
        emit({ type: "snapshot", snapshot: this.snapshot() });
        // MCP servers (re)connected, so their state is refetched along with the tools.
        if (moved || changes.reload || changes.mcp)
          emit({ type: "settings_changed", scopes: ["tools", "mcp"] });
        else if (changes.tools) emit({ type: "settings_changed", scopes: ["tools"] });
      } catch (error) {
        emit({
          type: "error",
          message: t("app.settingsNotApplied", { error: errorMessage(error) }),
        });
      }
    });
    return this.applying;
  }

  /**
   * Reopens the conversation in its agent's workspace, keeping the transcript and model. A
   * conversation that has not been saved yet (no reply so far) starts over in the new folder; a
   * temporary one carries its entries over, since it has no file to reopen.
   */
  private async moveToWorkspace(session: AgentSession): Promise<AgentSession> {
    const { paths } = this.requireServices();
    const cwd = this.workspaceFor(this.currentWorkspace());
    const file = session.sessionFile;
    const temporary = !session.sessionManager.isPersisted();
    const entries = temporary ? session.sessionManager.getEntries() : [];
    const oldCwd = session.sessionManager.getCwd();
    const oldCopies = this.open ? (this.attachedCopies.get(this.open) ?? []) : [];
    const model = session.model
      ? { provider: session.model.provider, modelId: session.model.id }
      : null;
    // Copied before anything is closed, so a clash or a failed copy leaves the conversation as is.
    const sameFolder = oldCwd === cwd;
    const carriedFiles =
      temporary && !sameFolder ? await this.moveCopies(oldCopies, oldCwd, cwd) : oldCopies;
    this.disposeSession(true);
    // The originals are no longer tracked by anyone: a temporary chat leaves nothing in the old folder.
    if (temporary && !sameFolder) for (const copy of oldCopies) rmSync(copy, { force: true });
    let manager: SessionManager;
    if (temporary) {
      manager = SessionManager.inMemory(cwd, undefined, entries);
    } else if (file && existsSync(file)) {
      manager = SessionManager.open(file, paths.sessionDir, cwd);
    } else {
      manager = SessionManager.create(cwd, paths.sessionDir);
      manager.appendCustomEntry(AGENT_ENTRY_TYPE, { agentId: this.agentId });
    }
    try {
      await this.startSession(manager, model);
    } catch (error) {
      // The conversation did not reopen: the copies made for it have no owner.
      if (!sameFolder) for (const copy of carriedFiles) rmSync(copy, { force: true });
      throw error;
    }
    if (this.open) this.attachedCopies.set(this.open, carriedFiles);
    const next = this.requireSession();
    this.requireOpen().transcript.load(branchEntries(next.sessionManager));
    return next;
  }

  private applyActiveTools(
    session: AgentSession,
    scope: SessionScope = this.liveScope(this.requireOpen()),
  ): void {
    const current = session.getActiveToolNames();
    const agent = scope.agent();
    const allActive = activeToolsFor(current, this.requireServices().settings.get(), agent.tools);
    // Without memory (Settings › Memory or the agent's own switch) the memory tools are not offered.
    const withMemory = this.memoryOn(agent)
      ? allActive
      : allActive.filter((name) => !MEMORY_TOOLS.includes(name));
    // Where nobody can answer (a scheduled run), ask_user and schedule_task are not registered, so
    // they cannot be active.
    const base = scope.askUser
      ? withMemory
      : withMemory.filter((name) => name !== ASK_TOOL && name !== SCHEDULE_TOOL);
    // The agent can end the goal only while one is active.
    const goalActive = scope.goal?.current()?.status === "active";
    const withGoal = goalActive
      ? base.includes(GOAL_TOOL)
        ? base
        : [...base, GOAL_TOOL]
      : base.filter((name) => name !== GOAL_TOOL);
    // Research tools work only while a research run is active.
    const researchActive = scope.research?.current()?.status === "active";
    const next = researchActive
      ? RESEARCH_TOOLS.reduce(
          (names, name) => (names.includes(name) ? names : [...names, name]),
          withGoal,
        )
      : withGoal.filter((name) => !(RESEARCH_TOOLS as readonly string[]).includes(name));
    // Only touch the loadout when it changes: replacing it drops MCP tools still connecting.
    const same = next.length === current.length && next.every((name) => current.includes(name));
    if (!same) session.setActiveToolsByName(next);
  }

  /** Keeps a usable model on the conversation after providers or gateways changed. */
  private async ensureModel(session: AgentSession): Promise<void> {
    const { runtime } = this.requireServices();
    await runtime.getAvailable();
    const current = session.model;
    const fresh =
      current && findAvailable(runtime, { provider: current.provider, modelId: current.id });
    if (fresh) {
      // A re-registered gateway has new model objects (its settings may have changed).
      if (fresh !== current && this.gatewayIds.has(fresh.provider)) await session.setModel(fresh);
      return;
    }
    const fallback = this.chooseModel(null);
    if (fallback) await session.setModel(fallback);
  }

  /** Switches the conversation to its agent's own model, when the agent has one. */
  private async useAgentModel(session: AgentSession): Promise<void> {
    const ref = this.currentAgent().model;
    if (!ref) return;
    const { runtime } = this.requireServices();
    let model = findAvailable(runtime, ref);
    if (!model) {
      await runtime.getAvailable();
      model = findAvailable(runtime, ref);
    }
    const current = session.model;
    if (!model) {
      emit({
        type: "error",
        message: t("models.notAvailableKeeping", {
          model: ref.modelId,
          current: current?.name ?? t("models.currentModel"),
        }),
      });
      return;
    }
    if (current?.provider !== model.provider || current.id !== model.id)
      await session.setModel(model);
  }

  /** Once the MCP servers finish connecting, the renderer refetches their state and tools. */
  private watchMcp(conversation: Conversation): void {
    if (!conversation.mcpServers.hasServers()) return;
    this.mcp.status(conversation.session).then(
      () => {
        if (this.open === conversation)
          emit({ type: "settings_changed", scopes: ["mcp", "tools"] });
      },
      () => undefined,
    );
  }

  /**
   * Waits for the session's MCP servers to connect, at most `MCP_READY_WAIT_MS`: a server that
   * hangs must not hold up the turn, which goes ahead with the servers that are ready.
   */
  private async mcpReady(session: AgentSession): Promise<void> {
    const waited = Promise.withResolvers<void>();
    const timer = setTimeout(waited.resolve, MCP_READY_WAIT_MS);
    try {
      await Promise.race([this.mcp.status(session).catch(() => undefined), waited.promise]);
    } finally {
      clearTimeout(timer);
    }
  }

  private async mcpStatus(): Promise<string | null> {
    if (!this.session) return null;
    try {
      return await this.mcp.status(this.session);
    } catch {
      return null;
    }
  }

  // -------------------------------------------------------------------------------------------
  // Settings, providers, gateways
  // -------------------------------------------------------------------------------------------

  private async updateSettings(patch: SettingsPatch): Promise<AppSettings> {
    const { runtime, settings } = this.requireServices();
    const scopes: SettingsScope[] = ["settings"];
    const apply: Partial<PendingChanges> = {};
    const before = settings.get();
    for (const ref of [patch.defaultModel, patch.fastModel]) {
      if (!ref) continue;
      await runtime.getAvailable();
      if (!findAvailable(runtime, ref)) {
        const gateway = gatewayNeedingKey(runtime, this.gatewayIds, ref);
        throw new Error(
          gateway
            ? t("models.gatewayNeedsKey", { name: gateway })
            : t("models.notAvailableConnect"),
        );
      }
    }
    if (patch.shortcut !== undefined && !isValidAccelerator(patch.shortcut))
      throw new Error(t("settings.shortcutInvalid"));
    const after = settings.update((draft) => {
      if (patch.defaultModel !== undefined) draft.defaultModel = patch.defaultModel;
      if (patch.fastModel !== undefined) draft.fastModel = patch.fastModel;
      if (typeof patch.shellEnabled === "boolean") draft.shellEnabled = patch.shellEnabled;
      if (typeof patch.yoloMode === "boolean") draft.yoloMode = patch.yoloMode;
      if (patch.language !== undefined) draft.language = patch.language;
      if (typeof patch.notifications === "boolean") draft.notifications = patch.notifications;
      if (typeof patch.tray === "boolean") draft.tray = patch.tray;
      if (typeof patch.shortcutEnabled === "boolean") draft.shortcutEnabled = patch.shortcutEnabled;
      if (patch.shortcut !== undefined) draft.shortcut = patch.shortcut;
    });
    if (after.language !== before.language) {
      configureLanguage(after.language);
      // Provider sign-in sources and untitled-chat names are worded by the agent process.
      scopes.push("providers", "sessions");
    }
    if (after.shellEnabled !== before.shellEnabled) {
      scopes.push("tools");
      apply.tools = true;
    }
    if (after.yoloMode !== before.yoloMode) {
      scopes.push("tools");
      apply.tools = true;
    }
    // A conversation that has not started yet follows the new default model, unless its agent
    // brings its own.
    const session = this.session;
    if (
      patch.defaultModel &&
      session &&
      !this.running &&
      session.messages.length === 0 &&
      !findAvailable(runtime, this.currentAgent().model)
    ) {
      const model = findAvailable(runtime, patch.defaultModel);
      if (model) {
        await session.setModel(model);
        this.refreshStatus();
        emit({ type: "snapshot", snapshot: this.settingsSnapshot() });
      }
    }
    this.changed(scopes, apply);
    return appSettings(settings);
  }

  private async connectProvider(providerId: string): Promise<ProviderSummary> {
    const { runtime } = this.requireServices();
    const provider = runtime.getProvider(providerId);
    if (!provider) throw new Error(t("providers.unknown", { id: providerId }));
    try {
      await runtime.login(
        providerId,
        "api_key",
        authInteraction(this.prompts, t("providers.connect", { name: provider.name })),
      );
    } catch (error) {
      // The key was saved; only the local refresh failed, and the next refresh catches up.
      if (!(error instanceof CredentialSynchronizationError)) throw error;
    }
    this.changed(["providers", "models"], { model: true });
    const summary = (await listProviders(runtime, this.gatewayIds)).find(
      (entry) => entry.id === providerId,
    );
    if (!summary) throw new Error(t("providers.unknown", { id: providerId }));
    return summary;
  }

  private async disconnectProvider(providerId: string): Promise<void> {
    try {
      await this.requireServices().runtime.logout(providerId);
    } catch (error) {
      if (!(error instanceof CredentialSynchronizationError)) throw error;
    }
    this.changed(["providers", "models"], { model: true });
  }

  private async storedKey(providerId: string): Promise<string> {
    const credential = await this.credentials.read(providerId);
    return credential?.type === "api_key" ? (credential.key ?? "") : "";
  }

  private async gatewayView(gateway: GatewayConfig): Promise<GatewayView> {
    return { ...gateway, hasApiKey: (await this.storedKey(gateway.id)) !== "" };
  }

  private async saveGateway(input: SaveGatewayInput): Promise<GatewayView> {
    const { runtime, settings } = this.requireServices();
    const name = input.name.trim();
    if (!name) throw new Error(t("gateways.nameRequired"));
    if (!GATEWAY_APIS.includes(input.api))
      throw new Error(t("gateways.unsupportedApi", { api: input.api }));
    const baseUrl = normalizeBaseUrl(input.api, input.baseUrl);
    const models = cleanGatewayModels(input.models);
    if (input.id !== undefined && !settings.get().gateways.some((entry) => entry.id === input.id))
      throw new Error(t("gateways.notFound"));

    let gateway: GatewayConfig | undefined;
    const saved = settings.update((draft) => {
      const id = input.id ?? newGatewayId(name, new Set(draft.gateways.map((entry) => entry.id)));
      gateway = {
        id,
        name,
        api: input.api,
        baseUrl,
        models,
        requiresApiKey: input.requiresApiKey !== false,
      };
      const index = draft.gateways.findIndex((entry) => entry.id === id);
      if (index === -1) draft.gateways.push(gateway);
      else draft.gateways[index] = gateway;
    });
    if (!gateway) throw new Error(t("gateways.notSaved"));
    const { id } = gateway;

    if (input.apiKey !== undefined) {
      const key = input.apiKey.trim();
      if (key) await this.credentials.modify(id, async () => ({ type: "api_key", key }));
      else await this.credentials.delete(id);
    }
    this.gatewayIds = await syncGateways(runtime, saved.gateways, this.gatewayIds);
    this.changed(["providers", "models"], { model: true });
    return this.gatewayView(gateway);
  }

  private async deleteGateway(id: string): Promise<void> {
    const { runtime, settings } = this.requireServices();
    const saved = settings.update((draft) => {
      draft.gateways = draft.gateways.filter((entry) => entry.id !== id);
      if (draft.defaultModel?.provider === id) draft.defaultModel = null;
      if (draft.fastModel?.provider === id) draft.fastModel = null;
    });
    await this.credentials.delete(id);
    this.gatewayIds = await syncGateways(runtime, saved.gateways, this.gatewayIds);
    this.changed(["providers", "models", "settings"], { model: true });
  }

  private async fetchModels(
    api: SaveGatewayInput["api"],
    rawBaseUrl: string,
    apiKey: string | undefined,
    gatewayId: string | undefined,
  ): Promise<FetchedGatewayModel[]> {
    const { runtime } = this.requireServices();
    const baseUrl = normalizeBaseUrl(api, rawBaseUrl);
    const key = apiKey?.trim() || (gatewayId ? await this.storedKey(gatewayId) : "");
    return fetchGatewayModels(runtime, api, baseUrl, key);
  }

  private async setModel(ref: ModelRef): Promise<void> {
    const { runtime } = this.requireServices();
    const session = this.requireSession();
    let model = findAvailable(runtime, ref);
    if (!model) {
      await runtime.getAvailable();
      model = findAvailable(runtime, ref);
    }
    if (!model) {
      const gateway = gatewayNeedingKey(runtime, this.gatewayIds, ref);
      throw new Error(
        gateway
          ? t("models.gatewayNeedsKey", { name: gateway })
          : t("models.notAvailableInSettings"),
      );
    }
    await session.setModel(model);
    this.refreshStatus();
    emit({ type: "snapshot", snapshot: this.settingsSnapshot() });
  }

  /** Thinking of the open conversation; pi clamps the level to what its model offers. */
  private thinking(): AgentSnapshot["thinking"] {
    const session = this.session;
    if (!session?.model || !session.supportsThinking()) return { level: "off", available: [] };
    return { level: session.thinkingLevel, available: session.getAvailableThinkingLevels() };
  }

  private setThinkingLevel(level: ThinkingLevel): void {
    const { settings } = this.requireServices();
    const session = this.requireSession();
    if (!THINKING_LEVELS.includes(level))
      throw new Error(t("settings.unknownThinkingLevel", { level }));
    session.setThinkingLevel(level);
    if (settings.get().thinkingLevel !== level) {
      settings.update((draft) => {
        draft.thinkingLevel = level;
      });
      this.changed(["settings"], {});
    }
    emit({ type: "snapshot", snapshot: this.settingsSnapshot() });
  }

  /** Yolo for the open conversation only, unless Settings already forces it on everywhere. */
  private setConversationYolo(active: boolean): void {
    const conversation = this.requireOpen();
    const settings = this.requireServices().settings.get();
    if (settings.yoloMode) throw new Error(t("settings.yoloForced"));
    conversation.yolo = active;
    emit({ type: "snapshot", snapshot: this.settingsSnapshot() });
  }

  // -------------------------------------------------------------------------------------------
  // Tools and skills
  // -------------------------------------------------------------------------------------------

  private listTools(): ToolSummary[] {
    const session = this.session;
    if (!session) return [];
    const { settings: store, mcpConfig } = this.requireServices();
    const settings = store.get();
    // Read once for the whole list; each MCP tool would otherwise read mcp.json again.
    const trusted = mcpConfig.trustedServers();
    return session
      .getAllTools()
      .filter((tool) => tool.exposure !== "hidden" && isListedTool(tool.name))
      .map((tool) => {
        const tier = toolTier(tool.name, tool.annotations, (server) => trusted.has(server));
        return {
          name: tool.name,
          description: tool.description.split("\n")[0] ?? "",
          source: parseMcpToolName(tool.name)?.server ?? "built-in",
          tier,
          ...toolRule(tool.name, tier, settings),
        };
      })
      .sort((a, b) => a.source.localeCompare(b.source) || a.name.localeCompare(b.name));
  }

  private setToolPolicy(name: string, policy: ToolPolicy): void {
    const { settings } = this.requireServices();
    if (!TOOL_POLICIES.includes(policy)) throw new Error(t("settings.unknownPolicy", { policy }));
    // The shell asks or runs freely; `auto` and `off` do not apply (turn it off with its switch).
    if (name === SHELL_TOOL && policy !== "ask" && policy !== "allow")
      throw new Error(t("settings.shellPolicy"));
    if (toolRule(name, toolTier(name), settings.get()).locked)
      throw new Error(t("settings.toolLocked"));
    settings.update((draft) => {
      draft.toolPolicies[name] = policy;
    });
    this.changed(["tools"], { tools: true });
  }

  /**
   * The skills of a workspace folder's `.agents/skills` that load: none when the person turned
   * them off for the folder, and never one named like an installed skill (the installed one wins).
   */
  private async loadedWorkspaceSkills(folder: string): Promise<SkillSummary[]> {
    const { settings, skills } = this.requireServices();
    if (!this.skillsTrusted(folder)) return [];
    const { disabledSkills } = settings.get();
    const [own, installed] = await Promise.all([
      listWorkspaceSkills(folder, disabledSkills),
      skills.list(disabledSkills),
    ]);
    const taken = new Set(installed.map((skill) => skill.name));
    return own.filter((skill) => !taken.has(skill.name));
  }

  /** Skills in the `.agents/skills` of every workspace folder that load (one entry per name), for the agent editor. */
  private async allWorkspaceSkills(): Promise<SkillSummary[]> {
    const { settings, paths } = this.requireServices();
    const folders = new Set(
      settings.get().workspaces.map((ws) => workspaceFolder(ws, paths.workspaceDir)),
    );
    const lists = await Promise.all(
      [...folders].map((folder) => this.loadedWorkspaceSkills(folder)),
    );
    const byName = new Map<string, SkillSummary>();
    for (const skill of lists.flat()) if (!byName.has(skill.name)) byName.set(skill.name, skill);
    return [...byName.values()].sort((a, b) => a.name.localeCompare(b.name));
  }

  /** Turns a workspace folder's skills on or off; the open conversation there reloads. */
  private setWorkspaceSkillsTrust(id: string, trusted: boolean): boolean {
    const { settings, paths } = this.requireServices();
    const folder = resolve(workspaceFolder(this.requireWorkspace(id), paths.workspaceDir));
    settings.update((draft) => {
      draft.untrustedSkillFolders = draft.untrustedSkillFolders.filter((other) => other !== folder);
      if (!trusted) draft.untrustedSkillFolders.push(folder);
    });
    this.changed(["workspaces", "skills"], { reload: id === this.workspaceId });
    return trusted;
  }

  private async saveSkill(input: SaveSkillInput): Promise<SkillSummary> {
    const { settings, skills } = this.requireServices();
    const summary = await skills.save(input, settings.get().disabledSkills);
    const renamedFrom = input.originalName;
    const scopes: SettingsScope[] = ["skills"];
    if (renamedFrom && renamedFrom !== summary.name) {
      const rename = (name: string) => (name === renamedFrom ? summary.name : name);
      settings.update((draft) => {
        draft.disabledSkills = draft.disabledSkills.map(rename);
        for (const agent of draft.agents) agent.skills = agent.skills?.map(rename) ?? null;
      });
      scopes.push("agents");
    }
    this.changed(scopes, { reload: true });
    return summary;
  }

  private async deleteSkill(name: string): Promise<void> {
    const { settings, skills } = this.requireServices();
    await skills.delete(name);
    if (settings.get().disabledSkills.includes(name)) {
      settings.update((draft) => {
        draft.disabledSkills = draft.disabledSkills.filter((entry) => entry !== name);
      });
    }
    this.changed(["skills"], { reload: true });
  }

  private setSkillEnabled(name: string, enabled: boolean): void {
    this.requireServices().settings.update((draft) => {
      const others = draft.disabledSkills.filter((entry) => entry !== name);
      draft.disabledSkills = enabled ? others : [...others, name];
    });
    this.changed(["skills"], { reload: true });
  }

  private async importSkill(path: string): Promise<SkillSummary[]> {
    const { settings, skills } = this.requireServices();
    const imported = await skills.import(path, settings.get().disabledSkills);
    this.changed(["skills"], { reload: true });
    return imported;
  }

  private async importSkillSource(source: string, names: string[]): Promise<SkillSummary[]> {
    const { settings, skills } = this.requireServices();
    const imported = await skills.importSource(source, names, settings.get().disabledSkills);
    this.changed(["skills"], { reload: true });
    return imported;
  }

  // -------------------------------------------------------------------------------------------
  // Email (IMAP and SMTP)
  // -------------------------------------------------------------------------------------------

  /**
   * The password kept in the vault for an account; null when there is none or the vault cannot
   * read it (the account then shows as needing its password again).
   */
  private async emailPassword(name: string): Promise<string | null> {
    try {
      const credential = await this.credentials.read(emailSecretId(name));
      const key = credential?.type === "api_key" ? credential.key : undefined;
      return typeof key === "string" && key !== "" ? key : null;
    } catch {
      return null;
    }
  }

  /** Last sign-in failure of each account, from `test_email_account`, until the next save. */
  private readonly emailErrors = new Map<string, string>();

  private async emailAccounts(): Promise<EmailAccountView[]> {
    const { emailConfig } = this.requireServices();
    return Promise.all(
      emailConfig.accounts().map(async (settings) => {
        const error = this.emailErrors.get(settings.name);
        return {
          settings,
          hasPassword: (await this.emailPassword(settings.name)) !== null,
          ...(error ? { error } : {}),
        };
      }),
    );
  }

  private async saveEmailAccount(
    originalName: string | undefined,
    account: EmailAccountSettings,
    password: string | undefined,
  ): Promise<void> {
    const { emailConfig } = this.requireServices();
    emailConfig.saveAccount(originalName, account);
    const name = account.name.trim();
    // A rename moves the password with the account, so the old entry does not linger.
    if (originalName !== undefined && originalName !== name)
      await this.credentials.delete(emailSecretId(originalName));
    if (password !== undefined && password !== "")
      await this.credentials.modify(emailSecretId(name), async () => ({
        type: "api_key",
        key: password,
      }));
    this.emailErrors.delete(name);
    if (originalName !== undefined) this.emailErrors.delete(originalName);
    emit({ type: "settings_changed", scopes: ["email"] });
  }

  private async deleteEmailAccount(name: string): Promise<void> {
    const { emailConfig } = this.requireServices();
    emailConfig.deleteAccount(name);
    await this.credentials.delete(emailSecretId(name));
    this.emailErrors.delete(name);
    emit({ type: "settings_changed", scopes: ["email"] });
  }

  /** Signs in to both servers of an account and keeps the failure for the account card. */
  private async testEmailAccount(name: string): Promise<{ ok: boolean; error?: string }> {
    const { emailConfig } = this.requireServices();
    const account = emailConfig.get(name);
    if (!account) throw new Error(t("email.accountNotFound", { name }));
    const password = await this.emailPassword(name);
    if (!password) {
      const error = t("email.passwordMissing", { name: account.label ?? account.address });
      this.emailErrors.set(name, error);
      throw new Error(error);
    }
    try {
      await testMailAccount(account, password);
      this.emailErrors.delete(name);
      return { ok: true };
    } catch (error) {
      const reason = errorMessage(error);
      this.emailErrors.set(name, reason);
      return { ok: false, error: reason };
    }
  }

  private saveMcpServer(originalName: string | undefined, server: McpServerSettings): void {
    const { mcpConfig, settings } = this.requireServices();
    mcpConfig.saveServer(originalName, server);
    const name = server.name.trim();
    const scopes: SettingsScope[] = ["mcp"];
    if (originalName !== undefined && originalName !== name) {
      // Agents that use the server keep using it under its new name.
      settings.update((draft) => {
        for (const agent of draft.agents)
          agent.mcpServers =
            agent.mcpServers?.map((entry) => (entry === originalName ? name : entry)) ?? null;
      });
      scopes.push("agents");
    }
    this.changed(scopes, { mcp: true });
  }

  // -------------------------------------------------------------------------------------------
  // Agents
  // -------------------------------------------------------------------------------------------

  private async saveAgent(input: SaveAgentInput): Promise<AgentProfile> {
    const { settings } = this.requireServices();
    const fields = validateAgentInput(input);
    const before = input.id === undefined ? undefined : this.requireAgent(input.id);
    assertUniqueName(settings.get().agents, fields.name, before?.id);
    const saved: AgentProfile = {
      id: before?.id ?? newAgentId(settings.get().agents, fields.name),
      ...fields,
    };
    if (!saved.memory)
      this.agentMemoryOff.set(saved.id, (this.agentMemoryOff.get(saved.id) ?? 0) + 1);
    settings.update((draft) => {
      const index = draft.agents.findIndex((agent) => agent.id === saved.id);
      if (index === -1) draft.agents.push(saved);
      else draft.agents[index] = saved;
    });
    if (before && before.id === this.agentId) {
      this.changed(["agents"], agentChanges(before, saved, false));
      // Its name or icon may have changed.
      emit({ type: "snapshot", snapshot: this.snapshot() });
    } else {
      this.changed(["agents"], {});
    }
    return saved;
  }

  private deleteAgent(id: string): void {
    if (id === DEFAULT_AGENT_ID) throw new Error(t("agents.builtinCannotDelete"));
    const { settings } = this.requireServices();
    const agent = this.requireAgent(id);
    const wasActive = settings.get().activeAgentId === id;
    settings.update((draft) => {
      draft.agents = draft.agents.filter((entry) => entry.id !== id);
      if (draft.activeAgentId === id) draft.activeAgentId = DEFAULT_AGENT_ID;
      // Workspaces that started with it start with the agent picked last instead.
      for (const workspace of draft.workspaces)
        if (workspace.agentId === id) workspace.agentId = null;
    });
    const scopes: SettingsScope[] = wasActive
      ? ["agents", "settings", "workspaces"]
      : ["agents", "workspaces"];
    // Other conversations that used it fall back to the default agent when they are opened.
    if (this.agentId === id)
      this.switchAgent(findAgent(settings.get().agents, DEFAULT_AGENT_ID), scopes, agent);
    else this.changed(scopes, {});
  }

  /** Agent for the open conversation and for new ones. */
  private setAgent(id: string): void {
    const { settings } = this.requireServices();
    const agent = this.requireAgent(id);
    const scopes: SettingsScope[] = [];
    if (settings.get().activeAgentId !== id) {
      settings.update((draft) => {
        draft.activeAgentId = id;
      });
      scopes.push("settings");
    }
    this.switchAgent(agent, scopes, this.currentAgent());
  }

  /**
   * Records `agent` on the open conversation and applies it (after the run, if any): its tools,
   * MCP servers, skills, workspace, and model. `before` is the agent the conversation had.
   */
  private switchAgent(agent: AgentProfile, scopes: SettingsScope[], before: AgentProfile): void {
    if (this.agentId === agent.id) {
      this.changed(scopes, {});
      return;
    }
    this.agentId = agent.id;
    this.requireSession().sessionManager.appendCustomEntry(AGENT_ENTRY_TYPE, {
      agentId: agent.id,
    });
    this.changed(scopes, agentChanges(before, agent, true));
    emit({ type: "snapshot", snapshot: this.snapshot() });
  }

  private importAgent(json: string): AgentProfile {
    const { settings } = this.requireServices();
    const fields = parseAgentExport(json);
    const agents = settings.get().agents;
    const name = uniqueName(agents, fields.name);
    const agent: AgentProfile = {
      ...fields,
      id: newAgentId(agents, name),
      name,
    };
    settings.update((draft) => {
      draft.agents.push(agent);
    });
    this.changed(["agents"], {});
    return agent;
  }

  /**
   * Merges a configuration bundle into settings.json and mcp.json: fields the bundle carries win,
   * everything else stays. The shell and yolo mode may come on — the bundle is handed over in person
   * or dropped on the computer itself, and remote access may never run this command.
   */
  private async importConfig(json: string): Promise<ConfigImportReport> {
    const { runtime, settings, mcpConfig } = this.requireServices();
    const bundle = parseConfigBundle(json);
    const before = settings.get();
    let report!: ConfigImportReport;
    const after = settings.update((draft) => {
      report = mergeConfigBundle(draft, bundle);
    });
    report.mcpServers = mcpConfig.mergeServers(bundle.mcpServers);
    const scopes: SettingsScope[] = ["settings"];
    const apply: Partial<PendingChanges> = {};
    if (report.gateways > 0) {
      this.gatewayIds = await syncGateways(runtime, after.gateways, this.gatewayIds);
      scopes.push("providers", "models");
      apply.model = true;
    }
    if (report.toolPolicies > 0) {
      scopes.push("tools");
      apply.tools = true;
    }
    if (after.shellEnabled !== before.shellEnabled || after.yoloMode !== before.yoloMode) {
      scopes.push("tools");
      apply.tools = true;
    }
    if (report.agents > 0) {
      scopes.push("agents");
      apply.reload = true;
    }
    if (report.mcpServers > 0) {
      scopes.push("mcp");
      apply.mcp = true;
    }
    if (report.disabledSkills > 0) {
      scopes.push("skills");
      apply.reload = true;
    }
    if (before.untrustedSkillFolders.join("\n") !== after.untrustedSkillFolders.join("\n")) {
      scopes.push("skills");
      apply.reload = true;
    }
    if (after.language !== before.language) {
      configureLanguage(after.language);
      // Provider sign-in sources and untitled-chat names are worded by the agent process.
      scopes.push("providers", "sessions");
    }
    this.changed(scopes, apply);
    return report;
  }

  // -------------------------------------------------------------------------------------------
  // Workspaces
  // -------------------------------------------------------------------------------------------

  private listWorkspaces(): WorkspaceProfile[] {
    const { workspaces, workspaceOrder } = this.requireServices().settings.get();
    return sortWorkspaces(workspaces, workspaceOrder);
  }

  private reorderWorkspaces(ids: readonly string[]): WorkspaceProfile[] {
    const { settings } = this.requireServices();
    const known = new Set(settings.get().workspaces.map((workspace) => workspace.id));
    settings.update((draft) => {
      draft.workspaceOrder = [...new Set(ids)].filter((id) => known.has(id));
    });
    this.changed(["workspaces"], {});
    return this.listWorkspaces();
  }

  /** The AGENTS.md in the workspace's folder, with the other context files loaded next to it. */
  private readWorkspaceInstructions(id: string): Promise<WorkspaceInstructions> {
    const { paths } = this.requireServices();
    return readWorkspaceInstructions(
      workspaceFolder(this.requireWorkspace(id), paths.workspaceDir),
      paths.agentDir,
    );
  }

  private async saveWorkspaceInstructions(id: string, content: string): Promise<void> {
    const { paths } = this.requireServices();
    await saveWorkspaceInstructions(
      workspaceFolder(this.requireWorkspace(id), paths.workspaceDir),
      content,
    );
    // Pi reads context files when the session loads or reloads.
    this.changed(["workspaces"], { reload: id === this.workspaceId });
  }

  private async saveWorkspace(input: SaveWorkspaceInput): Promise<WorkspaceProfile> {
    const { paths, settings } = this.requireServices();
    const fields = validateWorkspaceInput(input);
    const before = input.id === undefined ? undefined : this.requireWorkspace(input.id);
    const { agents, workspaces } = settings.get();
    assertUniqueWorkspaceName(workspaces, fields.name, before?.id);
    if (fields.agentId !== null && !agents.some((agent) => agent.id === fields.agentId))
      throw new Error(t("workspaces.agentMissing"));
    // Conversations belong to a workspace by its folder, so the folder is set once, on creation.
    const dir = before
      ? before.dir
      : await prepareFolder(input.dir, workspaces, paths.workspaceDir);
    const saved: WorkspaceProfile = {
      id: before?.id ?? newWorkspaceId(workspaces, fields.name),
      ...fields,
      dir,
    };
    settings.update((draft) => {
      const index = draft.workspaces.findIndex((workspace) => workspace.id === saved.id);
      if (index === -1) draft.workspaces.push(saved);
      else draft.workspaces[index] = saved;
    });
    this.changed(["workspaces"], {});
    // Its name or icon may have changed.
    if (saved.id === this.workspaceId) emit({ type: "snapshot", snapshot: this.snapshot() });
    emit({ type: "sessions_changed" });
    return saved;
  }

  private deleteWorkspace(id: string): void {
    if (id === DEFAULT_WORKSPACE_ID) throw new Error(t("workspaces.builtinCannotDelete"));
    const { settings } = this.requireServices();
    this.requireWorkspace(id);
    settings.update((draft) => {
      draft.workspaces = draft.workspaces.filter((entry) => entry.id !== id);
      // A later workspace may get the same id; it must not take this one's place.
      draft.workspaceOrder = draft.workspaceOrder.filter((entry) => entry !== id);
    });
    // Its conversations stay on disk and show up in the default workspace; its notes stay in its
    // folder's MEMORY.md.
    const open = this.workspaceId === id;
    if (open) this.workspaceId = DEFAULT_WORKSPACE_ID;
    this.changed(["workspaces", "memory"], { workspace: open });
    emit({ type: "sessions_changed" });
  }

  // -------------------------------------------------------------------------------------------
  // Browser profiles
  // -------------------------------------------------------------------------------------------

  private requireBrowserProfile(id: string): BrowserProfile {
    const profile = this.requireServices()
      .settings.get()
      .browserProfiles.find((entry) => entry.id === id);
    if (!profile) throw new Error(t("browserProfiles.notFound"));
    return profile;
  }

  private saveBrowserProfile(input: SaveBrowserProfileInput): BrowserProfile {
    const { settings } = this.requireServices();
    const before = input.id === undefined ? undefined : this.requireBrowserProfile(input.id);
    const { browserProfiles } = settings.get();
    const name = validateProfileName(browserProfiles, input);
    if (!before && browserProfiles.length >= BROWSER_PROFILE_LIMITS.maxProfiles)
      throw new Error(t("browserProfiles.tooMany", { max: BROWSER_PROFILE_LIMITS.maxProfiles }));
    const saved: BrowserProfile = before
      ? { ...before, name }
      : { id: newProfileId(browserProfiles), name, createdAt: Date.now(), lastImport: null };
    this.putBrowserProfile(saved);
    return saved;
  }

  private deleteBrowserProfile(id: string): void {
    if (id === DEFAULT_BROWSER_PROFILE_ID)
      throw new Error(t("browserProfiles.builtinCannotDelete"));
    this.requireBrowserProfile(id);
    this.requireServices().settings.update((draft) => {
      draft.browserProfiles = draft.browserProfiles.filter((entry) => entry.id !== id);
    });
    emit({ type: "settings_changed", scopes: ["browserProfiles"] });
  }

  private recordBrowserImport(id: string, lastImport: BrowserProfileImport): BrowserProfile {
    const saved = { ...this.requireBrowserProfile(id), lastImport: validateImport(lastImport) };
    this.putBrowserProfile(saved);
    return saved;
  }

  private setComputerAppAccess(
    input: ComputerApp,
    access: "allowed" | "blocked" | null,
  ): ComputerAppAccess {
    const app = checkApp(input);
    if (!app) throw new Error("This app id is not valid.");
    const { settings } = this.requireServices();
    const next = withAccess(settings.get().computerApps, app, access);
    settings.update((draft) => {
      draft.computerApps = next;
    });
    // A blocked app stops for the conversations that had it allowed as well.
    if (access === "blocked")
      for (const conversation of this.conversations()) conversation.computerApps.delete(app.id);
    emit({ type: "settings_changed", scopes: ["computerApps"] });
    return next;
  }

  private putBrowserProfile(saved: BrowserProfile): void {
    this.requireServices().settings.update((draft) => {
      const index = draft.browserProfiles.findIndex((entry) => entry.id === saved.id);
      if (index === -1) draft.browserProfiles.push(saved);
      else draft.browserProfiles[index] = saved;
    });
    emit({ type: "settings_changed", scopes: ["browserProfiles"] });
  }

  // -------------------------------------------------------------------------------------------
  // Scheduled tasks
  // -------------------------------------------------------------------------------------------

  private async saveVoice(config: VoiceSettings): Promise<VoiceView> {
    const view = await this.requireServices().voice.save(config);
    emit({ type: "settings_changed", scopes: ["voice"] });
    return view;
  }

  private startScheduler(): void {
    const { settings } = this.requireServices();
    const scheduler = new Scheduler({
      now: () => Date.now(),
      tasks: () => settings.get().scheduledTasks,
      rearm: (id, at) => this.rearmOrExpire(id, at),
      run: (task) => this.runScheduledTask(task),
      changed: () => emit({ type: "settings_changed", scopes: ["scheduledTasks"] }),
    });
    this.scheduler = scheduler;
    try {
      this.settleInterruptedRuns();
    } catch (error) {
      console.error(error);
    }
    scheduler.start();
  }

  /**
   * Runs the app died in: their `pendingRun` is still there at start. One that is still due and
   * was started once is left alone, and the scheduler starts it again. Any other is recorded as
   * failed, so a task that takes the app down with it is not started at every launch.
   */
  private settleInterruptedRuns(): void {
    const { settings } = this.requireServices();
    const now = Date.now();
    const failed = new Set(
      settings
        .get()
        .scheduledTasks.filter((task) => {
          if (!task.pendingRun) return false;
          const due = decide(schedulableOf(task), now).action === "run";
          return !due || task.pendingRun.attempt >= TASK_RUN_ATTEMPTS;
        })
        .map((task) => task.id),
    );
    if (failed.size === 0) return;
    settings.update((draft) => {
      for (const task of draft.scheduledTasks) {
        if (!failed.has(task.id) || !task.pendingRun) continue;
        task.lastRun = {
          at: task.pendingRun.startedAt,
          durationMs: 0,
          status: "failed",
          deniedTools: 0,
          error: t("scheduler.errors.interrupted"),
        };
        delete task.pendingRun;
      }
    });
  }

  /** Changes one stored task; false when it no longer exists. */
  private updateTask(id: string, change: (task: ScheduledTask) => void): boolean {
    const { settings } = this.requireServices();
    if (!settings.get().scheduledTasks.some((task) => task.id === id)) return false;
    settings.update((draft) => {
      const task = draft.scheduledTasks.find((entry) => entry.id === id);
      if (task) change(task);
    });
    return true;
  }

  /**
   * A slot missed beyond the catch-up window: counting restarts from `at`. A one-shot has no later
   * slot, so it ends instead (switched off, or removed when it asked to be removed after firing);
   * re-arming it would only rewrite settings.json at every tick.
   */
  private rearmOrExpire(id: string, at: number): void {
    const { settings } = this.requireServices();
    const task = settings.get().scheduledTasks.find((entry) => entry.id === id);
    if (!task) return;
    if (task.schedule.kind !== "once") {
      this.updateTask(id, (draft) => {
        draft.armedAt = at;
      });
      return;
    }
    if (task.deleteAfterRun) {
      settings.update((draft) => {
        draft.scheduledTasks = draft.scheduledTasks.filter((entry) => entry.id !== id);
      });
    } else {
      this.updateTask(id, (draft) => {
        draft.enabled = false;
      });
    }
    emit({ type: "settings_changed", scopes: ["scheduledTasks"] });
  }

  private taskView(task: ScheduledTask): ScheduledTaskView {
    return {
      ...task,
      state: this.scheduler?.state(task.id) ?? "idle",
      nextRun: nextRun(schedulableOf(task), Date.now()),
    };
  }

  private listScheduledTasks(): ScheduledTaskView[] {
    return [...this.requireServices().settings.get().scheduledTasks]
      .sort((a, b) => a.name.localeCompare(b.name))
      .map((task) => this.taskView(task));
  }

  private requireTask(id: string): ScheduledTask {
    const task = this.requireServices()
      .settings.get()
      .scheduledTasks.find((entry) => entry.id === id);
    if (!task) throw new Error(t("scheduler.errors.notFound"));
    return task;
  }

  private saveScheduledTask(input: SaveScheduledTaskInput): ScheduledTaskView {
    const { settings } = this.requireServices();
    const existing = settings.get().scheduledTasks;
    const previous = input.id ? this.requireTask(input.id) : undefined;
    const fields = validateTaskInput(input, existing);
    this.requireAgent(fields.agentId);
    this.requireWorkspace(fields.workspaceId);
    const now = Date.now();
    const scheduleChanged = JSON.stringify(previous?.schedule) !== JSON.stringify(fields.schedule);
    // Runs are counted from now when the task is new, switched on, or its schedule changed.
    const rearm = !previous || (!previous.enabled && fields.enabled) || scheduleChanged;
    const id = previous?.id ?? newTaskId(new Set(existing.map((task) => task.id)));
    const task: ScheduledTask = {
      ...fields,
      id,
      armedAt: rearm ? now : (previous?.armedAt ?? now),
      lastRun:
        fields.schedule.kind === "once" && scheduleChanged ? null : (previous?.lastRun ?? null),
      ...(previous?.pendingRun ? { pendingRun: previous.pendingRun } : {}),
    };
    settings.update((draft) => {
      const index = draft.scheduledTasks.findIndex((entry) => entry.id === id);
      if (index >= 0) draft.scheduledTasks[index] = task;
      else draft.scheduledTasks.push(task);
    });
    this.tasksChanged();
    return this.taskView(task);
  }

  private setScheduledTaskEnabled(id: string, enabled: boolean): void {
    const task = this.requireTask(id);
    if (task.enabled === enabled) return;
    this.updateTask(id, (draft) => {
      draft.enabled = enabled;
      if (enabled) draft.armedAt = Date.now();
    });
    this.tasksChanged();
  }

  private deleteScheduledTask(id: string): void {
    this.requireTask(id);
    this.requireServices().settings.update((draft) => {
      draft.scheduledTasks = draft.scheduledTasks.filter((task) => task.id !== id);
    });
    // A run in progress for a deleted task stops; its conversation stays.
    void this.taskSessions.get(id)?.abort();
    this.tasksChanged();
  }

  private runScheduledTaskNow(id: string): void {
    this.requireTask(id);
    if (!this.scheduler?.runNow(id)) throw new Error(t("scheduler.errors.alreadyRunning"));
  }

  private tasksChanged(): void {
    emit({ type: "settings_changed", scopes: ["scheduledTasks"] });
    this.scheduler?.refresh();
  }

  /**
   * Runs a task in its own Pi session (a saved conversation titled after the task), apart from
   * the open conversation, which it neither reads nor disturbs. Nobody is there to approve:
   * tools whose policy is not `allow` are denied, and the model is told so.
   */
  private async runScheduledTask(task: ScheduledTask): Promise<void> {
    const services = this.requireServices();
    const startedAt = Date.now();
    // Written before anything runs, so a run the app dies in is known at the next start
    // (`settleInterruptedRuns`). When even this cannot be saved, the outcome could not be either,
    // so the run does not start.
    this.updateTask(task.id, (draft) => {
      draft.pendingRun = { startedAt, attempt: (draft.pendingRun?.attempt ?? 0) + 1 };
    });
    const target = task.target ?? { mode: "new" as const };
    // The conversation the result is added to afterwards, when the run works apart from it.
    let commitTo: string | null = target.mode === "current" ? target.sessionId : null;
    let denied = 0;
    let timedOut = false;
    // Assigned inside `work`, so the casts keep the type from narrowing to `null` here.
    let session = null as AgentSession | null;
    let mcpServers = null as McpRegistrations | null;
    let outcome = { status: "completed" } as Pick<TaskRun, "status" | "error">;
    let runDelivery: string | undefined;
    let reply = undefined as AssistantMessage | undefined;
    let limit: NodeJS.Timeout | undefined;
    let hardLimit: NodeJS.Timeout | undefined;
    // The soft limit aborts the session; a session or tool that ignores the abort must still not
    // hold the queue (and every other task) forever, so the hard limit gives up on the run.
    const gaveUp = new Promise<"gave-up">((resolve) => {
      hardLimit = setTimeout(() => {
        timedOut = true;
        void session?.abort().catch(() => undefined);
        resolve("gave-up");
      }, TASK_RUN_LIMIT_MS + TASK_ABORT_GRACE_MS);
    });
    const work = async (): Promise<void> => {
      const { settings, paths, mcpConfig } = services;
      const agent = findAgent(settings.get().agents, task.agentId);
      const workspace = findWorkspace(settings.get().workspaces, task.workspaceId);
      const cwd = this.workspaceFor(workspace);
      const fresh = (title: string): SessionManager => {
        const created = SessionManager.create(cwd, paths.sessionDir);
        created.appendCustomEntry(AGENT_ENTRY_TYPE, { agentId: agent.id });
        created.appendCustomEntry(ORIGIN_ENTRY_TYPE, { kind: "task" });
        created.appendSessionInfo(title);
        return created;
      };
      const runName = () => runTitle(task.name, new Date(startedAt), currentLanguage());
      let manager: SessionManager;
      // The named conversation when someone has it open, see below.
      let openElsewhere: string | null = null;
      if (target.mode === "session") {
        const namedFile =
          this.findSessionPath(target.sessionId) ??
          (task.lastRun?.sessionPath && existsSync(task.lastRun.sessionPath)
            ? task.lastRun.sessionPath
            : null);
        if (namedFile && existsSync(namedFile) && this.sessionIsOpen(namedFile)) {
          // The window or a chat has this conversation open. A second session writing the same
          // file would fork it, so this run works apart: it reads the conversation's tail and
          // its result is added there afterwards, like a `current` run.
          openElsewhere = namedFile;
          commitTo = namedFile;
          manager = fresh(runName());
        } else if (namedFile && existsSync(namedFile)) {
          manager = SessionManager.open(namedFile, paths.sessionDir, cwd);
        } else {
          manager = fresh(task.name);
        }
      } else {
        manager = fresh(runName());
      }
      let originContext = "";
      if (target.mode === "current" || openElsewhere) {
        const originFile =
          openElsewhere ??
          (target.mode === "current" ? this.findSessionPath(target.sessionId) : null) ??
          (task.origin ? this.findSessionPath(task.origin) : null);
        if (originFile && existsSync(originFile)) {
          const originManager = SessionManager.open(originFile, paths.sessionDir);
          const branch = originManager.getBranch();
          const lines = historyLines(
            branch.flatMap((e) => (e.type === "message" ? [e.message] : [])),
          );
          const tail = lines.slice(-10);
          if (tail.length > 0) {
            originContext = tail
              .map((line) => `${line.role === "user" ? "User" : "Assistant"}: ${line.text}`)
              .join("\n\n");
          }
        }
      }
      mcpServers = new McpRegistrations(mcpConfig, (name) =>
        this.usesServer(agent, workspace.id, name),
      );
      session = await this.buildSession(manager, null, {
        agent: () => agent,
        workspace: () => workspace,
        mcpServers,
        approvalGate: this.gateFor({
          agent: () => agent,
          ask: async () => {
            denied += 1;
            return false;
          },
          declinedReason: SCHEDULED_DENIED_REASON,
        }),
        systemNote: {
          section: "scheduled_task",
          text: originContext
            ? `${scheduledTaskNote(task.name, task.silentIfEmpty)}\n\nRecent context from the originating conversation:\n${originContext}`
            : scheduledTaskNote(task.name, task.silentIfEmpty),
        },
        surface: { kind: "task", label: `the scheduled run "${task.name}"` },
        visibility: "self",
      });
      if (!session.model) throw new Error(t("models.noneChosen"));
      this.taskSessions.set(task.id, session);
      limit = setTimeout(() => {
        timedOut = true;
        void session?.abort();
      }, TASK_RUN_LIMIT_MS);
      // The agent's MCP servers connect in the background; wait for them to settle.
      if (mcpServers.hasServers()) await this.mcpReady(session);
      await session.prompt(task.prompt);
      await session.waitForIdle();
      reply = session.messages.findLast(
        (message): message is AssistantMessage => message.role === "assistant",
      );
      if (timedOut) outcome = { status: "failed", error: t("scheduler.errors.timedOut") };
      else if (reply?.stopReason === "error")
        outcome = {
          status: "failed",
          error: reply.errorMessage ?? t("scheduler.errors.runFailed"),
        };
      else if (reply?.stopReason === "aborted")
        outcome = { status: "failed", error: t("scheduler.errors.stopped") };
      else if (!reply) outcome = { status: "failed", error: t("scheduler.errors.noAnswer") };
    };
    try {
      const work$ = work();
      // After giving up, a late failure of the abandoned work has nobody to tell.
      work$.catch(() => undefined);
      const winner = await Promise.race([work$.then(() => "done" as const), gaveUp]);
      if (winner === "gave-up")
        outcome = { status: "failed", error: t("scheduler.errors.timedOut") };
    } catch (error) {
      outcome = { status: "failed", error: errorMessage(error) };
    } finally {
      clearTimeout(limit);
      clearTimeout(hardLimit);
      this.taskSessions.delete(task.id);
    }
    // Deliver the result according to the task's delivery setting. Whatever happens, the session
    // and its MCP servers are released and the run is recorded, so a failed delivery is not
    // retried every minute.
    try {
      const finalText = (reply?.content ?? [])
        .filter(
          (b): b is { type: "text"; text: string } => (b as { type?: string }).type === "text",
        )
        .map((b) => b.text)
        .join("\n");
      const isSilent =
        task.silentIfEmpty === true &&
        (finalText.trim() === "" || finalText.trim() === SILENT_REPLY);
      if (outcome.status === "completed" && !isSilent) {
        const delivery = task.delivery ?? { to: "session" as const };
        if (delivery.to === "peer") {
          try {
            await this.deliverToPeer(delivery.peer, task.name, finalText, task.id);
            runDelivery = "sent";
          } catch (error) {
            runDelivery = `failed: ${errorMessage(error)}`;
          }
        } else if (delivery.to === "session") {
          if (commitTo !== null) {
            runDelivery =
              (await this.commitToOriginSession(
                commitTo,
                // Only a `current` run falls back to the chat the task was made in.
                target.mode === "current" ? task.origin : undefined,
                task.name,
                finalText,
                task.id,
              )) ?? "failed: origin session not found";
          } else {
            // A run inside a chat's own conversation: the chat is told too.
            const chatKey = session?.sessionFile ? this.chatOfSession(session.sessionFile) : null;
            runDelivery = chatKey
              ? await this.pushToChat(chatKey, task.name, finalText, task.id)
              : "session";
          }
        } else {
          runDelivery = "none";
        }
      }
    } catch (error) {
      outcome = { status: "failed", error: errorMessage(error) };
      runDelivery = `failed: ${errorMessage(error)}`;
    } finally {
      const run: TaskRun = {
        at: startedAt,
        durationMs: Date.now() - startedAt,
        ...outcome,
        deniedTools: denied,
        ...(session?.sessionFile ? { sessionPath: session.sessionFile } : {}),
        ...(runDelivery ? { delivery: runDelivery } : {}),
      };
      try {
        mcpServers?.detach();
        session?.dispose();
      } finally {
        this.updateTask(task.id, (draft) => {
          draft.lastRun = run;
          delete draft.pendingRun;
        });
        // A one-shot task that asked to be removed after firing is gone now; a failed run stays,
        // so the person sees why and can run it again. A run started by hand before its moment
        // is not the firing: the task stays for it.
        if (
          task.deleteAfterRun &&
          task.schedule.kind === "once" &&
          Date.now() >= task.schedule.at &&
          outcome.status === "completed"
        ) {
          this.requireServices().settings.update((draft) => {
            draft.scheduledTasks = draft.scheduledTasks.filter((entry) => entry.id !== task.id);
          });
        }
        emit({ type: "settings_changed", scopes: ["scheduledTasks"] });
        emit({ type: "sessions_changed" });
      }
    }
  }

  /** The file of the saved session `idOrPath` names; only files in the session folder are found. */
  private findSessionPath(idOrPath: string): string | null {
    const { sessionDir } = this.requireServices().paths;
    const candidate = join(sessionDir, `${sessionRef(idOrPath)}.jsonl`);
    return existsSync(candidate) ? candidate : null;
  }

  /** Every saved session, newest first; files are read again only when they changed. */
  private savedSessions(): Promise<SavedSession[]> {
    const { sessionDir } = this.requireServices().paths;
    if (this.sessionInfoCache?.dir !== sessionDir)
      this.sessionInfoCache = new SessionInfoCache(sessionDir);
    return this.sessionInfoCache.list();
  }

  /** Whether the window (open or answering in the background) or a chat has this session open. */
  private sessionIsOpen(file: string): boolean {
    return (
      this.conversations().some((conversation) => conversation.session.sessionFile === file) ||
      [...this.chats.values()].some((chat) => chat.session.sessionFile === file)
    );
  }

  /** The chat whose current conversation `file` is, as its chat key; null for any other session. */
  private chatOfSession(file: string): string | null {
    for (const [key, current] of this.requireServices().chatSessions.entries())
      if (current === file) return key;
    return null;
  }

  /** Sends a run's result to a chat; how it went, in the words of `TaskRun.delivery`. */
  private async pushToChat(
    chatKey: string,
    taskName: string,
    text: string,
    taskId: string,
  ): Promise<string> {
    try {
      await this.deliverToPeer(chatKey, taskName, text, taskId);
      return "sent";
    } catch (error) {
      return `failed: ${errorMessage(error)}`;
    }
  }

  /**
   * Adds a run's result to the conversation it belongs to, through the session that has it open
   * when there is one. When that conversation is a chat's, the text is also sent to the chat:
   * written to the file alone it would never reach the person's phone. Returns how it went, in
   * the words of `TaskRun.delivery`, or null when the conversation is gone.
   */
  private async commitToOriginSession(
    sessionId: string,
    origin: string | undefined,
    taskName: string,
    text: string,
    taskId: string,
  ): Promise<string | null> {
    const { paths, chatSessions } = this.requireServices();
    let file = this.findSessionPath(sessionId) ?? (origin ? this.findSessionPath(origin) : null);
    if (!file && origin) {
      for (const [key, current] of chatSessions.entries()) {
        if (key === origin || current.includes(origin)) {
          file = current;
          break;
        }
      }
    }
    if (!file || !existsSync(file)) return null;

    const messageText = `⏰ ${taskName}\n\n${text}`;
    const assistantMessage: AssistantMessage = {
      role: "assistant",
      content: [{ type: "text", text: messageText }],
      api: "openai-codex",
      provider: "scheduled",
      model: "scheduled-task",
      usage: {
        input: 0,
        output: 0,
        cacheRead: 0,
        cacheWrite: 0,
        totalTokens: 0,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
      },
      stopReason: "stop",
      timestamp: Date.now(),
    };
    const append = (): void => {
      // Looked up when it is written: the conversation may have been closed while this waited.
      const conversation = this.conversations().find((entry) => entry.session.sessionFile === file);
      const chat = [...this.chats.values()].find((entry) => entry.session.sessionFile === file);
      if (conversation) {
        conversation.session.sessionManager.appendMessage(assistantMessage);
        conversation.transcript.load(branchEntries(conversation.session.sessionManager));
        if (conversation === this.open) emit({ type: "snapshot", snapshot: this.snapshot() });
      } else if (chat) {
        chat.session.sessionManager.appendMessage(assistantMessage);
      } else {
        SessionManager.open(file, paths.sessionDir).appendMessage(assistantMessage);
      }
      emit({ type: "sessions_changed" });
    };
    const send = (): Promise<string> => {
      const chatKey =
        this.chatOfSession(file) ?? (origin && this.channelFor(origin) ? origin : null);
      return chatKey
        ? this.pushToChat(chatKey, taskName, text, taskId)
        : Promise.resolve("session");
    };
    const live = (
      this.conversations().find((entry) => entry.session.sessionFile === file) ??
      [...this.chats.values()].find((entry) => entry.session.sessionFile === file)
    )?.session;
    // In the middle of a turn the message would land between a tool call and its result (an
    // approval can be waiting there), so it is written only once the answer has ended. A turn
    // that goes on and on does not hold the task queue: the result is then written whenever it
    // ends, and the run is recorded as `session`.
    if (live?.isStreaming) {
      const idle = live.waitForIdle().then(
        () => true,
        () => true,
      );
      const waited = Promise.withResolvers<boolean>();
      const timer = setTimeout(() => waited.resolve(false), COMMIT_IDLE_WAIT_MS);
      let ended: boolean;
      try {
        ended = await Promise.race([idle, waited.promise]);
      } finally {
        clearTimeout(timer);
      }
      if (!ended) {
        void idle.then(() => {
          if (this.disposed) return;
          try {
            append();
          } catch (error) {
            console.error(error);
            return;
          }
          void send();
        });
        return "session";
      }
    }
    append();
    return send();
  }

  /**
   * Delivers a scheduled run's result to a chat. `home` goes to the paired owner (Telegram first,
   * else Zalo); a peer key like `telegram:123` goes to that configured chat, and `zalo:<id>` to
   * the paired Zalo owner.
   */
  private async deliverToPeer(
    peer: string,
    taskName: string,
    text: string,
    taskId: string,
  ): Promise<void> {
    const message = `⏰ ${taskName}\n\n${text}`;
    // Record the delivery before sending, so a crash can be recovered.
    const deliveryId = randomUUID();
    this.saveDelivery({ id: deliveryId, peer, message, sent: false, taskId, at: Date.now() });
    this.deliveriesInFlight.add(deliveryId);
    try {
      await this.deliverText(peer, message);
      this.markDeliverySent(deliveryId);
    } catch (error) {
      // The chat app may be back in a few minutes; the message is sent again without a restart.
      this.watchDeliveries();
      throw error;
    } finally {
      this.deliveriesInFlight.delete(deliveryId);
    }
  }

  private watchDeliveries(): void {
    this.redeliverTimer ??= setInterval(
      () => void this.redeliverPending(true),
      REDELIVER_MS,
    ).unref();
  }

  // Delivery ledger: a JSON file of pending/sent deliveries for crash recovery.
  private deliveryLedgerPath(): string {
    return join(this.requireServices().paths.agentDir, "deliveries.json");
  }

  private loadDeliveries(): DeliveryEntry[] {
    try {
      return JSON.parse(readFileSync(this.deliveryLedgerPath(), "utf8")) as DeliveryEntry[];
    } catch {
      return [];
    }
  }

  private saveDeliveries(deliveries: DeliveryEntry[]): void {
    try {
      writeFileSync(this.deliveryLedgerPath(), JSON.stringify(deliveries, null, 2), {
        mode: 0o600,
      });
    } catch {
      // Best effort.
    }
  }

  private saveDelivery(entry: DeliveryEntry): void {
    const deliveries = this.loadDeliveries();
    deliveries.push(entry);
    // Keep only the last 100 entries.
    this.saveDeliveries(deliveries.slice(-100));
  }

  private markDeliverySent(id: string): void {
    const deliveries = this.loadDeliveries();
    const entry = deliveries.find((d) => d.id === id);
    if (entry) entry.sent = true;
    this.saveDeliveries(deliveries);
  }

  /**
   * Re-sends deliveries that were recorded but never confirmed as sent: all of them at start,
   * and every few minutes those of the last day (`recentOnly`), until none of those is left.
   */
  private async redeliverPending(recentOnly = false): Promise<void> {
    if (this.redelivering) return;
    this.redelivering = true;
    try {
      await this.resendDeliveries(recentOnly);
    } finally {
      this.redelivering = false;
    }
    const waiting = this.loadDeliveries().some((entry) => !entry.sent && this.isRecent(entry));
    if (waiting && !this.disposed) this.watchDeliveries();
    else if (this.redeliverTimer) {
      clearInterval(this.redeliverTimer);
      this.redeliverTimer = null;
    }
  }

  private isRecent(entry: DeliveryEntry): boolean {
    return entry.at !== undefined && Date.now() - entry.at <= REDELIVER_WINDOW_MS;
  }

  private async resendDeliveries(recentOnly: boolean): Promise<void> {
    const deliveries = this.loadDeliveries();
    const pending = deliveries.filter(
      (d) => !d.sent && !this.deliveriesInFlight.has(d.id) && (!recentOnly || this.isRecent(d)),
    );
    for (const entry of pending) {
      try {
        await this.deliverText(entry.peer, entry.message);
        this.markDeliverySent(entry.id);
        // The run said "failed: …" when it gave up; the message did arrive after all.
        const { taskId } = entry;
        if (taskId)
          this.updateTask(taskId, (task) => {
            if (task.lastRun?.delivery?.startsWith("failed")) task.lastRun.delivery = "sent";
          });
      } catch {
        // Will retry on next start.
      }
    }
  }

  // -------------------------------------------------------------------------------------------
  // Background service and chat channels
  // -------------------------------------------------------------------------------------------

  private requireRemote(): RemoteAccessControl {
    if (!this.remote) throw new Error(t("remote.unavailable"));
    return this.remote;
  }

  private async setServiceInstalled(installed: boolean): Promise<ServiceStatus> {
    if (installed) await this.service.install();
    else await this.service.uninstall();
    const status = await this.service.status();
    emit({ type: "settings_changed", scopes: ["background"] });
    return status;
  }

  /** Finds a task by name (case-insensitive); throws when none or several match. */
  private findTaskByName(name: string): ScheduledTask {
    const lower = name.toLowerCase();
    const matches = this.requireServices()
      .settings.get()
      .scheduledTasks.filter((task) => task.name.toLowerCase() === lower);
    if (matches.length === 0) throw new Error(t("scheduler.errors.notFound"));
    if (matches.length > 1) throw new Error(`Several tasks match "${name}"; use the exact name.`);
    return matches[0];
  }

  /** The host `schedule_manage` talks to; `scope` decides the agent and workspace of new tasks. */
  private scheduleHost(scope: SessionScope, sessionManager: SessionManager): ScheduleHost {
    return {
      currentSessionId: () => {
        const file = sessionManager.getSessionFile();
        return file ? sessionRef(file) : null;
      },
      create: (input) => {
        // A task made in a chat answers in that chat unless the model said otherwise: left in
        // its own conversation, the result would never reach the person's phone. A `current`
        // run already writes into this chat's conversation, which sends it too.
        const delivery: ScheduleDelivery | undefined =
          input.delivery ??
          (scope.chatKey && input.target?.mode !== "current"
            ? { to: "peer", peer: scope.chatKey }
            : undefined);
        const task = this.saveScheduledTask({
          ...input,
          ...(delivery ? { delivery } : {}),
          agentId: scope.agent().id,
          workspaceId: scope.workspace().id,
          ...(scope.chatKey ? { origin: scope.chatKey } : {}),
        });
        return { name: task.name, nextRun: task.nextRun };
      },
      list: (): TaskListEntry[] =>
        this.listScheduledTasks().map((task) => ({
          name: task.name,
          schedule: formatSchedule(task.schedule),
          enabled: task.enabled,
          nextRun: task.nextRun,
          lastStatus: task.lastRun?.status,
        })),
      update: (name, patch) => {
        const existing = this.findTaskByName(name);
        this.saveScheduledTask({
          ...existing,
          ...patch,
          id: existing.id,
          name: patch.name ?? existing.name,
        });
      },
      pause: (name) => this.setScheduledTaskEnabled(this.findTaskByName(name).id, false),
      resume: (name) => this.setScheduledTaskEnabled(this.findTaskByName(name).id, true),
      runNow: (name) => this.runScheduledTaskNow(this.findTaskByName(name).id),
      remove: (name) => this.deleteScheduledTask(this.findTaskByName(name).id),
    };
  }

  private requireChatApps(): NonNullable<typeof this.chatApps> {
    if (!this.chatApps) throw new Error(t("app.starting"));
    return this.chatApps;
  }

  /** Every account of every chat app, Telegram first; empty until the services are ready. */
  private channelServices(): ChannelService[] {
    return this.chatApps
      ? [...this.chatApps.telegram.services(), ...this.chatApps.zalo.services()]
      : [];
  }

  /** The account a chat key (`telegram:123`, `telegram:work:123`) or delivery target belongs to. */
  private channelFor(key: string): ChannelService | undefined {
    return findChannel(this.channelServices(), key);
  }

  /**
   * Sends text to a delivery target on the chat app that owns it. `home` is the first paired
   * owner's chat; with nobody paired it goes to the first app, whose error says what to set up.
   */
  private deliverText(peer: string, text: string): Promise<void> {
    const channel =
      peer === "home"
        ? (this.channelFor(this.homePeer()?.key ?? "") ?? this.channelServices()[0])
        : this.channelFor(peer);
    if (!channel) return Promise.reject(new Error(`Unknown delivery target: ${peer}`));
    return channel.deliver(peer, text);
  }

  /**
   * Label, agent, and workspace of a chat (key `telegram:<id>`, `telegram:<account>:<id>` or `zalo:<id>`). Workspace: what the
   * person picked in the chat with `/workspace`, else the channel's own choice in Settings. Agent:
   * what they picked with `/agent`, else the one pinned for the channel, else the workspace's own
   * agent, else the built-in one. A pick whose agent or workspace was deleted is ignored.
   */
  private channelOf(chatKey: string): { label: string; agentId: string; workspaceId: string } {
    const channel = this.channelFor(chatKey);
    if (!channel) throw new Error(`Unknown chat channel: ${chatKey}`);
    const { settings, chatSessions } = this.requireServices();
    const { agents, workspaces } = settings.get();
    const pick = chatSessions.choice(chatKey);
    const known = (id: string) => agents.some((agent) => agent.id === id);
    const summary = channel.summary();
    const workspaceId =
      pick.workspaceId && workspaces.some((workspace) => workspace.id === pick.workspaceId)
        ? pick.workspaceId
        : summary.workspaceId;
    const workspace = findWorkspace(workspaces, workspaceId);
    return {
      label: channel.label,
      agentId: chatAgentId(
        [pick.agentId, summary.agentId, workspace.agentId],
        known,
        DEFAULT_AGENT_ID,
      ),
      workspaceId,
    };
  }

  private chatOptions(chatKey: string): ChatChoices {
    const { agents, workspaces } = this.requireServices().settings.get();
    const channel = this.channelOf(chatKey);
    return {
      agents: agents.map((agent) => ({ id: agent.id, label: `${agent.icon} ${agent.name}` })),
      workspaces: workspaces.map((workspace) => ({
        id: workspace.id,
        label: `${workspace.icon} ${workspace.name}`,
      })),
      // A deleted default falls back to the built-in one when the session opens.
      agentId: findAgent(agents, channel.agentId).id,
      workspaceId: findWorkspace(workspaces, channel.workspaceId).id,
    };
  }

  /** Models that can run, or the thinking levels of the chat's current model. */
  private chatPickOptions(chatKey: string, kind: ChatPickKind): Promise<ChatPick> {
    if (this.turnsPending.has(chatKey)) throw new Error(t("conversations.waitForAnswer"));
    return this.chatQueue.run(chatKey, async () => {
      const { session } = await this.chatSession(chatKey);
      if (kind === "thinking") {
        if (!session.model || !session.supportsThinking()) return { options: [], currentId: null };
        return {
          options: session
            .getAvailableThinkingLevels()
            .map((level) => ({ id: level, label: level })),
          currentId: session.thinkingLevel,
        };
      }
      const models = await availableModels(this.requireServices().runtime, this.gatewayIds);
      const current = session.model;
      return {
        options: models
          .filter((model) => !model.needsKey)
          .map((model) => ({
            id: modelPickId(model),
            label: `${model.name} · ${model.providerName}`,
          })),
        currentId: current
          ? modelPickId({ provider: current.provider, modelId: current.id })
          : null,
      };
    });
  }

  /** Changes the model or thinking level of this chat's conversation (not the app's defaults). */
  private chatPick(chatKey: string, kind: ChatPickKind, id: string): Promise<void> {
    if (this.turnsPending.has(chatKey)) throw new Error(t("conversations.waitForAnswer"));
    return this.chatQueue.run(chatKey, async () => {
      const { session } = await this.chatSession(chatKey);
      if (kind === "thinking") {
        const levels: readonly string[] = session.supportsThinking()
          ? session.getAvailableThinkingLevels()
          : [];
        if (!levels.includes(id))
          throw new Error(t("settings.unknownThinkingLevel", { level: id }));
        session.setThinkingLevel(id as ThinkingLevel);
        return;
      }
      const { runtime } = this.requireServices();
      const ref = parseModelPickId(id);
      let model = ref ? findAvailable(runtime, ref) : undefined;
      if (ref && !model) {
        await runtime.getAvailable();
        model = findAvailable(runtime, ref);
      }
      if (!model) throw new Error(t("models.notAvailableInSettings"));
      await session.setModel(model);
    });
  }

  /** A new agent continues the conversation; a new workspace starts a new one. */
  private chooseForChat(
    chatKey: string,
    choice: { agentId?: string; workspaceId?: string },
  ): Promise<void> {
    return this.chatQueue.run(chatKey, async () => {
      const { settings, paths, chatSessions, runtime } = this.requireServices();
      const { agents, workspaces } = settings.get();
      if (choice.agentId !== undefined && !agents.some((agent) => agent.id === choice.agentId))
        throw new Error(t("channels.telegram.unknownAgent"));
      if (
        choice.workspaceId !== undefined &&
        !workspaces.some((workspace) => workspace.id === choice.workspaceId)
      )
        throw new Error(t("channels.telegram.unknownWorkspace"));
      const now = this.chatOptions(chatKey);
      const agentId =
        choice.agentId !== undefined && choice.agentId !== now.agentId ? choice.agentId : undefined;
      const workspaceId =
        choice.workspaceId !== undefined && choice.workspaceId !== now.workspaceId
          ? choice.workspaceId
          : undefined;
      if (agentId === undefined && workspaceId === undefined) return;
      chatSessions.setChoice(chatKey, {
        ...(agentId !== undefined && { agentId }),
        ...(workspaceId !== undefined && { workspaceId }),
      });
      // The next turn opens the session again with the new pick.
      this.closeChat(chatKey);
      if (workspaceId !== undefined) {
        chatSessions.drop(chatKey);
        return;
      }
      const file = chatSessions.get(chatKey);
      if (agentId !== undefined && file && existsSync(file)) {
        // As in the window, the conversation moves to the new agent and to its model, if it has one.
        const manager = SessionManager.open(file, paths.sessionDir);
        manager.appendCustomEntry(AGENT_ENTRY_TYPE, { agentId });
        const model = findAvailable(runtime, findAgent(agents, agentId).model);
        if (model) manager.appendModelChange(model.provider, model.id);
      }
    });
  }

  /** The chat's session, built on the chat's saved conversation or a new one. */
  private async chatSession(chatKey: string): Promise<ChatSession> {
    const channel = this.channelOf(chatKey);
    const existing = this.chats.get(chatKey);
    if (existing) {
      if (
        existing.agentId === channel.agentId &&
        existing.workspaceId === channel.workspaceId &&
        !this.deletedFiles.has(existing.session.sessionFile ?? "")
      ) {
        // Edits to the agent's tools apply from the next turn, as in the window.
        this.applyActiveTools(
          existing.session,
          this.chatScope(existing, chatKey, existing.mcpServers),
        );
        return existing;
      }
      this.closeChat(chatKey);
    }
    const chat = await this.openChat(chatKey, channel);
    const file = chat.session.sessionFile;
    this.chats.set(chatKey, chat);
    if (file && this.deletedFiles.has(file)) {
      // Deleted while it was opening, and building the session may have written it again.
      this.closeChat(chatKey);
      rmSync(file, { force: true });
      return this.chatSession(chatKey);
    }
    this.chatUsed.set(chatKey, Date.now());
    this.chatSweep ??= setInterval(() => this.releaseIdleChats(), CHAT_SWEEP_MS).unref();
    return chat;
  }

  /** Agent and workspace are read from settings on use, so edits and deletions apply live. */
  private chatScope(
    chat: Pick<ChatRuntime, "turn" | "pending" | "cancelQuestions" | "research"> & {
      agentId: string;
      workspaceId: string;
    },
    chatKey: string,
    mcpServers: McpRegistrations,
  ): SessionScope {
    const { settings } = this.requireServices();
    const agent = () => findAgent(settings.get().agents, chat.agentId);
    // The paired owner's own chat sees everything; any other chat sees only itself, and other
    // people may talk in it, so its tools ask the owner (off while nobody is paired).
    const chatAccess = (): ChatAccess => {
      const ownerKey = this.channelFor(chatKey)?.summary().ownerKey ?? null;
      return ownerKey === chatKey ? "owner" : ownerKey === null ? "unpaired" : "members";
    };
    return {
      agent,
      chatKey,
      workspace: () => findWorkspace(settings.get().workspaces, chat.workspaceId),
      mcpServers,
      approvalGate: this.gateFor({
        agent,
        ask: (request) => this.askInChat(chat, request),
        chatAccess,
        chatKey,
      }),
      chatAccess,
      askUser: (call, signal) => this.askQuestionInChat(chat, call, signal),
      systemNote: { section: "channel", text: channelNote(this.channelOf(chatKey).label) },
      surface: { kind: "chat", label: `a ${this.channelOf(chatKey).label} chat (${chatKey})` },
      get visibility() {
        return chatAccess() === "owner" ? "all" : "self";
      },
      // Only the owner's own chat researches; its run lives on the chat for the duration of
      // `runResearch`.
      research: this.chatResearchHost(chat),
    };
  }

  private async openChat(
    chatKey: string,
    channel: { label: string; agentId: string; workspaceId: string },
  ): Promise<ChatSession> {
    const { settings, paths, mcpConfig, chatSessions } = this.requireServices();
    const agent = findAgent(settings.get().agents, channel.agentId);
    const workspace = findWorkspace(settings.get().workspaces, channel.workspaceId);
    const cwd = this.workspaceFor(workspace);
    const file = chatSessions.get(chatKey);
    let manager: SessionManager;
    if (file && existsSync(file) && !this.deletedFiles.has(file)) {
      manager = SessionManager.open(file, paths.sessionDir);
      if (manager.getCwd() !== cwd) manager = SessionManager.open(file, paths.sessionDir, cwd);
    } else {
      manager = SessionManager.create(cwd, paths.sessionDir);
      manager.appendCustomEntry(AGENT_ENTRY_TYPE, { agentId: agent.id });
      manager.appendCustomEntry(ORIGIN_ENTRY_TYPE, { kind: "chat" });
      manager.appendSessionInfo(channelTitle(channel.label, new Date(), currentLanguage()));
    }
    const mcpServers = new McpRegistrations(mcpConfig, (name) =>
      this.usesServer(findAgent(settings.get().agents, agent.id), workspace.id, name),
    );
    const runtime: ChatRuntime & { agentId: string; workspaceId: string } = {
      turn: null,
      pending: new Set(),
      cancelQuestions: new Set(),
      stopped: false,
      toolCalls: 0,
      research: null,
      agentId: agent.id,
      workspaceId: workspace.id,
    };
    const session = await this.buildSession(
      manager,
      manager.buildSessionContext().model,
      this.chatScope(runtime, chatKey, mcpServers),
    );
    if (!session.model) {
      mcpServers.detach();
      session.dispose();
      throw new Error(t("models.noneChosen"));
    }
    // The agent's MCP servers connect in the background; wait a little for them to settle.
    if (mcpServers.hasServers()) await this.mcpReady(session);
    const unsubscribe = session.subscribe((event) => this.onChatEvent(runtime, event));
    return Object.assign(runtime, { session, mcpServers, unsubscribe });
  }

  /** Streams the turn in progress to its channel. */
  private onChatEvent(chat: ChatRuntime, event: AgentSessionEvent): void {
    const turn = chat.turn;
    if (!turn) return;
    try {
      switch (event.type) {
        case "message_update":
          if (event.message.role === "assistant") {
            const live = assistantText(event.message);
            turn.hooks.onText(turn.done && live ? `${turn.done}\n\n${live}` : turn.done || live);
          }
          break;
        case "message_end":
          if (event.message.role === "assistant") {
            const text = assistantText(event.message);
            if (text) turn.done = turn.done ? `${turn.done}\n\n${text}` : text;
            turn.reply = event.message;
          }
          break;
        case "tool_execution_start":
          chat.toolCalls += 1;
          turn.hooks.onTool(describeToolCall(event.toolName, event.args ?? {}).title);
          break;
        case "tool_execution_end":
          this.noteOpenedPages(this.chatResearchHost(chat), event);
          break;
      }
    } catch (error) {
      // A channel that fails to show progress must not break the turn.
      console.error("Chat channel callback failed:", error);
    }
  }

  /** Gate `ask` of a chat: the person answers in the chat; with nobody to ask, deny. */
  private askInChat(chat: Pick<ChatRuntime, "turn" | "pending">, request: ApprovalRequest) {
    const hooks = chat.turn?.hooks;
    if (!hooks) return Promise.resolve(false);
    const { promise, resolve } = Promise.withResolvers<boolean>();
    chat.pending.add(resolve);
    const settle = (approved: boolean) => {
      if (chat.pending.delete(resolve)) resolve(approved);
    };
    try {
      hooks.askApproval(request).then(settle, () => settle(false));
    } catch {
      settle(false);
    }
    return promise;
  }

  /** `ask_user` of a chat: the person answers in the chat; with nobody to ask, skip. */
  private askQuestionInChat(
    chat: Pick<ChatRuntime, "turn" | "cancelQuestions">,
    call: { toolCallId: string; questions: Question[]; plan?: string },
    signal?: AbortSignal,
  ): Promise<QuestionAnswer[] | null> {
    const hooks = chat.turn?.hooks;
    if (!hooks || signal?.aborted) return Promise.resolve(null);
    const request: QuestionRequest = {
      requestId: randomUUID(),
      toolCallId: call.toolCallId,
      questions: call.questions,
      ...(call.plan ? { plan: call.plan } : {}),
    };
    const { promise, resolve } = Promise.withResolvers<QuestionAnswer[] | null>();
    const settle = (answers: QuestionAnswer[] | null) => {
      if (!chat.cancelQuestions.delete(cancel)) return;
      signal?.removeEventListener("abort", cancel);
      resolve(answers);
    };
    const cancel = () => settle(null);
    chat.cancelQuestions.add(cancel);
    signal?.addEventListener("abort", cancel, { once: true });
    try {
      hooks.askQuestion(request).then(settle, () => settle(null));
    } catch {
      settle(null);
    }
    return promise;
  }

  private denyChatApprovals(chat: Pick<ChatRuntime, "pending" | "cancelQuestions">): void {
    for (const resolve of chat.pending) resolve(false);
    chat.pending.clear();
    for (const cancel of [...chat.cancelQuestions]) cancel();
  }

  /**
   * Stops and releases every chat that has `file` open, so none of them writes a deleted
   * conversation back; the chat's next message starts a new one.
   */
  private async closeChatsHolding(file: string): Promise<void> {
    // Marked before any wait, so a queued or still-opening turn starts a new conversation.
    this.deletedFiles.add(file);
    for (const [chatKey, chat] of this.chats) {
      if (chat.session.sessionFile !== file) continue;
      await this.abortChat(chatKey);
      this.closeChat(chatKey);
    }
  }

  /** Releases the chat's session (the conversation stays on disk). */
  /**
   * Chats keep their session between messages, with the skills and connections it loaded. After a
   * plugin change, the chats that are not answering are closed, so their next message opens them
   * with what the plugins now allow.
   */
  private refreshIdleChats(): void {
    for (const [chatKey, chat] of [...this.chats]) if (chat.turn === null) this.closeChat(chatKey);
  }

  private closeChat(chatKey: string): void {
    const chat = this.chats.get(chatKey);
    if (!chat) return;
    this.chats.delete(chatKey);
    this.chatUsed.delete(chatKey);
    this.denyChatApprovals(chat);
    chat.unsubscribe();
    chat.mcpServers.detach();
    chat.session.dispose();
    if (this.chats.size === 0 && this.chatSweep) {
      clearInterval(this.chatSweep);
      this.chatSweep = null;
    }
  }

  private releaseIdleChats(): void {
    for (const chatKey of idleChats(this.chatUsed, (key) => this.chatQueue.busy(key), Date.now())) {
      // Queued behind any turn that started since, which then keeps the session.
      this.chatQueue
        .run(chatKey, async () => {
          if (Date.now() - (this.chatUsed.get(chatKey) ?? 0) >= CHAT_IDLE_MS)
            this.closeChat(chatKey);
        })
        .catch(() => undefined);
    }
  }

  /**
   * Runs a research run in a chat (`/research`): the agent plans, asks the person to confirm the
   * plan through the chat, then works turn after turn by itself until the final report is saved,
   * the run waits or pauses, or `/stop` ends it. The channel sends the report files from the
   * result. Only the owner's own private chat.
   */
  private async runChatResearch(
    chatKey: string,
    input: { question: string; depth: ResearchDepth; sender?: ChannelInput["sender"] },
    hooks: TurnHooks,
  ): Promise<ResearchResult> {
    const ownerKey = this.channelFor(chatKey)?.summary().ownerKey ?? null;
    if (ownerKey !== chatKey) throw new Error(t("research.ownerOnly"));
    const question = input.question.trim();
    if (!question) throw new Error(t("research.empty"));
    if (question.length > MAX_RESEARCH_QUESTION_LENGTH)
      throw new Error(t("research.tooLong", { max: MAX_RESEARCH_QUESTION_LENGTH }));
    let chat: ChatSession;
    try {
      chat = await this.chatSession(chatKey);
    } catch (error) {
      return { text: "", status: "error", error: errorMessage(error), report: null };
    }
    if (chat.turn || chat.research?.status === "active")
      return { text: "", status: "error", error: t("research.exists"), report: null };
    const run: ResearchState = {
      question,
      depth: input.depth,
      status: "active",
      phase: "planning",
      stalled: false,
      turns: 0,
      visited: [],
      sources: [],
      report: null,
      htmlSaved: false,
      ownedFiles: [],
      folder: null,
      notes: [],
      previous: this.existingPrevious(
        chat.session.sessionManager.getCwd(),
        readPreviousResearch(chat.session.sessionManager),
      ),
    };
    chat.research = run;
    chat.stopped = false;
    chat.turn = { hooks, done: "" };
    // Give the session the research tools, now that a run is active.
    this.applyActiveTools(chat.session, this.chatScope(chat, chatKey, chat.mcpServers));
    try {
      // The question starts it; the agent then continues on its own until the report is saved.
      chat.toolCalls = 0;
      await chat.session.prompt(question, {});
      await chat.session.waitForIdle();
      let capped = false;
      while (run.status === "active" && !chat.stopped) {
        const next = settleResearchTurn(run, {
          stopReason: lastReply(chat.session)?.stopReason,
          toolCalls: chat.toolCalls,
        });
        capped = next === "turnCap";
        if (next !== "continue") break;
        chat.toolCalls = 0;
        await chat.session.sendCustomMessage(
          {
            customType: RESEARCH_CONTINUE_TYPE,
            content: researchContinuation(run),
            display: false,
          },
          { triggerTurn: true },
        );
        await chat.session.waitForIdle();
      }
      if (chat.stopped && run.status === "active") run.status = "paused";
      // A finished run is recorded in the chat, so the next `/research` there can build on it.
      if (run.status === "done")
        chat.session.sessionManager.appendCustomEntry(RESEARCH_ENTRY_TYPE, researchEntry(run));
      const { chatSessions } = this.requireServices();
      const file = chat.session.sessionFile;
      if (file && existsSync(file)) chatSessions.set(chatKey, file);
      const cwd = chat.session.sessionManager.getCwd();
      const report =
        run.status === "done" && run.report
          ? {
              markdownPath: join(cwd, run.report.markdown),
              htmlPath: run.htmlSaved ? join(cwd, run.report.html) : null,
              markdownName: run.report.markdown,
              htmlName: run.htmlSaved ? run.report.html : null,
            }
          : null;
      const { status, error } = capped
        ? {
            status: "error" as const,
            error: t("research.turnCap", { max: MAX_RESEARCH_TURNS[run.depth] }),
          }
        : turnResult(lastReply(chat.session), chat.stopped, {
            failed: t("scheduler.errors.runFailed"),
            noAnswer: t("scheduler.errors.noAnswer"),
          });
      return { text: chat.turn.done, status, error, report };
    } catch (error) {
      return {
        text: chat.turn.done,
        status: chat.stopped ? "aborted" : "error",
        error: errorMessage(error),
        report: null,
      };
    } finally {
      chat.turn = null;
      chat.research = null;
      this.denyChatApprovals(chat);
      this.chatUsed.set(chatKey, Date.now());
      emit({ type: "sessions_changed" });
    }
  }

  private async chatTurn(
    chatKey: string,
    input: ChannelInput,
    hooks: TurnHooks,
  ): Promise<TurnResult> {
    const typed = input.text.trim();
    if (!typed && input.attachments.length === 0) return { text: "", status: "done" };
    // In a chat other people talk in, the model learns who wrote each message; the id cannot be
    // faked by a display name.
    const body = typed || ATTACHMENTS_ONLY_PROMPT;
    const text =
      input.sender && this.channelFor(chatKey)?.summary().ownerKey !== chatKey
        ? `[Message from ${input.sender.name} (id ${input.sender.id}${input.sender.owner ? ", the owner" : ""})]\n${body}`
        : body;
    let chat: ChatSession;
    try {
      chat = await this.chatSession(chatKey);
    } catch (error) {
      return { text: "", status: "error", error: errorMessage(error) };
    }
    const { chatSessions } = this.requireServices();
    chat.stopped = false;
    chat.turn = { hooks, done: "" };
    try {
      // Copy files and encode images before the run, so a bad attachment fails the turn.
      const message = await buildPrompt(
        text,
        input.attachments,
        chat.session.sessionManager.getCwd(),
      );
      if (chat.stopped) return { text: "", status: "aborted" };
      await chat.session.prompt(message.text, { images: message.images });
      await chat.session.waitForIdle();
      const file = chat.session.sessionFile;
      if (file && existsSync(file)) chatSessions.set(chatKey, file);
      return turnResult(chat.turn.reply, chat.stopped, {
        failed: t("scheduler.errors.runFailed"),
        noAnswer: t("scheduler.errors.noAnswer"),
      });
    } catch (error) {
      if (chat.stopped) return { text: "", status: "aborted" };
      return { text: "", status: "error", error: errorMessage(error) };
    } finally {
      chat.turn = null;
      this.denyChatApprovals(chat);
      this.chatUsed.set(chatKey, Date.now());
      emit({ type: "sessions_changed" });
    }
  }

  private async abortChat(chatKey: string): Promise<void> {
    const chat = this.chats.get(chatKey);
    if (!chat?.turn) return;
    chat.stopped = true;
    // Pending approvals block the run; deny them first or abort() would wait forever.
    this.denyChatApprovals(chat);
    await chat.session.abort();
  }

  private async newChat(chatKey: string): Promise<void> {
    await this.abortChat(chatKey);
    await this.chatQueue.run(chatKey, async () => {
      this.closeChat(chatKey);
      this.requireServices().chatSessions.drop(chatKey);
    });
  }

  // -------------------------------------------------------------------------------------------
  // Memory
  // -------------------------------------------------------------------------------------------

  /** Memory is on in Settings › Memory and for the agent. */
  private memoryOn(agent: AgentProfile): boolean {
    return (this.services?.settings.get().memoryEnabled ?? false) && agent.memory;
  }

  private setMemoryEnabled(enabled: boolean): MemoryView {
    const { settings } = this.requireServices();
    settings.update((draft) => {
      draft.memoryEnabled = enabled;
    });
    // Switching memory off drops the passes still waiting on the model; switching it back on
    // does not revive them.
    if (!enabled) this.memoryOff += 1;
    // The memory tools join or leave the active set; the notes follow with the next message.
    this.changed(["memory"], { tools: true });
    return this.memoryView();
  }

  private memoryView(): MemoryView {
    const { memory, settings } = this.requireServices();
    return { enabled: settings.get().memoryEnabled, entries: memory.entries() };
  }

  private saveMemoryEntry(id: string | undefined, input: NoteInput): MemoryEntry {
    const { memory } = this.requireServices();
    if (typeof input.workspaceId === "string") this.requireWorkspace(input.workspaceId);
    // A new note lands in `workspaceId` (null = every workspace); an edit keeps its place
    // unless the caller moves it.
    const result =
      id === undefined
        ? memory.add({ ...input, workspaceId: input.workspaceId ?? null })
        : memory.edit(id, input);
    if (!result.ok) throw new Error(t(`memory.problems.${result.problem}`));
    this.changed(["memory"], {});
    return result.entry;
  }

  /**
   * Reverses the changes of a background memory pass, newest first. A note the person (or a
   * later pass) changed since is left as it is now; a deleted note comes back unless its place
   * already holds it again.
   */
  private undoMemoryPass(passId: string): { undone: number } {
    const { memory } = this.requireServices();
    const changes = this.memoryPasses.get(passId);
    if (!changes) throw new Error(t("memory.problems.undoExpired"));
    this.memoryPasses.delete(passId);
    let undone = 0;
    for (const { before, after } of changes.toReversed()) {
      const current = after && memory.find(after.id);
      const unchanged =
        !!after &&
        !!current &&
        current.text === after.text &&
        current.tag === after.tag &&
        current.pinned === after.pinned &&
        current.workspaceId === after.workspaceId;
      if (after && !unchanged) continue;
      if (!before) {
        if (after && memory.remove(after.id)) undone += 1;
        continue;
      }
      if (!after) {
        // A note deleted and recreated since is left as it is now: restoring over it would only
        // rewrite the recreated note's tag and pin, since `add` reads the same text as itself.
        const key = noteKey(before.text);
        const recreated = memory
          .entries()
          .some((entry) => entry.workspaceId === before.workspaceId && noteKey(entry.text) === key);
        if (recreated) continue;
        if (memory.add(before).ok) undone += 1;
        continue;
      }
      const result = memory.edit(after.id, before);
      if (result.ok && result.status !== "same") undone += 1;
    }
    if (undone > 0) this.changed(["memory"], {});
    return { undone };
  }

  private deleteMemoryEntry(id: string): void {
    if (!this.requireServices().memory.remove(id)) throw new Error(t("memory.problems.missing"));
    this.changed(["memory"], {});
  }

  private clearMemory(): void {
    this.requireServices().memory.clear();
    this.changed(["memory"], {});
  }

  // -------------------------------------------------------------------------------------------
  // Guards
  // -------------------------------------------------------------------------------------------

  /** Session paths come from the renderer; only files inside the session folder are accepted. */
  private requireSessionPath(path: string): string {
    const sessionDir = resolve(this.requireServices().paths.sessionDir);
    const target = resolve(path);
    const inside = relative(sessionDir, target);
    if (
      !inside ||
      inside.startsWith("..") ||
      inside.includes(`..${sep}`) ||
      !target.endsWith(".jsonl")
    )
      throw new Error(t("conversations.notInHistory"));
    return target;
  }

  private requireWorkspace(id: string): WorkspaceProfile {
    const workspace = this.requireServices()
      .settings.get()
      .workspaces.find((entry) => entry.id === id);
    if (!workspace) throw new Error(t("workspaces.notFound"));
    return workspace;
  }

  private requireAgent(id: string): AgentProfile {
    const agent = this.requireServices()
      .settings.get()
      .agents.find((entry) => entry.id === id);
    if (!agent) throw new Error(t("agents.notFound"));
    return agent;
  }

  private pluginAccess(agentId: string, workspaceId: string) {
    return this.requireServices().plugins.access(agentId, workspaceId);
  }

  /** A plugin's connection follows where the plugin is used; any other, the agent's list. */
  private usesServer(agent: AgentProfile, workspaceId: string, name: string): boolean {
    return (
      this.pluginAccess(agent.id, workspaceId).server(name) ??
      (agent.mcpServers === null || agent.mcpServers.includes(name))
    );
  }

  /** MCP commands reach only the servers the open conversation's agent connects to. */
  private requireUsedServer(name: string): void {
    if (!this.mcpServers.uses(name))
      throw new Error(
        t("agents.notUsingServer", { agent: this.currentAgent().name, server: name }),
      );
  }

  private requireSession(): AgentSession {
    if (!this.session) throw new Error(t("app.starting"));
    return this.session;
  }

  private requireServices(): Services {
    if (!this.services) throw new Error(t("app.starting"));
    return this.services;
  }
}

function appSettings(store: SettingsStore): AppSettings {
  const {
    defaultModel,
    fastModel,
    shellEnabled,
    yoloMode,
    language,
    toolPolicies,
    disabledSkills,
    activeAgentId,
    thinkingLevel,
    notifications,
    tray,
    shortcutEnabled,
    shortcut,
  } = store.get();
  return {
    defaultModel,
    fastModel,
    shellEnabled,
    yoloMode,
    language,
    notifications,
    tray,
    shortcutEnabled,
    shortcut,
    toolPolicies,
    disabledSkills,
    activeAgentId,
    thinkingLevel,
  };
}

/** Id of a model in `/model`'s list; the provider and model id may contain any character. */
function modelPickId(ref: ModelRef): string {
  return JSON.stringify([ref.provider, ref.modelId]);
}

function parseModelPickId(id: string): ModelRef | null {
  try {
    const parsed: unknown = JSON.parse(id);
    if (
      Array.isArray(parsed) &&
      parsed.length === 2 &&
      typeof parsed[0] === "string" &&
      typeof parsed[1] === "string"
    )
      return { provider: parsed[0], modelId: parsed[1] };
  } catch {
    // Not one of our ids.
  }
  return null;
}

/** Agent recorded on the conversation's branch (the latest `pp-agent` entry), if any. */
function conversationAgentId(manager: SessionManager): string | null {
  const branch = manager.getBranch();
  for (let index = branch.length - 1; index >= 0; index -= 1) {
    const entry = branch[index];
    if (entry?.type !== "custom" || entry.customType !== AGENT_ENTRY_TYPE) continue;
    const data = entry.data as { agentId?: unknown } | undefined;
    if (typeof data?.agentId === "string") return data.agentId;
  }
  return null;
}

function sameList(a: readonly string[] | null, b: readonly string[] | null): boolean {
  if (a === null || b === null) return a === b;
  return a.length === b.length && a.every((name) => b.includes(name));
}

/**
 * What to apply to the open conversation when its agent changes from `before` to `after`:
 * `switched` when the conversation moved to another agent, else the same agent was edited.
 */
function agentChanges(
  before: AgentProfile,
  after: AgentProfile,
  switched: boolean,
): Partial<PendingChanges> {
  return {
    mcp: switched || !sameList(before.mcpServers, after.mcpServers),
    tools: !sameList(before.tools, after.tools) || before.memory !== after.memory,
    reload: switched || !sameList(before.skills, after.skills),
    agentModel:
      after.model !== null &&
      (switched ||
        before.model?.provider !== after.model.provider ||
        before.model.modelId !== after.model.modelId),
  };
}

/** Trimmed, de-duplicated models with only sensible numbers kept. */
function cleanGatewayModels(models: readonly GatewayModel[]): GatewayModel[] {
  const seen = new Set<string>();
  const clean: GatewayModel[] = [];
  for (const model of models) {
    const id = model.id.trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const entry: GatewayModel = { id };
    const name = model.name?.trim();
    if (name && name !== id) entry.name = name;
    if (model.reasoning !== undefined) entry.reasoning = model.reasoning;
    if (model.images !== undefined) entry.images = model.images;
    if (model.contextWindow && model.contextWindow > 0)
      entry.contextWindow = Math.round(model.contextWindow);
    if (model.maxTokens && model.maxTokens > 0) entry.maxTokens = Math.round(model.maxTokens);
    clean.push(entry);
  }
  if (clean.length === 0) throw new Error(t("gateways.modelRequired"));
  return clean;
}

export type {
  BrowserBridge,
  ComputerBridge,
  HostEnvironment,
  HostOutput,
  RemoteAccessControl,
  ServiceControl,
  VaultBackend,
} from "./host-io.ts";
export { PairingGuard, type PairingResult } from "./channels/shared/pairing.ts";
/** Backend texts in the app's language, for the daemon's own messages. */
export { t as translate } from "./i18n.ts";
export type * from "./channels/types.ts";
