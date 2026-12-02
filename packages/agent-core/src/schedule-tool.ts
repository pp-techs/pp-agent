/**
 * `schedule_manage`: one tool for the agent to create, list, edit, pause, resume, run and remove
 * scheduled tasks — the same tasks Settings › Scheduled tasks lists. Creating asks first (write
 * tier). Not offered inside a scheduled run, so a task cannot spawn tasks.
 */
import { defineTool } from "@earendil-works/pi-coding-agent";
import { SCHEDULE_LIMITS, type SaveScheduledTaskInput, type TaskSchedule } from "@workspace/shared";
import { Type } from "typebox";

export const SCHEDULE_TOOL = "schedule_manage";

export interface CreatedTask {
  name: string;
  /** Next run, epoch milliseconds. */
  nextRun: number | null;
}

export interface TaskListEntry {
  name: string;
  schedule: string;
  enabled: boolean;
  nextRun: number | null;
  lastStatus?: string;
}

/** Everything the tool needs from the host. */
export interface ScheduleHost {
  currentSessionId(): string | null;
  create(input: SaveScheduledTaskInput): CreatedTask;
  list(): TaskListEntry[];
  update(name: string, patch: Partial<SaveScheduledTaskInput>): void;
  pause(name: string): void;
  resume(name: string): void;
  runNow(name: string): void;
  remove(name: string): void;
}

export const SCHEDULE_SCHEMA = Type.Union(
  [
    Type.Object({
      kind: Type.Literal("once"),
      at: Type.Optional(
        Type.Union([Type.Number(), Type.String()], {
          description:
            'Epoch milliseconds, or a local time like "2026-11-11T21:00" (no time zone suffix)',
        }),
      ),
      afterMinutes: Type.Optional(
        Type.Number({ description: "Alternative to `at`: this many minutes from now" }),
      ),
    }),
    Type.Object({
      kind: Type.Literal("cron"),
      expr: Type.String({
        description:
          'Five fields "minute hour day-of-month month day-of-week" in local time, e.g. "0 9 * * MON-FRI"',
      }),
    }),
  ],
  {
    description:
      'Schedule object (pass as an object, not a JSON string): { kind: "once", at: epochMs | "YYYY-MM-DDTHH:mm" } ' +
      'or { kind: "once", afterMinutes: N }, ' +
      `{ kind: "cron", expr: "minute hour day-of-month month day-of-week" } for anything recurring ` +
      "(local time, weekdays 0-6 from Sunday or MON-FRI, runs at most once every " +
      `${SCHEDULE_LIMITS.minMinutes} minutes), e.g. "0 9 * * *" every day at 09:00, ` +
      '"0 9 * * MON-FRI" weekdays, "*/30 * * * *" every 30 minutes, "0 9 1,15 * *" on the 1st and 15th',
  },
);

/** Prepares schedule tool arguments from models that stringify nested objects or numbers. */
const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;

/** A time the model wrote as text, as epoch ms in the computer's local time; NaN if unreadable. */
function parseLocalTime(text: string): number {
  const trimmed = text.trim();
  // `Date.parse("2026-11-11")` means midnight UTC; a person means local midnight.
  if (DATE_ONLY.test(trimmed)) {
    const [year, month, day] = trimmed.split("-").map(Number);
    return new Date(year, month - 1, day).getTime();
  }
  return Date.parse(trimmed);
}

