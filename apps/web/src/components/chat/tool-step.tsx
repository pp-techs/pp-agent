import {
  DELEGATE_TASK_TOOL,
  type ApprovalRequest,
  type ChatPart,
  type ComputerApp,
  type ComputerToolAction,
  type HelperProgress,
} from "@workspace/shared";
import { Button } from "@workspace/ui/components/button";
import { CodeBlock, CodeBlockContent } from "@workspace/ui/components/code-block";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@workspace/ui/components/item";
import {
  TraceCollapsible,
  TraceCollapsibleContent,
  TraceCollapsibleTrigger,
  TraceDescription,
  TraceIcon,
  TraceLine,
  TraceTitle,
} from "@workspace/ui/components/trace";
import {
  ArrowUpRightIcon,
  BanIcon,
  BlocksIcon,
  BotIcon,
  BrainIcon,
  CalendarClockIcon,
  ClockIcon,
  CodeIcon,
  FileTextIcon,
  FolderOpenIcon,
  GlobeIcon,
  HistoryIcon,
  LinkIcon,
  ListChecksIcon,
  BookOpenIcon,
  type LucideIcon,
  MessageCircleQuestionIcon,
  MonitorIcon,
  SaveIcon,
  SearchIcon,
  ShieldQuestionIcon,
  TargetIcon,
  WrenchIcon,
} from "lucide-react";
import type { TFunction } from "i18next";
import { useTranslation } from "react-i18next";

import { useChatThread } from "@/components/chat/chat-thread-context";
import { HelperStatusIcon } from "@/components/chat/helper-status";
import { parseWebSearchResults, type WebSearchHit } from "@/components/chat/sources-trace";
import { appLabel } from "@/lib/app-label";
import { mayRun } from "@/lib/bridge";
import { sourceHost } from "@/lib/research";

type ToolPart = Extract<ChatPart, { type: "tool" }>;

const ICONS: Record<string, LucideIcon> = {
  read: FileTextIcon,
  read_document: FileTextIcon,
  ls: FolderOpenIcon,
  find: SearchIcon,
  grep: SearchIcon,
  write: SaveIcon,
  current_datetime: ClockIcon,
  codemode: CodeIcon,
  tool_search: SearchIcon,
  memory_save: BrainIcon,
  memory_forget: BrainIcon,
  memory_list: BrainIcon,
  memory_search: BrainIcon,
  todo_write: ListChecksIcon,
  complete_goal: TargetIcon,
  research_plan: SearchIcon,
  research_sources: LinkIcon,
  research_report: FileTextIcon,
  research_guide: BookOpenIcon,
  delegate_task: BotIcon,
  ask_user: MessageCircleQuestionIcon,
  sessions: HistoryIcon,
  schedule_manage: CalendarClockIcon,
  skill_manage: BookOpenIcon,
  browser: GlobeIcon,
  web_search: SearchIcon,
  web_fetch: GlobeIcon,
  computer: MonitorIcon,
  office_read: FileTextIcon,
  office_edit: SaveIcon,
};

function stringArg(args: Record<string, unknown>, key: string) {
  const value = args[key];
  return typeof value === "string" ? value : undefined;
}

type StepState = "active" | "done" | "notDone";

/** What the person reads for each action of the agent's browser tool. */
const BROWSER_STEP: Record<string, "open" | "click" | "type" | "read" | "tabs" | "other"> = {
  open: "open",
  navigate: "open",
  click: "click",
  type: "type",
  snapshot: "read",
  text: "read",
  screenshot: "read",
  tabs: "tabs",
  select: "tabs",
  close: "tabs",
};

function browserTitle(args: Record<string, unknown>, state: StepState, t: TFunction<"chat">) {
  const kind = BROWSER_STEP[stringArg(args, "action") ?? ""] ?? "other";
  const url = stringArg(args, "url") ?? "";
  // A host reads better than a whole address; words to search for stay as they are.
  // `localhost:3000` parses with an empty hostname; keep the words then.
  const host = URL.canParse(url) ? new URL(url).hostname : "";
  const target = host || url || t("toolStep.fallbacks.page");
  return t(`toolStep.titles.browser.${kind}.${state}`, { target });
}

/** What the person reads for each action of the agent's computer tool. */
const COMPUTER_STEP = {
  apps: "apps",
  windows: "look",
  snapshot: "look",
  screenshot: "look",
  launch: "open",
  click: "click",
  double_click: "click",
  right_click: "click",
  drag: "drag",
  type: "type",
  press: "keys",
  hotkey: "keys",
  set_value: "set",
  scroll: "scroll",
  menu: "menu",
} as const satisfies Record<ComputerToolAction, string>;

