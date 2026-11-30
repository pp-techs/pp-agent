import type { Attachment, ChatMessage, ChatPart, DesktopBridge } from "@workspace/shared";
import { toast } from "sonner";

import { usePrompt } from "@/lib/queries";
import { newId } from "@/lib/id";
import { useChatStore } from "@/stores/chat-store";
import { useComposerStore } from "@/stores/composer-store";

/**
 * What the person sent, as they typed and attached it. Shown at once so the message does not look
 * lost while the conversation saves it; the conversation's own copy replaces it.
 */
function pendingMessage(text: string, attachments: Attachment[]): ChatMessage {
  const parts: ChatPart[] = [];
  if (text) parts.push({ type: "text", text });
  for (const attachment of attachments) {
    if (attachment.data)
      parts.push({ type: "image", mimeType: attachment.mimeType, data: attachment.data });
    else if (attachment.path)
      parts.push({ type: "file", name: attachment.name, path: attachment.path });
  }
  return { id: newId(), role: "user", parts };
}

/**
 * Sends `text` with the composer's attachments and clears the composer. The message shows in the
 * thread right away, or, while the agent is answering, in the queue of messages it has not read
 * yet: `steer` reaches it after the tool calls running now, `followUp` once it has finished, and
 * `interrupt` stops the answer and starts the next one from the message. When
 * sending fails, the text and attachments go back into the composer so nothing is lost.
 */
export function useSendMessage(bridge: DesktopBridge) {
  const prompt = usePrompt(bridge);
  return (text: string, delivery: "steer" | "followUp" | "interrupt" = "steer") => {
    const { attachments, setDraft, clear, restore } = useComposerStore.getState();
    const { setPending, status } = useChatStore.getState();
    // A message queued mid-answer is not in the thread until the agent reads it; one that
    // interrupts it takes its place at once.
    if (status !== "running" || delivery === "interrupt")
      setPending(pendingMessage(text, attachments));
    setDraft("");
    clear();
    // `mutateAsync`: a callback passed to `mutate` runs only for the latest call, and several
    // messages can be in flight while the agent answers.
    prompt
      .mutateAsync({
        text,
        attachments: attachments.map(({ id: _id, preview: _preview, ...attachment }) => attachment),
        delivery,
      })
      .catch((error: Error) => {
        setPending(null);
        setDraft(text);
        restore(attachments);
        toast.error(error.message);
      });
  };
}