export function prepareScheduleArguments(args: unknown, now: number = Date.now()): unknown {
  if (!args || typeof args !== "object" || Array.isArray(args)) return args;
  const raw = { ...(args as Record<string, unknown>) };

  if (typeof raw.when === "string") {
    try {
      let parsed: unknown = JSON.parse(raw.when);
      if (typeof parsed === "string") {
        try {
          parsed = JSON.parse(parsed);
        } catch {
          // keep single-parsed
        }
      }
      raw.when = parsed;
    } catch {
      // not JSON, keep as is for schema error
    }
  }

  if (raw.when && typeof raw.when === "object" && !Array.isArray(raw.when)) {
    const when = { ...(raw.when as Record<string, unknown>) };
    if (when.kind === "once") {
      if (typeof when.at === "string") {
        const num = Number(when.at);
        if (Number.isFinite(num)) {
          when.at = num;
        } else {
          const parsedDate = parseLocalTime(when.at);
          if (Number.isFinite(parsedDate)) {
            when.at = parsedDate;
          }
        }
      }
      if (when.at === undefined && when.afterMinutes !== undefined) {
        const minutes = Number(when.afterMinutes);
        if (Number.isFinite(minutes) && minutes >= 0) when.at = now + Math.round(minutes * 60_000);
      }
      delete when.afterMinutes;
    }
    raw.when = when;
  }

  if (typeof raw.deleteAfterRun === "string") {
    if (raw.deleteAfterRun === "true") raw.deleteAfterRun = true;
    else if (raw.deleteAfterRun === "false") raw.deleteAfterRun = false;
  }

  if (typeof raw.silentIfEmpty === "string") {
    if (raw.silentIfEmpty === "true") raw.silentIfEmpty = true;
    else if (raw.silentIfEmpty === "false") raw.silentIfEmpty = false;
  }

  return raw;
}