function computerTitle(args: Record<string, unknown>, state: StepState, t: TFunction<"chat">) {
  const action = stringArg(args, "action") ?? "";
  const kind = Object.hasOwn(COMPUTER_STEP, action)
    ? COMPUTER_STEP[action as ComputerToolAction]
    : "other";
  const app = stringArg(args, "app")?.trim();
  const target = app ? appLabel(app) : t("toolStep.fallbacks.app");
  return t(`toolStep.titles.computer.${kind}.${state}`, { target });
}

/** Plain-language step titles for people who do not know what `grep` is. */
function stepTitle(part: ToolPart, t: TFunction<"chat">) {
  // In progress, finished, or not done (declined or failed).
  const state: StepState =
    part.status === "running" ||
    part.status === "awaiting-approval" ||
    part.status === "awaiting-answer"
      ? "active"
      : part.status === "done"
        ? "done"
        : "notDone";
  // Attached files are stored as attachments/<timestamp>-<name>; show the name the person picked.
  const path = stringArg(part.args, "path")?.replace(/\b(attachments\/)\d{8}-\d{6}-\d{3}-/, "$1");
  const pattern = stringArg(part.args, "pattern");
  switch (part.name) {
    case "read":
    case "read_document":
      return t(`toolStep.titles.read.${state}`, { target: path ?? t("toolStep.fallbacks.file") });
    case "write":
      return t(`toolStep.titles.write.${state}`, { target: path ?? t("toolStep.fallbacks.file") });
    case "ls":
      return t(`toolStep.titles.ls.${state}`, {
        target: path ?? t("toolStep.fallbacks.workspace"),
      });
    case "find":
      return t(`toolStep.titles.find.${state}`, {
        target: pattern ?? t("toolStep.fallbacks.pattern"),
      });
    case "grep":
      return t(`toolStep.titles.grep.${state}`, {
        target: pattern ?? t("toolStep.fallbacks.text"),
      });
    case "current_datetime":
      return t(`toolStep.titles.currentDatetime.${state}`);
    case "codemode":
      return t(`toolStep.titles.codemode.${state}`);
    case "tool_search":
      return t(`toolStep.titles.toolSearch.${state}`);
    case "memory_save":
      return t(`toolStep.titles.memorySave.${state}`);
    case "memory_forget":
      return t(`toolStep.titles.memoryForget.${state}`);
    case "memory_list":
      return t(`toolStep.titles.memoryList.${state}`);
    case "memory_search":
      return t(`toolStep.titles.memorySearch.${state}`);
    case "todo_write":
      return t(`toolStep.titles.todo.${state}`);
    case "complete_goal":
      return t(`toolStep.titles.goal.${state}`);
    case "research_plan":
      return t(`toolStep.titles.researchPlan.${state}`);
    case "research_sources":
      return t(`toolStep.titles.researchSources.${state}`);
    case "research_report":
      return t(`toolStep.titles.researchReport.${state}`);
    case "research_guide":
      return t(`toolStep.titles.researchGuide.${state}`);
    case "delegate_task":
      return t(`toolStep.titles.delegate.${state}`);
    case "ask_user":
      return t(`toolStep.titles.ask.${state}`);
    case "sessions":
      return t(`toolStep.titles.sessions.${state}`);
    case "schedule_manage":
      return t(`toolStep.titles.scheduleManage.${state}`);
    case "skill_manage":
      return t(`toolStep.titles.skillManage.${state}`);
    case "browser":
      return browserTitle(part.args, state, t);
    case "web_search": {
      const query = stringArg(part.args, "query")?.trim();
      return t(`toolStep.titles.webSearch.${state}`, {
        target: query || t("toolStep.fallbacks.query"),
      });
    }
    case "web_fetch": {
      const url = stringArg(part.args, "url")?.trim() ?? "";
      return t(`toolStep.titles.webFetch.${state}`, {
        target: url ? sourceHost(url) : t("toolStep.fallbacks.page"),
      });
    }
    case "computer":
      return computerTitle(part.args, state, t);
  }
  // MCP tools are named mcp__<server>__<tool>.
  const mcp = /^mcp__(.+?)__(.+)$/.exec(part.name);
  return mcp
    ? t(`toolStep.titles.mcp.${state}`, { tool: mcp[2], server: mcp[1] })
    : t(`toolStep.titles.other.${state}`, { name: part.name });
}

