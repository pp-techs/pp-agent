import * as React from "react";
import type { ChatMessage, DesktopBridge } from "@workspace/shared";
import { Marker, MarkerContent, MarkerIcon } from "@workspace/ui/components/marker";
import {
  MessageScroller,
  MessageScrollerButton,
  MessageScrollerContent,
  MessageScrollerItem,
  MessageScrollerProvider,
  MessageScrollerViewport,
} from "@workspace/ui/components/message-scroller";
import { Spinner } from "@workspace/ui/components/spinner";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";

import { ChatOutline, outlineTurns } from "@/components/chat/chat-outline";
import { ChatMessageView, PendingMessageView } from "@/components/chat/chat-message";
import {
  ChatThreadProvider,
  type ChatThreadContextValue,
} from "@/components/chat/chat-thread-context";
import { useBranchSession, useEditMessage, useRegenerate, useRespondApproval } from "@/lib/queries";
import { useChatStore } from "@/stores/chat-store";

interface ThreadRow {
  message: ChatMessage;
  index: number;
  /** Replies of the same finished run that fold into this one. */
  earlier?: ChatMessage[];
  workedMs?: number;
}

/**
 * The rows of the thread. A run is the replies between two questions; once it is finished and did
 * more than answer (it thought or used tools), its replies fold into the last one, which shows
 * "Worked for …" over the steps and keeps its answer in view.
 */
function threadRows(messages: ChatMessage[], running: boolean): ThreadRow[] {
  const rows: ThreadRow[] = [];
  let start = 0;
  while (start < messages.length) {
    if (messages[start].role !== "assistant") {
      rows.push({ message: messages[start], index: start });
      start++;
      continue;
    }
    let end = start;
    while (messages[end + 1]?.role === "assistant") end++;
    const run = messages.slice(start, end + 1);
    const finished = end < messages.length - 1 || !running;
    const steps = run.some((reply) => reply.parts.some((part) => part.type !== "text"));
    if (!finished || !steps) {
      run.forEach((message, i) => rows.push({ message, index: start + i }));
    } else {
      const final = run[run.length - 1];
      const asked = messages[start - 1];
      const ms =
        asked?.role === "user" && asked.at !== undefined && final.endedAt !== undefined
          ? final.endedAt - asked.at
          : undefined;
      rows.push({
        message: final,
        index: end,
        earlier: run.slice(0, -1),
        workedMs: ms !== undefined && ms >= 1000 ? ms : undefined,
      });
    }
    start = end + 1;
  }
  return rows;
}

export function ChatThread({ bridge }: { bridge: DesktopBridge }) {
  const messages = useChatStore((state) => state.messages);
  const pending = useChatStore((state) => state.pending);
  const echoKeys = useChatStore((state) => state.echoKeys);
  const sessionPath = useChatStore((state) => state.sessionPath);
  const approvalsById = useChatStore((state) => state.approvals);
  const approvals = React.useMemo(() => Object.values(approvalsById), [approvalsById]);
  const running = useChatStore((state) => state.status === "running");
  const { t } = useTranslation("chat");
  const respondApproval = useRespondApproval(bridge);
  const regenerate = useRegenerate(bridge);
  const branchSession = useBranchSession(bridge);
  const editMessage = useEditMessage(bridge);
  // `mutate` keeps its identity, so the actions do too.
  const { mutate: respond } = respondApproval;
  const { mutate: regenerateAnswer } = regenerate;
  const { mutate: branch } = branchSession;
  const { mutate: edit } = editMessage;
  const actions = React.useMemo<ChatThreadContextValue["actions"]>(() => {
    const onError = (error: Error) => toast.error(error.message);
    return {
      respondApproval: (requestId, approved, remember) =>
        respond({ requestId, approved, remember }, { onError }),
      regenerate: () => regenerateAnswer(undefined, { onError }),
      branchSession: (entryId) => branch(entryId, { onError }),
      editMessage: (entryId, change, onSuccess) =>
        edit({ entryId, ...change }, { onSuccess, onError }),
    };
  }, [respond, regenerateAnswer, branch, edit]);
  const responding = respondApproval.isPending;
  const regenerating = regenerate.isPending;
  const branching = branchSession.isPending;
  const editing = editMessage.isPending;
  // Rebuilt only when what the messages read changes, not on every streamed update.
  const thread = React.useMemo<ChatThreadContextValue>(
    () => ({
      state: { busy: running, approvals, responding, regenerating, branching, editing },
      actions,
      meta: { bridge },
    }),
    [running, approvals, responding, regenerating, branching, editing, actions, bridge],
  );

  const sending = pending !== null;
  // The run has nothing on screen yet while the answer is still just a working agent: no reply
  // yet, or the last step has finished (a tool, or the person's answer to a question) and the
  // model has not written anything after it.
  const last = pending ?? messages.at(-1);
  const lastPart = last?.role === "assistant" ? last.parts.at(-1) : undefined;
  const waiting =
    running &&
    (last === undefined ||
      last.role !== "assistant" ||
      lastPart === undefined ||
      (lastPart.type === "tool" &&
        (lastPart.status === "done" ||
          lastPart.status === "error" ||
          lastPart.status === "denied")));

  // A sent message keeps the key of its optimistic copy, and both sit in one list. The scroller
  // would otherwise take the swap for a new row and jump to the first message of the chat.
  // Rebuilt only when the messages change, not when the thread renders for another reason.
  const rows = React.useMemo(
    () => [
      ...threadRows(messages, running).map((row) => ({
        key: echoKeys[row.message.id] ?? row.message.id,
        message: row.message,
        last: row.index === messages.length - 1,
        sending: false,
        earlier: row.earlier,
        workedMs: row.workedMs,
      })),
      ...(pending
        ? [
            {
              key: pending.id,
              message: pending,
              last: false,
              sending: true,
              earlier: undefined,
              workedMs: undefined,
            },
          ]
        : []),
    ],
    [messages, pending, echoKeys, running],
  );

  const turns = React.useMemo(() => outlineTurns(rows), [rows]);

  return (
    <ChatThreadProvider value={thread}>
      {/* Each chat gets its own scroller state: it opens at the end, whatever was open before. */}
      <MessageScrollerProvider key={sessionPath} autoScroll>
        <MessageScroller>
          <MessageScrollerViewport>
            <MessageScrollerContent
              aria-busy={running}
              className="mx-auto w-full max-w-3xl gap-6 px-4 py-4 md:px-6 md:py-6"
            >
              {rows.map((row) => (
                <MessageScrollerItem
                  key={row.key}
                  messageId={row.key}
                  scrollAnchor={row.message.role === "user"}
                >
                  {row.sending ? (
                    <PendingMessageView message={row.message} />
                  ) : (
                    <ChatMessageView
                      message={row.message}
                      last={row.last}
                      streaming={running && row.last}
                      earlier={row.earlier}
                      workedMs={row.workedMs}
                    />
                  )}
                </MessageScrollerItem>
              ))}
              {(sending || waiting) && (
                <Marker role="status">
                  <MarkerIcon>
                    <Spinner />
                  </MarkerIcon>
                  <MarkerContent className="shimmer motion-reduce:shimmer-none">
                    {sending ? t("message.sending") : t("message.thinking")}
                  </MarkerContent>
                </Marker>
              )}
            </MessageScrollerContent>
          </MessageScrollerViewport>
          <ChatOutline turns={turns} />
          <MessageScrollerButton />
        </MessageScroller>
      </MessageScrollerProvider>
    </ChatThreadProvider>
  );
}