export function createScheduleTool(host: ScheduleHost) {
  return defineTool({
    name: SCHEDULE_TOOL,
    label: "Scheduled tasks",
    description:
      "Creates and manages scheduled tasks: prompts that run by themselves on a schedule. " +
      "Actions: `create`, `list`, `update`, `pause`, `resume`, `run`, `remove`. " +
      'Use `once` for a reminder ("in 30 minutes", "at 21:00 today") and `cron` for recurring work. ' +
      "`target` decides where the run happens: `current` (reads the tail of this conversation and " +
      "writes its result here — best for reminders), `new` (fresh conversation every run), or " +
      "`session:<id>` (one named session reused across runs — best for recurring reports). " +
      "`deliver` decides where the result goes: `session` (stays in the run's conversation), " +
      "`home` (sends to the user's own chat), `peer:<key>` (sends to a specific chat from the " +
      "peers list), or `none`. Leave it out for the default: a task created in a chat (Telegram, " +
      "Zalo) sends its result to that chat, one created in the desktop window keeps it in the " +
      "run's conversation — so pass `home` there when the person wants to be told on their phone. " +
      "Write the prompt so it stands alone when target is `new`.",
    promptSnippet: "Create or manage a task that runs on a schedule",
    parameters: Type.Object({
      action: Type.Union([
        Type.Literal("create"),
        Type.Literal("list"),
        Type.Literal("update"),
        Type.Literal("pause"),
        Type.Literal("resume"),
        Type.Literal("run"),
        Type.Literal("remove"),
      ]),
      name: Type.Optional(
        Type.String({
          description: "Task name (required for create/update/pause/resume/run/remove)",
        }),
      ),
      prompt: Type.Optional(Type.String({ description: "What the agent should do at every run" })),
      when: Type.Optional(SCHEDULE_SCHEMA),
      target: Type.Optional(
        Type.String({
          description:
            'Where the run happens: "current" (this conversation), "new" (fresh each time), or "session:<id>"',
        }),
      ),
      deliver: Type.Optional(
        Type.String({
          description:
            'Where the result goes: "session", "home" (user\'s own chat), "peer:<key>", or "none"; omit for the default (this chat when created in a chat, else "session")',
        }),
      ),
      deleteAfterRun: Type.Optional(Type.Boolean()),
      silentIfEmpty: Type.Optional(Type.Boolean()),
    }),
    prepareArguments: (args) => prepareScheduleArguments(args) as never,
    async execute(_toolCallId, params) {
      const text = (value: string) => ({
        content: [{ type: "text" as const, text: value }],
        details: undefined,
      });
      const { action } = params;

      if (action === "list") {
        const tasks = host.list();
        if (tasks.length === 0) return text("No scheduled tasks.");
        return text(
          tasks
            .map((t) => {
              const next = t.nextRun ? new Date(t.nextRun).toISOString() : "none";
              return `- ${t.name}  [${t.enabled ? "on" : "off"}]  ${t.schedule}  next: ${next}${t.lastStatus ? `  last: ${t.lastStatus}` : ""}`;
            })
            .join("\n"),
        );
      }

      const name = params.name?.trim();
      if (!name) throw new Error("`name` is required.");

      if (action === "pause") {
        host.pause(name);
        return text(`Paused "${name}".`);
      }
      if (action === "resume") {
        host.resume(name);
        return text(`Resumed "${name}".`);
      }
      if (action === "run") {
        host.runNow(name);
        return text(`Running "${name}" now.`);
      }
      if (action === "remove") {
        host.remove(name);
        return text(`Removed "${name}".`);
      }

      if (action === "update") {
        const patch: Partial<SaveScheduledTaskInput> = {};
        if (params.prompt) patch.prompt = params.prompt;
        if (params.when) patch.schedule = params.when as TaskSchedule;
        if (params.target !== undefined) patch.target = parseTarget(params.target, host);
        if (params.deliver !== undefined) patch.delivery = parseDelivery(params.deliver);
        if (params.deleteAfterRun !== undefined) patch.deleteAfterRun = params.deleteAfterRun;
        if (params.silentIfEmpty !== undefined) patch.silentIfEmpty = params.silentIfEmpty;
        host.update(name, patch);
        return text(`Updated "${name}".`);
      }

      // create
      if (!params.prompt) throw new Error("`prompt` is required to create a task.");
      if (!params.when) throw new Error("`when` is required to create a task.");
      const input: SaveScheduledTaskInput = {
        name,
        prompt: params.prompt,
        schedule: params.when as TaskSchedule,
        enabled: true,
        agentId: "",
        workspaceId: "",
        ...(params.target !== undefined ? { target: parseTarget(params.target, host) } : {}),
        ...(params.deliver !== undefined ? { delivery: parseDelivery(params.deliver) } : {}),
        ...(params.deleteAfterRun ? { deleteAfterRun: true } : {}),
        ...(params.silentIfEmpty ? { silentIfEmpty: true } : {}),
      };
      const task = host.create(input);
      const next = task.nextRun === null ? "none" : new Date(task.nextRun).toISOString();
      return text(`Created "${task.name}". Next run: ${next}.`);
    },
  });
}

/** `"current"` / `"new"` / `"session:<id>"` → ScheduleTarget. */
function parseTarget(value: string, host: ScheduleHost): SaveScheduledTaskInput["target"] {
  if (value === "current") {
    const sessionId = host.currentSessionId()?.trim();
    if (!sessionId) throw new Error('`target: "current"` requires a saved conversation.');
    return { mode: "current", sessionId };
  }
  if (value === "new") return { mode: "new" };
  if (value.startsWith("session:")) {
    const sessionId = value.slice(8).trim();
    if (sessionId) return { mode: "session", sessionId };
  }
  throw new Error('`target` must be "current", "new", or "session:<id>" with a nonempty ID.');
}

/** `"session"` / `"home"` / `"peer:<key>"` / `"none"` → ScheduleDelivery. */
function parseDelivery(value: string): SaveScheduledTaskInput["delivery"] {
  if (value === "session") return { to: "session" };
  if (value === "none") return { to: "none" };
  if (value === "home") return { to: "peer", peer: "home" };
  if (value.startsWith("peer:") && value.slice(5).trim())
    return { to: "peer", peer: value.slice(5) };
  throw new Error(
    '`deliver` must be "session", "none", "home", or "peer:<key>" with a nonempty key.',
  );
}