/** The agent asks to use an app for the first time in this chat; the person chooses for how long. */
function AppApprovalCard({ approval, app }: { approval: ApprovalRequest; app: ComputerApp }) {
  const { t } = useTranslation("chat");
  const {
    state: { responding },
    actions: { respondApproval },
  } = useChatThread();
  // A phone may not allow an app for good; only the computer can.
  const canAlways = mayRun({
    type: "respond_approval",
    requestId: approval.requestId,
    approved: true,
    remember: "always",
  });
  return (
    <Item variant="outline" size="sm" className="w-full">
      <ItemMedia variant="icon">
        <MonitorIcon />
      </ItemMedia>
      <ItemContent className="min-w-0">
        <ItemTitle>{t("toolStep.approval.app.question", { app: app.name })}</ItemTitle>
        <ItemDescription>
          {t("toolStep.approval.app.description", { app: app.name })}
        </ItemDescription>
        <ItemDescription>
          {t("toolStep.approval.app.firstStep", { title: approval.title })}
        </ItemDescription>
        {approval.detail && (
          <CodeBlock size="sm" className="mt-2">
            <CodeBlockContent wrap className="max-h-48 overscroll-contain">
              {approval.detail}
            </CodeBlockContent>
          </CodeBlock>
        )}
        <div className="mt-2 flex flex-wrap gap-2">
          <Button
            size="sm"
            variant="outline"
            disabled={responding}
            onClick={() => respondApproval(approval.requestId, false)}
          >
            {t("toolStep.approval.deny")}
          </Button>
          <Button
            size="sm"
            variant="outline"
            disabled={responding}
            onClick={() => respondApproval(approval.requestId, true)}
          >
            {t("toolStep.approval.app.once")}
          </Button>
          <Button
            size="sm"
            disabled={responding}
            onClick={() => respondApproval(approval.requestId, true, "conversation")}
          >
            {t("toolStep.approval.app.conversation")}
          </Button>
          {canAlways && (
            <Button
              size="sm"
              variant="outline"
              disabled={responding}
              onClick={() => respondApproval(approval.requestId, true, "always")}
            >
              {t("toolStep.approval.app.always")}
            </Button>
          )}
        </div>
      </ItemContent>
    </Item>
  );
}

function ApprovalCard({ approval }: { approval: ApprovalRequest }) {
  const { t } = useTranslation("chat");
  const {
    state: { responding },
    actions: { respondApproval },
  } = useChatThread();
  if (approval.app) return <AppApprovalCard approval={approval} app={approval.app} />;
  return (
    <Item variant="outline" size="sm" className="w-full">
      <ItemMedia variant="icon">
        <ShieldQuestionIcon />
      </ItemMedia>
      <ItemContent className="min-w-0">
        <ItemTitle>{t("toolStep.approval.question", { title: approval.title })}</ItemTitle>
        <ItemDescription>{t("toolStep.approval.description")}</ItemDescription>
        {approval.detail && (
          <CodeBlock size="sm" className="mt-2">
            <CodeBlockContent wrap className="max-h-48 overscroll-contain">
              {approval.detail}
            </CodeBlockContent>
          </CodeBlock>
        )}
      </ItemContent>
      <ItemActions>
        <Button
          size="sm"
          variant="outline"
          disabled={responding}
          onClick={() => respondApproval(approval.requestId, false)}
        >
          {t("toolStep.approval.deny")}
        </Button>
        <Button
          size="sm"
          disabled={responding}
          onClick={() => respondApproval(approval.requestId, true)}
        >
          {t("toolStep.approval.approve")}
        </Button>
      </ItemActions>
    </Item>
  );
}

/** Live status of the sub agents of a running `delegate_task` call, under its step. */
function HelperProgress({ helpers }: { helpers: HelperProgress[] }) {
  const { t } = useTranslation("chat");
  return (
    <ul
      aria-label={t("toolStep.helper.title")}
      className="flex flex-col gap-1 pl-6 text-xs text-muted-foreground"
    >
      {helpers.map((helper) => (
        <li key={helper.label} className="min-w-0">
          <div className="flex items-center gap-1 truncate font-medium">
            <HelperStatusIcon status={helper.status} />
            {helpers.length > 1 && <span className="truncate">{helper.label}</span>}
            <span className="font-normal text-muted-foreground/70">
              {t(`toolStep.helper.${helper.status}`)}
            </span>
          </div>
          {helper.status === "failed" ? (
            helper.error && <p className="truncate pl-4 text-destructive">{helper.error}</p>
          ) : (
            <ul className="flex flex-col gap-0.5 pl-4">
              {helper.steps.slice(-3).map((step, index) => (
                <li key={index} className="truncate">
                  <span className="font-mono">{step.tool}</span>
                  {step.target ? ` · ${step.target}` : ""}
                </li>
              ))}
            </ul>
          )}
        </li>
      ))}
    </ul>
  );
}

