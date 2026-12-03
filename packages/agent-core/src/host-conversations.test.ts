import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { existsSync } from "node:fs";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AgentSession } from "@earendil-works/pi-coding-agent";
import {
  DEFAULT_AGENT_ID,
  DEFAULT_WORKSPACE_ID,
  type AgentEvent,
  type AgentPaths,
  type AgentSnapshot,
  type ScheduledTaskView,
  type StoredCredential,
} from "@workspace/shared";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import { AgentHost } from "./index.ts";

/**
 * A model endpoint that answers `reply <message>` to each user message, once `release(message)`
 * lets that message through (at once when it was released before it arrived).
 */
function modelServer() {
  const gates = new Map<string, PromiseWithResolvers<void>>();
  const gate = (message: string) => {
    let entry = gates.get(message);
    if (!entry) {
      entry = Promise.withResolvers<void>();
      gates.set(message, entry);
    }
    return entry;
  };
  const server: Server = createServer((request, response) => {
    let body = "";
    request.on("data", (chunk: Buffer) => (body += chunk.toString()));
    request.on("end", () => {
      void (async () => {
        const messages = (JSON.parse(body) as { messages: { role: string; content: unknown }[] })
          .messages;
        const last = messages.filter((message) => message.role === "user").at(-1)?.content;
        const text = typeof last === "string" ? last : JSON.stringify(last);
        const message = /hold-[a-z]+/.exec(text)?.[0] ?? text;
        // The background title and memory passes answer at once with nothing usable; only the
        // chat is gated.
        const background = messages.some(
          (m) =>
            m.role === "system" &&
            /short title for it|lasting facts/.test(JSON.stringify(m.content)),
        );
        response.writeHead(200, { "content-type": "text/event-stream" });
        const send = (delta: object, finish: string | null = null) =>
          response.write(
            `data: ${JSON.stringify({
              id: "chatcmpl-1",
              object: "chat.completion.chunk",
              created: 0,
              model: "fake",
              choices: [{ index: 0, delta, finish_reason: finish }],
            })}\n\n`,
          );
        send({ role: "assistant", content: "" });
        if (!background) await gate(message).promise;
        send({ content: background ? "" : `reply ${message}` });
        send({}, "stop");
        response.write("data: [DONE]\n\n");
        response.end();
      })();
    });
  });
  return {
    server,
    release: (message: string) => gate(message).resolve(),
    async listen(): Promise<string> {
      await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
      return `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
    },
  };
}

let dir: string;
let model: ReturnType<typeof modelServer>;
let host: AgentHost;
let events: AgentEvent[];

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "pp-agent-conversations-"));
  model = modelServer();
  events = [];
  const store = new Map<string, StoredCredential>();
  host = new AgentHost({
    output: { emit: (event) => events.push(event), openUrl: () => undefined },
    vault: {
      read: async (id) => store.get(id) ?? null,
      list: async () => [...store.keys()],
      write: async (id, credential) => void store.set(id, credential),
      delete: async (id) => void store.delete(id),
      available: async () => true,
    },
    service: {
      status: async () => {
        throw new Error("unused");
      },
      install: async () => undefined,
      uninstall: async () => undefined,
    },
  });
  const paths: AgentPaths = {
    workspaceDir: join(dir, "workspace"),
    agentDir: join(dir, "agent"),
    sessionDir: join(dir, "sessions"),
    settingsFile: join(dir, "settings.json"),
  };
  await host.init(paths, "en-US");
  await host.handle({
    type: "save_gateway",
    gateway: {
      name: "Fake",
      api: "openai-completions",
      baseUrl: await model.listen(),
      models: [{ id: "fake", images: false }],
      requiresApiKey: false,
    },
  });
  // The conversation open since the start predates the gateway; open one that uses it.
  await host.handle({ type: "new_chat" });
});

afterEach(async () => {
  vi.restoreAllMocks();
  await host.dispose();
  await new Promise((resolve) => model.server.close(resolve));
  await rm(dir, { recursive: true, force: true });
});

const snapshot = async () => (await host.handle({ type: "get_snapshot" })) as AgentSnapshot;

async function until(condition: () => Promise<boolean> | boolean): Promise<void> {
  for (let attempt = 0; attempt < 200; attempt++) {
    if (await condition()) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error("timed out");
}

const texts = (state: AgentSnapshot) =>
  state.messages.flatMap((message) =>
    message.parts.flatMap((part) => (part.type === "text" ? [part.text] : [])),
  );

test("a conversation keeps answering while another one is opened and used", async () => {
  const first = (await snapshot()).sessionPath;
  await host.handle({ type: "prompt", text: "hold-a", attachments: [] });
  await until(async () => (await snapshot()).status === "running");

  // Moving on does not stop the answer.
  await host.handle({ type: "new_chat" });
  const second = await snapshot();
  expect(second.sessionPath).not.toBe(first);
  expect(second.status).toBe("idle");
  expect(second.messages).toEqual([]);
  expect(second.activity.running).toEqual([first]);

  // The second conversation answers while the first is still waiting on the model.
  model.release("hold-b");
  await host.handle({ type: "prompt", text: "hold-b", attachments: [] });
  await until(async () => texts(await snapshot()).includes("reply hold-b"));
  expect((await snapshot()).activity.running).toEqual([first]);

  // The first one finishes in the background without touching what the window shows.
  const shown = events.length;
  model.release("hold-a");
  await until(async () => (await snapshot()).activity.running.length === 0);
  expect(texts(await snapshot())).toContain("reply hold-b");
  expect(texts(await snapshot())).not.toContain("reply hold-a");
  expect(events.slice(shown).some((event) => event.type === "message")).toBe(false);

  // Opening it shows the whole answer.
  await host.handle({ type: "open_session", path: first as string });
  const reopened = await snapshot();
  expect(reopened.sessionPath).toBe(first);
  expect(texts(reopened)).toEqual(["hold-a", "reply hold-a"]);
});

test("opening a conversation that is still answering brings it back live", async () => {
  const first = (await snapshot()).sessionPath as string;
  await host.handle({ type: "prompt", text: "hold-c", attachments: [] });
  await until(async () => (await snapshot()).status === "running");
  await host.handle({ type: "new_chat" });

  await host.handle({ type: "open_session", path: first });
  const back = await snapshot();
  expect(back.sessionPath).toBe(first);
  expect(back.status).toBe("running");

  model.release("hold-c");
  await until(async () => texts(await snapshot()).includes("reply hold-c"));
  await until(async () => (await snapshot()).status === "idle");
});

test("deleting a conversation that is answering in the background stops it", async () => {
  const first = (await snapshot()).sessionPath as string;
  await host.handle({ type: "prompt", text: "hold-d", attachments: [] });
  await until(async () => (await snapshot()).status === "running");
  await host.handle({ type: "new_chat" });
  expect((await snapshot()).activity.running).toEqual([first]);

  await host.handle({ type: "delete_session", path: first });
  expect((await snapshot()).activity.running).toEqual([]);
});

/** Hooks of a chat turn in which nothing needs the person. */
const chatHooks = {
  onText: () => undefined,
  onTool: () => undefined,
  askApproval: async () => false,
  askQuestion: async () => null,
};

const sayInChat = (text: string) =>
  host.gateway.runTurn("telegram:42", { text, attachments: [] }, chatHooks);

/** Pairing needs a live chat app; stand in for the account that owns `telegram:42`. */
function pairChat(): void {
  vi.spyOn(
    host as unknown as { channelFor: (key: string) => unknown },
    "channelFor",
  ).mockReturnValue({
    label: "Telegram",
    summary: () => ({
      ownerKey: "telegram:42",
      agentId: DEFAULT_AGENT_ID,
      workspaceId: DEFAULT_WORKSPACE_ID,
    }),
  });
}

/** The saved conversation of the chat, as the window lists it. */
async function chatConversation(): Promise<{ path: string; title: string }> {
  const [current] = await host.gateway.listChatSessions("telegram:42");
  const sessions = (await host.handle({ type: "list_sessions" })) as {
    path: string;
    title: string;
  }[];
  return sessions.find((session) => session.path.includes(current!.id))!;
}

test("deleting a chat's conversation closes it, so the chat cannot write it back", async () => {
  pairChat();
  model.release("hold-one");
  await sayInChat("hold-one");
  const { path } = await chatConversation();

  await host.handle({ type: "delete_session", path });
  model.release("hold-two");
  expect(await sayInChat("hold-two")).toMatchObject({ status: "done", text: "reply hold-two" });

  expect(existsSync(path)).toBe(false);
  expect((await chatConversation()).path).not.toBe(path);
});

test("deleting a conversation a chat is answering stops the answer", async () => {
  pairChat();
  model.release("hold-one");
  await sayInChat("hold-one");
  const { path } = await chatConversation();
  const answering = sayInChat("hold-slow");
  await until(async () => (await readFile(path, "utf8")).includes("hold-slow"));

  await host.handle({ type: "delete_session", path });
  expect(await answering).toMatchObject({ status: "aborted" });
  model.release("hold-slow");
  expect(existsSync(path)).toBe(false);
});

test("a chat message waiting its turn starts a new conversation when its own is deleted", async () => {
  pairChat();
  model.release("hold-one");
  await sayInChat("hold-one");
  const { path } = await chatConversation();
  const answering = sayInChat("hold-slow");
  await until(async () => (await readFile(path, "utf8")).includes("hold-slow"));
  model.release("hold-next");
  const waiting = sayInChat("hold-next");

  await host.handle({ type: "delete_session", path });
  expect(await waiting).toMatchObject({ status: "done", text: "reply hold-next" });
  await answering;
  model.release("hold-slow");

  expect(existsSync(path)).toBe(false);
  expect((await chatConversation()).path).not.toBe(path);
});

test("a chat still opening a conversation when it is deleted does not write it back", async () => {
  pairChat();
  model.release("hold-one");
  await sayInChat("hold-one");
  const { path } = await chatConversation();
  const [saved] = await host.gateway.listChatSessions("telegram:42");
  // Leaving and resuming releases the live session, so the next message opens the file again.
  await host.gateway.newConversation("telegram:42");
  await host.gateway.resumeChatSession("telegram:42", saved!.id);
  // Hold the opening between reading the file and the session being ready.
  const ready = Promise.withResolvers<void>();
  const opening = Promise.withResolvers<void>();
  const internals = host as unknown as {
    buildSession: (...args: unknown[]) => Promise<unknown>;
  };
  const build = internals.buildSession.bind(host);
  vi.spyOn(internals, "buildSession").mockImplementationOnce(async (...args) => {
    opening.resolve();
    await ready.promise;
    return build(...args);
  });
  model.release("hold-two");
  const answering = sayInChat("hold-two");
  await opening.promise;

  await host.handle({ type: "delete_session", path });
  ready.resolve();
  expect(await answering).toMatchObject({ status: "done" });

  expect(existsSync(path)).toBe(false);
  expect((await chatConversation()).path).not.toBe(path);
});

test("clearing a workspace's sessions also closes the chat that holds one", async () => {
  pairChat();
  model.release("hold-one");
  await sayInChat("hold-one");
  const { path } = await chatConversation();

  await host.handle({ type: "clear_sessions", workspaceId: DEFAULT_WORKSPACE_ID });
  model.release("hold-two");
  await sayInChat("hold-two");

  expect(existsSync(path)).toBe(false);
});

test("a new chat is listed as soon as its first message is sent, and the list is told", async () => {
  const first = (await snapshot()).sessionPath as string;
  const before = events.length;
  await host.handle({ type: "prompt", text: "hold-e", attachments: [] });
  await until(async () => (await snapshot()).status === "running");
  // `sessions_changed` is coalesced: it may follow the earlier one a moment later.
  await until(() => events.slice(before).some((event) => event.type === "sessions_changed"));

  // Moved to the background, its reply not yet written to disk.
  await host.handle({ type: "new_chat" });
  const rows = (await host.handle({ type: "list_sessions" })) as { path: string; title: string }[];
  expect(rows.find((row) => row.path === first)?.title).toBe("hold-e");

  model.release("hold-e");
  await until(async () => (await snapshot()).activity.running.length === 0);
  const after = (await host.handle({ type: "list_sessions" })) as { path: string }[];
  expect(after.filter((row) => row.path === first)).toHaveLength(1);
});

test("clearing a workspace's sessions removes only its own, pinned or running", async () => {
  const extra = await mkdtemp(join(tmpdir(), "pp-agent-workspace-"));
  const workspace = await host.handle({
    type: "save_workspace",
    workspace: { name: "Extra", icon: "📁", dir: extra, agentId: null },
  });
  const { id: workspaceId } = workspace as { id: string };

  // One session in the default workspace, kept as a control.
  const kept = (await snapshot()).sessionPath as string;
  await host.handle({ type: "prompt", text: "hold-f", attachments: [] });
  await until(async () => (await snapshot()).status === "running");
  model.release("hold-f");
  await until(async () => (await snapshot()).activity.running.length === 0);
  await host.handle({ type: "pin_session", path: kept, pinned: true });

  // Two sessions in the new workspace: one finished, one still answering in the background.
  await host.handle({ type: "new_chat", workspaceId });
  const finished = (await snapshot()).sessionPath as string;
  await host.handle({ type: "prompt", text: "hold-g", attachments: [] });
  await until(async () => (await snapshot()).status === "running");
  model.release("hold-g");
  await until(async () => (await snapshot()).activity.running.length === 0);

  await host.handle({ type: "new_chat", workspaceId });
  const running = (await snapshot()).sessionPath as string;
  await host.handle({ type: "prompt", text: "hold-h", attachments: [] });
  await until(async () => (await snapshot()).status === "running");
  await host.handle({ type: "new_chat" });
  expect((await snapshot()).activity.running).toEqual([running]);

  await host.handle({ type: "clear_sessions", workspaceId });

  const rows = (await host.handle({ type: "list_sessions" })) as { path: string }[];
  expect(rows.some((row) => row.path === kept)).toBe(true);
  expect(rows.some((row) => row.path === finished)).toBe(false);
  expect(rows.some((row) => row.path === running)).toBe(false);
  expect((await snapshot()).activity.running).toEqual([]);

  await rm(extra, { recursive: true, force: true });
});

test("a temporary chat answers but is never saved, and ends when the person leaves it", async () => {
  const saved = async () =>
    (await readdir(join(dir, "sessions"), { recursive: true })).filter((file) =>
      file.endsWith(".jsonl"),
    );
  await host.handle({ type: "new_chat", temporary: true });
  const open = await snapshot();
  expect(open.temporary).toBe(true);
  expect(open.sessionPath).toBeNull();

  model.release("hold-temp");
  await host.handle({ type: "prompt", text: "hold-temp", attachments: [] });
  await until(async () => texts(await snapshot()).includes("reply hold-temp"));
  await until(async () => (await snapshot()).status === "idle");

  // Not in history, not on disk, and not offered for branching.
  expect(await host.handle({ type: "list_sessions" })).toEqual([]);
  expect(await saved()).toEqual([]);
  await expect(
    host.handle({ type: "branch_session", entryId: (await snapshot()).messages[0]?.entryId ?? "" }),
  ).rejects.toThrow();

  // Leaving it drops it for good.
  await host.handle({ type: "new_chat" });
  const next = await snapshot();
  expect(next.temporary).toBe(false);
  expect(next.messages).toEqual([]);
  expect(await host.handle({ type: "list_sessions" })).toEqual([]);
  expect(await saved()).toEqual([]);
});

test("a scheduled run whose delivery throws is still released and recorded as failed", async () => {
  const disposed = vi.spyOn(AgentSession.prototype, "dispose");
  const delivery = host as unknown as { commitToOriginSession: () => Promise<boolean> };
  vi.spyOn(delivery, "commitToOriginSession").mockRejectedValue(new Error("disk full"));
  model.release("hold-task");
  const { id } = (await host.handle({
    type: "save_scheduled_task",
    task: {
      name: "Report",
      prompt: "hold-task",
      agentId: DEFAULT_AGENT_ID,
      workspaceId: DEFAULT_WORKSPACE_ID,
      schedule: { kind: "cron", expr: "0 9 * * *" },
      enabled: false,
      target: { mode: "current", sessionId: "origin-session" },
      delivery: { to: "session" },
    },
  })) as ScheduledTaskView;
  const lastRun = async () =>
    ((await host.handle({ type: "list_scheduled_tasks" })) as ScheduledTaskView[]).find(
      (task) => task.id === id,
    )?.lastRun;

  await host.handle({ type: "run_scheduled_task", id });
  await until(async () => Boolean(await lastRun()));

  expect(await lastRun()).toMatchObject({
    status: "failed",
    error: "disk full",
    delivery: "failed: disk full",
  });
  expect(disposed).toHaveBeenCalled();
});

test("a message sent while the agent answers waits in the queue until the agent reads it", async () => {
  await host.handle({ type: "prompt", text: "hold-a", attachments: [] });
  await until(async () => (await snapshot()).status === "running");
  await host.handle({ type: "prompt", text: "hold-b", attachments: [], delivery: "steer" });
  await host.handle({ type: "prompt", text: "hold-c", attachments: [], delivery: "followUp" });

  // Pi queues a message a moment after the command returns.
  await until(async () => (await snapshot()).queue.followUp.length === 1);
  expect((await snapshot()).queue).toEqual({ steering: ["hold-b"], followUp: ["hold-c"] });
  expect(events).toContainEqual({
    type: "queue",
    queue: { steering: ["hold-b"], followUp: ["hold-c"] },
  });

  for (const name of ["hold-a", "hold-b", "hold-c"]) model.release(name);
  await until(async () => (await snapshot()).status === "idle");
  const state = await snapshot();
  expect(texts(state)).toEqual([
    "hold-a",
    "reply hold-a",
    "hold-b",
    "reply hold-b",
    "hold-c",
    "reply hold-c",
  ]);
  expect(state.queue).toEqual({ steering: [], followUp: [] });
});

test("a message sent with interrupt stops the answer and replaces it", async () => {
  await host.handle({ type: "prompt", text: "hold-a", attachments: [] });
  await until(async () => (await snapshot()).status === "running");

  model.release("hold-b");
  await host.handle({ type: "prompt", text: "hold-b", attachments: [], delivery: "interrupt" });
  await until(async () => {
    const state = await snapshot();
    return state.status === "idle" && texts(state).includes("reply hold-b");
  });
  const state = await snapshot();
  expect(texts(state)).toEqual(["hold-a", "hold-b", "reply hold-b"]);
  expect(state.queue).toEqual({ steering: [], followUp: [] });
});

const queued = async () => (await snapshot()).queue;

test("a queued message can be dropped, or sent another way", async () => {
  await host.handle({ type: "prompt", text: "hold-a", attachments: [] });
  await until(async () => (await snapshot()).status === "running");
  await host.handle({ type: "prompt", text: "hold-b", attachments: [], delivery: "steer" });
  await host.handle({ type: "prompt", text: "hold-c", attachments: [], delivery: "followUp" });
  await host.handle({ type: "prompt", text: "hold-d", attachments: [], delivery: "followUp" });
  await until(async () => (await queued()).followUp.length === 2);

  // A follow-up becomes a steering message: it goes behind the ones already steering.
  await host.handle({
    type: "change_queued",
    from: "followUp",
    index: 0,
    text: "hold-c",
    to: "steer",
  });
  expect(await queued()).toEqual({ steering: ["hold-b", "hold-c"], followUp: ["hold-d"] });

  await host.handle({
    type: "change_queued",
    from: "steer",
    index: 0,
    text: "hold-b",
    to: "remove",
  });
  expect(await queued()).toEqual({ steering: ["hold-c"], followUp: ["hold-d"] });

  // A message already read cannot be changed, nor can another one in its place.
  await expect(
    host.handle({ type: "change_queued", from: "steer", index: 3, text: "hold-c", to: "remove" }),
  ).rejects.toThrow("already read");
  await expect(
    host.handle({ type: "change_queued", from: "steer", index: 0, text: "hold-b", to: "remove" }),
  ).rejects.toThrow("already read");
  expect(await queued()).toEqual({ steering: ["hold-c"], followUp: ["hold-d"] });
});

test("a queued message can interrupt the answer, and the others are still read after it", async () => {
  await host.handle({ type: "prompt", text: "hold-a", attachments: [] });
  await until(async () => (await snapshot()).status === "running");
  await host.handle({ type: "prompt", text: "hold-b", attachments: [], delivery: "followUp" });
  await host.handle({ type: "prompt", text: "hold-c", attachments: [], delivery: "followUp" });
  await until(async () => (await queued()).followUp.length === 2);

  for (const name of ["hold-b", "hold-c"]) model.release(name);
  await host.handle({
    type: "change_queued",
    from: "followUp",
    index: 1,
    text: "hold-c",
    to: "interrupt",
  });
  await until(async () => {
    const state = await snapshot();
    return state.status === "idle" && texts(state).includes("reply hold-b");
  });
  const state = await snapshot();
  expect(texts(state)).toEqual(["hold-a", "hold-c", "reply hold-c", "hold-b", "reply hold-b"]);
  expect(state.queue).toEqual({ steering: [], followUp: [] });
});

test("stopping the answer drops the messages the agent had not read", async () => {
  await host.handle({ type: "prompt", text: "hold-a", attachments: [] });
  await until(async () => (await snapshot()).status === "running");
  await host.handle({ type: "prompt", text: "hold-b", attachments: [] });

  await host.handle({ type: "abort" });
  await until(async () => (await snapshot()).status === "idle");
  const state = await snapshot();
  expect(state.queue).toEqual({ steering: [], followUp: [] });
  expect(texts(state)).not.toContain("hold-b");
});

const tasks = async () =>
  (await host.handle({ type: "list_scheduled_tasks" })) as ScheduledTaskView[];
const taskOf = async (id: string) => (await tasks()).find((task) => task.id === id);

test("Run now before a one-shot's moment keeps the task and its scheduled run", async () => {
  const at = Date.now() + 60 * 60_000;
  model.release("hold-task");
  const { id } = (await host.handle({
    type: "save_scheduled_task",
    task: {
      name: "Reminder",
      prompt: "hold-task",
      agentId: DEFAULT_AGENT_ID,
      workspaceId: DEFAULT_WORKSPACE_ID,
      schedule: { kind: "once", at },
      enabled: true,
      deleteAfterRun: true,
    },
  })) as ScheduledTaskView;

  await host.handle({ type: "run_scheduled_task", id });
  await until(async () => Boolean((await taskOf(id))?.lastRun));

  const after = await taskOf(id);
  expect(after?.lastRun?.status).toBe("completed");
  expect(after?.nextRun).toBe(at);
  expect(after?.pendingRun).toBeUndefined();
});

test("a run the app died in is tried once more when still due, then recorded as failed", async () => {
  const internals = host as unknown as {
    updateTask: (id: string, change: (task: ScheduledTaskView) => void) => boolean;
    settleInterruptedRuns: () => void;
  };
  const save = async (name: string) =>
    (
      (await host.handle({
        type: "save_scheduled_task",
        task: {
          name,
          prompt: "hold-never",
          agentId: DEFAULT_AGENT_ID,
          workspaceId: DEFAULT_WORKSPACE_ID,
          schedule: { kind: "cron", expr: "*/5 * * * *" },
          enabled: false,
        },
      })) as ScheduledTaskView
    ).id;
  const startedAt = Date.now() - 60_000;
  const [byHand, retry, givenUp] = [
    await save("By hand"),
    await save("Retry"),
    await save("Given up"),
  ];
  // Not due: the run was started by hand, so nothing would start it again.
  internals.updateTask(byHand, (task) => {
    task.pendingRun = { startedAt, attempt: 1 };
  });
  // Due (armed an hour ago, never ran): one more try, then no more.
  for (const [id, attempt] of [
    [retry, 1],
    [givenUp, 2],
  ] as const)
    internals.updateTask(id, (task) => {
      task.enabled = true;
      task.armedAt = Date.now() - 60 * 60_000;
      task.pendingRun = { startedAt, attempt };
    });

  internals.settleInterruptedRuns();

  for (const id of [byHand, givenUp]) {
    const task = await taskOf(id);
    expect(task?.pendingRun).toBeUndefined();
    expect(task?.lastRun).toMatchObject({ at: startedAt, status: "failed" });
    expect(task?.lastRun?.error).toContain("app closed");
  }
  expect((await taskOf(retry))?.pendingRun).toEqual({ startedAt, attempt: 1 });
  expect((await taskOf(retry))?.lastRun).toBeNull();
});

test("a run for a conversation that is open works apart and adds its result there", async () => {
  model.release("hold-open");
  await host.handle({ type: "prompt", text: "hold-open", attachments: [] });
  await until(async () => texts(await snapshot()).includes("reply hold-open"));
  await until(async () => (await snapshot()).status === "idle");
  const open = (await snapshot()).sessionPath as string;

  model.release("hold-task");
  const { id } = (await host.handle({
    type: "save_scheduled_task",
    task: {
      name: "Report",
      prompt: "hold-task",
      agentId: DEFAULT_AGENT_ID,
      workspaceId: DEFAULT_WORKSPACE_ID,
      schedule: { kind: "cron", expr: "0 9 * * *" },
      enabled: false,
      target: { mode: "session", sessionId: open },
    },
  })) as ScheduledTaskView;
  await host.handle({ type: "run_scheduled_task", id });
  await until(async () => Boolean((await taskOf(id))?.lastRun));

  const run = (await taskOf(id))?.lastRun;
  expect(run).toMatchObject({ status: "completed", delivery: "session" });
  // Its own session, not a second writer on the open one.
  expect(run?.sessionPath).not.toBe(open);
  expect(texts(await snapshot()).some((text) => text.includes("⏰ Report"))).toBe(true);
});

test("a task the agent creates in a chat answers in that chat by default", async () => {
  const scheduleHost = (
    host as unknown as {
      scheduleHost: (
        scope: object,
        manager: object,
      ) => { create: (input: object) => { name: string } };
    }
  ).scheduleHost(
    {
      chatKey: "telegram:42",
      agent: () => ({ id: DEFAULT_AGENT_ID }),
      workspace: () => ({ id: DEFAULT_WORKSPACE_ID }),
    },
    { getSessionFile: () => null },
  );
  const base = {
    prompt: "say hello",
    schedule: { kind: "cron", expr: "0 9 * * *" },
    enabled: true,
    agentId: "",
    workspaceId: "",
  };
  scheduleHost.create({ ...base, name: "Default" });
  scheduleHost.create({ ...base, name: "Here", target: { mode: "current", sessionId: "s1" } });
  scheduleHost.create({ ...base, name: "Kept", delivery: { to: "none" } });

  const byName = new Map((await tasks()).map((task) => [task.name, task]));
  expect(byName.get("Default")?.delivery).toEqual({ to: "peer", peer: "telegram:42" });
  // A `current` run writes into the chat's conversation, which sends it to the chat itself.
  expect(byName.get("Here")?.delivery).toBeUndefined();
  expect(byName.get("Kept")?.delivery).toEqual({ to: "none" });
  expect(byName.get("Default")?.origin).toBe("telegram:42");
});

test("a result added to a chat's conversation is also sent to the chat", async () => {
  model.release("hold-open");
  await host.handle({ type: "prompt", text: "hold-open", attachments: [] });
  await until(async () => (await snapshot()).status === "idle");
  const file = (await snapshot()).sessionPath as string;
  const internals = host as unknown as {
    requireServices: () => { chatSessions: { set: (chatKey: string, file: string) => void } };
    deliverToPeer: (peer: string, name: string, text: string, taskId: string) => Promise<void>;
  };
  internals.requireServices().chatSessions.set("telegram:42", file);
  const sent = vi.spyOn(internals, "deliverToPeer").mockResolvedValue();

  model.release("hold-task");
  const { id } = (await host.handle({
    type: "save_scheduled_task",
    task: {
      name: "Reminder",
      prompt: "hold-task",
      agentId: DEFAULT_AGENT_ID,
      workspaceId: DEFAULT_WORKSPACE_ID,
      schedule: { kind: "cron", expr: "0 9 * * *" },
      enabled: false,
      target: { mode: "current", sessionId: file },
    },
  })) as ScheduledTaskView;
  await host.handle({ type: "run_scheduled_task", id });
  await until(async () => Boolean((await taskOf(id))?.lastRun));

  expect(sent).toHaveBeenCalledWith("telegram:42", "Reminder", "reply hold-task", id);
  expect((await taskOf(id))?.lastRun).toMatchObject({ status: "completed", delivery: "sent" });
});

test("the approval for a task made in a chat names the chat as its destination", () => {
  const approvalInput = (input: Record<string, unknown>, chatKey?: string) =>
    (
      host as unknown as {
        approvalInput: (
          tool: string,
          input: Record<string, unknown>,
          chatKey?: string,
        ) => Record<string, unknown>;
      }
    ).approvalInput("schedule_manage", input, chatKey);
  const create = { action: "create", name: "Report" };

  expect(approvalInput(create, "telegram:42").deliver).toBe("peer:telegram:42");
  // What the model chose stands, a `current` run answers in the conversation, and the window
  // keeps the tool's own default.
  expect(approvalInput({ ...create, deliver: "none" }, "telegram:42").deliver).toBe("none");
  expect(approvalInput({ ...create, target: "current" }, "telegram:42").deliver).toBeUndefined();
  expect(approvalInput(create).deliver).toBeUndefined();
});

test("workspaces keep the order the person gave them", async () => {
  const names = async () =>
    ((await host.handle({ type: "list_workspaces" })) as { id: string; name: string }[]).map(
      (workspace) => workspace.name,
    );
  const add = async (name: string) =>
    (
      (await host.handle({
        type: "save_workspace",
        workspace: {
          name,
          icon: "📁",
          dir: await mkdtemp(join(tmpdir(), "pp-agent-workspace-")),
          agentId: null,
        },
      })) as { id: string }
    ).id;
  const zeta = await add("Zeta");
  const all = (await host.handle({ type: "list_workspaces" })) as { id: string }[];

  await host.handle({
    type: "reorder_workspaces",
    ids: [zeta, "gone", ...all.map((workspace) => workspace.id).filter((id) => id !== zeta)],
  });
  expect((await names())[0]).toBe("Zeta");

  // One created afterwards goes last, whatever its name.
  await add("Alpha");
  expect((await names()).at(-1)).toBe("Alpha");
});
