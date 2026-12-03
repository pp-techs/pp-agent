/**
 * Research run from a chat app (`/research`), through the gateway the channels call, with a real
 * session against a scripted OpenAI-style model. The chat counts as the paired owner's.
 */
import { mkdtemp, rm } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  DEFAULT_AGENT_ID,
  DEFAULT_WORKSPACE_ID,
  type AgentPaths,
  type AgentSnapshot,
  type QuestionRequest,
  type StoredCredential,
} from "@workspace/shared";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import type { TurnHooks } from "./channels/types.ts";
import { AgentHost } from "./index.ts";
import { MAX_RESEARCH_TURNS } from "./research.ts";

const CHAT = "telegram:42";

/** `fail` answers with an HTTP error the SDK does not retry. */
type Step = { tool: string; args: Record<string, unknown> } | { text: string } | { fail: string };

let requests = 0;

/** Serves `script` in order, then `fallback()` for every later request. */
function modelServer(script: Step[], fallback: () => Step): Server {
  return createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      const body = Buffer.concat(chunks).toString();
      const background = /short title for it|lasting facts/.test(body);
      if (!background) requests += 1;
      const step = background ? { text: "" } : (script.shift() ?? fallback());
      if ("fail" in step) {
        response.writeHead(400, { "content-type": "application/json" });
        response.end(JSON.stringify({ error: { message: step.fail } }));
        return;
      }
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
      if ("tool" in step) {
        send({
          tool_calls: [
            {
              index: 0,
              id: `call-${requests}`,
              type: "function",
              function: { name: step.tool, arguments: JSON.stringify(step.args) },
            },
          ],
        });
        send({}, "tool_calls");
      } else {
        send({ content: step.text });
        send({}, "stop");
      }
      response.write("data: [DONE]\n\n");
      response.end();
    });
  });
}

let dir: string;
let script: Step[];
let fallback: () => Step;
let server: Server;
let host: AgentHost;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "pp-agent-chat-research-"));
  requests = 0;
  script = [];
  fallback = () => ({ text: "ok" });
  server = modelServer(script, () => fallback());
  const store = new Map<string, StoredCredential>();
  host = new AgentHost({
    output: { emit: () => undefined, openUrl: () => undefined },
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
    // `web_fetch` with `render: true` reads the page here, so no test touches the network.
    browser: {
      available: () => true,
      request: async () => ({ url: "https://a.example/report", text: "<p>Growth of 24%.</p>" }),
    },
  });
  const paths: AgentPaths = {
    workspaceDir: join(dir, "workspace"),
    agentDir: join(dir, "agent"),
    sessionDir: join(dir, "sessions"),
    settingsFile: join(dir, "settings.json"),
  };
  await host.init(paths, "en-US");
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  await host.handle({
    type: "save_gateway",
    gateway: {
      name: "Fake",
      api: "openai-completions",
      baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`,
      models: [{ id: "fake", images: false }],
      requiresApiKey: false,
    },
  });
  // Pairing needs a live chat app; stand in for the account that owns this chat.
  vi.spyOn(
    host as unknown as { channelFor: (key: string) => unknown },
    "channelFor",
  ).mockReturnValue({
    label: "Telegram",
    summary: () => ({
      ownerKey: CHAT,
      enabled: true,
      agentId: DEFAULT_AGENT_ID,
      workspaceId: DEFAULT_WORKSPACE_ID,
    }),
  });
});

afterEach(async () => {
  vi.restoreAllMocks();
  await host.dispose();
  await new Promise((resolve) => server.close(resolve));
  await rm(dir, { recursive: true, force: true });
});

/** Confirms every plan card and approval, as the owner would. */
const hooks: TurnHooks = {
  onText: () => undefined,
  onTool: () => undefined,
  askApproval: async () => true,
  askQuestion: async (request: QuestionRequest) =>
    request.questions.map((question) => ({
      id: question.id,
      selected: [question.id === "start" ? "Start" : (question.options[0]?.label ?? "")],
    })),
};

const research = () =>
  host.gateway.runResearch(CHAT, { question: "How fast is it growing?", depth: "quick" }, hooks);

test("a model error ends the run as an error", async () => {
  script.push({ tool: "current_datetime", args: {} }, { text: "Looking." }, { fail: "no credit" });
  const result = await research();
  expect(result.status).toBe("error");
  expect(result.error).toContain("no credit");
});

test("the turn cap counts the first turn", async () => {
  // Every turn calls a tool and then answers, so only the cap ends the run.
  let next = 0;
  fallback = () => (next++ % 2 === 0 ? { tool: "current_datetime", args: {} } : { text: "More." });
  const result = await research();
  expect(requests).toBe(MAX_RESEARCH_TURNS.quick * 2);
  expect(result).toMatchObject({ status: "error" });
  expect(result.error).toContain(String(MAX_RESEARCH_TURNS.quick));
});

test("pages the run opens are counted", async () => {
  script.push(
    { tool: "web_fetch", args: { url: "https://a.example/report", render: true } },
    { tool: "research_report", args: { markdown: "# Report", final: true } },
    { text: "Done." },
  );
  const result = await research();
  expect(result.report).not.toBeNull();

  const [saved] = await host.gateway.listChatSessions(CHAT);
  const sessions = (await host.handle({ type: "list_sessions" })) as { path: string }[];
  const path = sessions.find((session) => session.path.includes(saved?.id ?? "-"))?.path ?? "";
  await host.handle({ type: "open_session", path });
  const opened = (await host.handle({ type: "get_snapshot" })) as AgentSnapshot;
  expect(opened.research?.visited).toBe(1);
});