function WebSearchResultsList({ hits }: { hits: WebSearchHit[] }) {
  return (
    <ul className="flex max-h-64 flex-col gap-2 overflow-y-auto pr-1">
      {hits.map((hit) => {
        const host = sourceHost(hit.url);
        return (
          <li key={hit.url} className="min-w-0">
            <a
              href={hit.url}
              target="_blank"
              rel="noopener noreferrer"
              className="group/hit flex flex-col gap-0.5 rounded-md py-0.5 text-sm transition-colors hover:text-foreground"
            >
              <div className="flex items-center gap-1.5 min-w-0">
                <GlobeIcon className="size-3.5 shrink-0 text-muted-foreground/70" />
                <span className="min-w-0 flex-1 truncate font-medium text-foreground/90 group-hover/hit:text-foreground">
                  {hit.title}
                </span>
                <span className="hidden shrink-0 text-xs text-muted-foreground/70 sm:inline">
                  {hit.age ? `${host} · ${hit.age}` : host}
                </span>
                <ArrowUpRightIcon className="size-3.5 shrink-0 opacity-60 transition-opacity group-hover/hit:opacity-100" />
              </div>
              {hit.snippet && (
                <p className="line-clamp-2 pl-5 text-xs text-muted-foreground/80">{hit.snippet}</p>
              )}
            </a>
          </li>
        );
      })}
    </ul>
  );
}

export function ToolStep({ part }: { part: ToolPart }) {
  const { t } = useTranslation("chat");
  const { state } = useChatThread();
  // Pending approvals anchored to this step: its own call, or calls a script inside it makes.
  const approvals = state.approvals.filter(
    (approval) => approval.anchorToolCallId === part.toolCallId,
  );
  const Icon = ICONS[part.name] ?? (part.name.startsWith("mcp__") ? BlocksIcon : WrenchIcon);
  const cards = approvals.map((approval) => (
    <ApprovalCard key={approval.requestId} approval={approval} />
  ));

  // A pending approval for this call is a question to the person, not activity, so it replaces the line.
  if (approvals.some((approval) => approval.toolCallId === part.toolCallId)) return <>{cards}</>;

  const status =
    part.status === "running" ? "running" : part.status === "error" ? "error" : undefined;
  const line = (
    <TraceLine status={status}>
      <TraceIcon>{part.status === "denied" ? <BanIcon /> : <Icon />}</TraceIcon>
      <TraceTitle>{stepTitle(part, t)}</TraceTitle>
      {part.status === "denied" && (
        <TraceDescription>
          {part.name === "ask_user" ? t("toolStep.ask.skipped") : t("toolStep.declined")}
        </TraceDescription>
      )}
      {part.status === "error" && <TraceDescription>{t("toolStep.failed")}</TraceDescription>}
    </TraceLine>
  );

  // While the helpers work, their status is shown under the step; the summaries replace it at the end.
  const helperWorking = part.name === DELEGATE_TASK_TOOL && part.status === "running";
  const searchHits =
    part.name === "web_search" && part.output ? parseWebSearchResults(part.output) : [];
  const step =
    part.output && !helperWorking ? (
      <TraceCollapsible>
        <TraceCollapsibleTrigger>{line}</TraceCollapsibleTrigger>
        <TraceCollapsibleContent>
          {searchHits.length > 0 ? (
            <WebSearchResultsList hits={searchHits} />
          ) : (
            <CodeBlock size="sm">
              <CodeBlockContent wrap className="max-h-64">
                {part.output}
              </CodeBlockContent>
            </CodeBlock>
          )}
        </TraceCollapsibleContent>
      </TraceCollapsible>
    ) : (
      line
    );

  return (
    <>
      {step}
      {helperWorking && part.helpers && <HelperProgress helpers={part.helpers} />}
      {cards}
    </>
  );
}
