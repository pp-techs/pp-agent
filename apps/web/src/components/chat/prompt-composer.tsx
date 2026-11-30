import * as React from "react";
import type { DesktopBridge } from "@workspace/shared";
import {
  InputGroup,
  InputGroupButton,
  InputGroupTextarea,
} from "@workspace/ui/components/input-group";
import { useQuery } from "@tanstack/react-query";
import { ArrowUpIcon, SquareIcon } from "lucide-react";
import { cn } from "@workspace/ui/lib/utils";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";

import { ComposerAttachments } from "@/components/chat/composer-attachments";
import { ComposerMenu } from "@/components/chat/composer-menu";
import { ComposerToken } from "@/components/chat/composer-token";
import { GoalBanner } from "@/components/chat/goal-banner";
import { HelperPanel } from "@/components/chat/helper-panel";
import { QueuedMessages } from "@/components/chat/queued-messages";
import { SendModeMenu } from "@/components/chat/send-mode-menu";
import { ResearchBanner } from "@/components/chat/research-banner";
import { TodoPanel } from "@/components/chat/todo-panel";
import { ModelPicker } from "@/components/chat/model-picker";
import { SlashSuggestions } from "@/components/chat/slash-suggestions";
import { YoloButton } from "@/components/chat/yolo-button";
import { VoiceControls } from "@/components/chat/voice-controls";
import { SettingsModal } from "@/components/modals/settings-modal";
import { useSendMessage } from "@/hooks/use-send-message";
import { useVoiceRecorder } from "@/hooks/use-voice-recorder";
import { voiceQuery } from "@/lib/extension-queries";
import { parseGoalCommand, type GoalParams } from "@/lib/goal";
import { parseResearchCommand, type ResearchStart } from "@/lib/research";
import {
  useAbort,
  useGoalPending,
  useResearchPending,
  useRespondQuestion,
  useSetGoal,
  useSetResearch,
} from "@/lib/queries";
import {
  filterSlashItems,
  findTypedCommand,
  focusComposer,
  leadingTokens,
  type SlashItem,
  slashQuery,
  slashText,
  tokensPrefix,
  useSlashItems,
} from "@/lib/slash-commands";
import { splitTokens } from "@/lib/attachment-tokens";
import { insertTranscript } from "@/lib/voice-input";
import { QuestionCard } from "@/components/chat/question-card";
import { useChatStore } from "@/stores/chat-store";
import { addFiles, useComposerStore } from "@/stores/composer-store";
import { useWebSession } from "@/lib/web-bridge";

const MICROPHONE_AVAILABLE = window.isSecureContext && Boolean(navigator.mediaDevices);

export function PromptComposer({ bridge, disabled }: { bridge: DesktopBridge; disabled: boolean }) {
  // Always two rows: the text on top, the controls below.
  const formRef = React.useRef<HTMLFormElement>(null);
  const running = useChatStore((state) => state.status === "running");
  /** The last send is not with the conversation yet; a second one would look like it never left. */
  const sending = useChatStore((state) => state.pending !== null);
  /** The web app copies files to the computer first; a message sent now would leave them out. */
  const uploading = useWebSession((state) => state.uploads > 0);
  const draft = useComposerStore((state) => state.draft);
  const attachments = useComposerStore((state) => state.attachments);
  const { setDraft, remove } = useComposerStore.getState();
  const abort = useAbort(bridge);
  const respondQuestion = useRespondQuestion(bridge);
  const setGoal = useSetGoal(bridge);
  const goalPending = useGoalPending();
  const setResearch = useSetResearch(bridge);
  const researchPending = useResearchPending();
  // The agent's question takes the place of the composer until it is answered.
  const question = useChatStore((state) => Object.values(state.questions)[0]);
  const asking = question !== undefined;
  const send = useSendMessage(bridge);
  const { t } = useTranslation(["chat", "common"]);
  const { commands, skills } = useSlashItems(bridge);
  const textareaRef = React.useRef<HTMLTextAreaElement>(null);
  const fileInputRef = React.useRef<HTMLInputElement>(null);
  const highlightRef = React.useRef<HTMLDivElement>(null);
  const voice = useQuery(voiceQuery(bridge));

  /** Writes the transcript into the draft at the cursor; the person sends it when ready. */
  function insertText(transcript: string) {
    if (!transcript) return;
    const textarea = textareaRef.current;
    const current = useComposerStore.getState().draft;
    // The textarea holds the draft without the chip's prefix; the transcript goes in the draft.
    const offset = textarea ? current.length - textarea.value.length : 0;
    const start = textarea ? textarea.selectionStart + offset : current.length;
    const end = textarea ? textarea.selectionEnd + offset : start;
    const result = insertTranscript(current, transcript, start, end);
    setDraft(result.draft);
    requestAnimationFrame(() => {
      textareaRef.current?.focus();
      textareaRef.current?.setSelectionRange(result.caret - offset, result.caret - offset);
    });
  }

  const recorder = useVoiceRecorder(bridge, insertText);
  const canSend =
    !disabled &&
    !uploading &&
    recorder.state === "idle" &&
    (draft.trim().length > 0 || attachments.length > 0);

  /** Starts recording; when voice input is not set up, explains and opens its setting instead. */
  async function onMicrophone() {
    const view = voice.data ?? (await voice.refetch()).data;
    if (!view?.ready) {
      toast.info(t("composer.voice.notConfigured"));
      void SettingsModal.show({ bridge, section: "models" });
      return;
    }
    void recorder.start();
  }

  // Suggestions follow the `/` token being typed; Escape hides them until the text changes.
  const [activeIndex, setActiveIndex] = React.useState(0);
  const [dismissedFor, setDismissedFor] = React.useState<string | null>(null);
  // The skills (or `/goal`) the message starts with are shown as chips; the textarea holds the rest.
  const { tokens, prefix } = leadingTokens(draft, skills);
  const text = draft.slice(prefix.length);
  const textParts = splitTokens(text);
  const slash = slashQuery(text);
  // Skills can be added at any point of the text; a command only opens an empty message.
  const suggestions = ((): SlashItem[] => {
    // `/goal` and `/research` take the rest of the message, so nothing is suggested after them.
    if (slash === null || tokens.some((token) => token.kind === "command")) return [];
    const picked = new Set(tokens.map((token) => token.name));
    const items =
      tokens.length > 0 || slash.start > 0
        ? skills.filter((item) => !picked.has(item.name))
        : [...commands, ...skills];
    return filterSlashItems(items, slash.query);
  })();
  const showSuggestions = !disabled && suggestions.length > 0 && dismissedFor !== draft;
  const active = Math.min(activeIndex, Math.max(suggestions.length - 1, 0));

  function pickItem(item: SlashItem) {
    setActiveIndex(0);
    if (item.kind === "command") {
      setDraft("");
      item.run();
    } else {
      // The `/word` being typed becomes a chip in front; the text around it stays. A skill
      // already picked is not added twice.
      const kept = slash === null ? text : text.slice(0, slash.start);
      const added = tokens.some((token) => token.kind === "skill" && token.name === item.name)
        ? ""
        : slashText(item);
      setDraft(prefix + added + kept);
    }
    focusComposer();
  }

  /** Runs `/goal …` typed in full; the draft comes back when it fails. */
  function runGoal(params: GoalParams) {
    const text = draft;
    setDraft("");
    setGoal.mutate(params, {
      onError: (error) => {
        // Keep what was typed while the command was pending.
        if (useComposerStore.getState().draft === "") setDraft(text);
        toast.error(error.message);
      },
    });
  }

  /** Starts a research run from `/research`; the draft comes back when it fails. */
  function runResearch(params: ResearchStart) {
    const text = draft;
    setDraft("");
    setResearch.mutate(params, {
      onError: (error) => {
        if (useComposerStore.getState().draft === "") setDraft(text);
        toast.error(error.message);
      },
    });
  }

  /** Drops one chip; the others and the text after them stay. */
  function removeToken(index: number) {
    setDraft(tokensPrefix(tokens.filter((_, at) => at !== index)) + text);
    textareaRef.current?.focus();
  }

  function onSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const command = attachments.length === 0 ? findTypedCommand(commands, draft) : undefined;
    const goal = attachments.length === 0 ? parseGoalCommand(draft) : null;
    const parsedResearch = attachments.length === 0 ? parseResearchCommand(draft) : null;
    if (command) pickItem(command);
    else if (goal) {
      if (!disabled && !sending && !goalPending) runGoal(goal);
    } else if (parsedResearch) {
      if (!disabled && !sending && !researchPending)
        runResearch({
          action: "start",
          question: parsedResearch.question,
          depth: parsedResearch.depth ?? "standard",
        });
    } else if (canSend && !sending) send(draft);
  }

  /** Stops the answer; messages the agent had not read yet go back into the draft. */
  function stop() {
    const { steering, followUp } = useChatStore.getState().queue;
    const unread = [...steering, ...followUp];
    abort.mutate(undefined, {
      onSuccess: () => {
        if (unread.length === 0) return;
        const current = useComposerStore.getState().draft;
        setDraft([...unread, current].filter(Boolean).join("\n\n"));
      },
      onError: (error) => toast.error(error.message),
    });
  }

  async function attach(files: File[]) {
    if (files.length === 0) return;
    try {
      await addFiles(bridge, files);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error));
    }
  }

  function onPaste(event: React.ClipboardEvent<HTMLTextAreaElement>) {
    const files = Array.from(event.clipboardData.files);
    if (files.length === 0) return;
    event.preventDefault();
    void attach(files);
  }

  function onKeyDown(event: React.KeyboardEvent<HTMLTextAreaElement>) {
    if (event.nativeEvent.isComposing) return;
    const { selectionStart, selectionEnd } = event.currentTarget;
    if (
      tokens.length > 0 &&
      event.key === "Backspace" &&
      selectionStart === 0 &&
      selectionEnd === 0
    ) {
      event.preventDefault();
      removeToken(tokens.length - 1);
      return;
    }
    if (showSuggestions) {
      const count = suggestions.length;
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        setActiveIndex((active + (event.key === "ArrowDown" ? 1 : count - 1)) % count);
        return;
      }
      if (event.key === "Tab" || (event.key === "Enter" && !event.shiftKey)) {
        const item = suggestions[active];
        // Enter on a command typed in full runs it; otherwise Enter and Tab pick the highlight.
        if (item) {
          event.preventDefault();
          pickItem(item);
          return;
        }
      }
      if (event.key === "Escape") {
        event.preventDefault();
        setDismissedFor(draft);
        return;
      }
    }
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      // While the agent answers, Enter steers, Alt+Enter holds the message until the agent has
      // finished, and Ctrl/Cmd+Enter stops the answer and sends it at once.
      if (running && (event.altKey || event.metaKey || event.ctrlKey)) {
        if (canSend && !sending) send(draft, event.altKey ? "followUp" : "interrupt");
        return;
      }
      formRef.current?.requestSubmit();
    }
  }

  // Hidden rather than removed, so the draft and attachments are still there after the answer.
  const wasAsking = React.useRef(false);
  React.useEffect(() => {
    if (wasAsking.current && !asking) textareaRef.current?.focus();
    wasAsking.current = asking;
  }, [asking]);

  return (
    <>
      {question && (
        <div className="mx-auto w-full max-w-3xl px-3 pb-[max(var(--safe-bottom),0.75rem)] md:px-6 md:pb-6">
          {/* The composer is hidden while the agent asks; the switch stays within reach. */}
          <div className="mb-1 flex justify-end">
            <YoloButton bridge={bridge} />
          </div>
          <QuestionCard
            key={question.requestId}
            request={question}
            responding={respondQuestion.isPending}
            onRespond={(requestId, answers) =>
              respondQuestion.mutate(
                { requestId, answers },
                { onError: (error) => toast.error(error.message) },
              )
            }
          />
        </div>
      )}
      <HelperPanel />
      <TodoPanel />
      <GoalBanner bridge={bridge} />
      <ResearchBanner bridge={bridge} />
      <QueuedMessages bridge={bridge} />
      <form
        ref={formRef}
        onSubmit={onSubmit}
        hidden={asking}
        // A phone keeps the box clear of the home indicator, with narrower gutters.
        className="relative mx-auto w-full max-w-3xl px-3 pb-[max(var(--safe-bottom),0.75rem)] md:px-6 md:pb-6"
      >
        {showSuggestions && (
          <SlashSuggestions
            items={suggestions}
            activeIndex={active}
            onHover={setActiveIndex}
            onPick={pickItem}
          />
        )}
        <InputGroup className="h-auto flex-col rounded-[28px] bg-muted/60 has-[[data-slot=input-group-control]:focus-visible]:border-transparent has-[[data-slot=input-group-control]:focus-visible]:ring-0 dark:bg-input/40">
          {attachments.length > 0 && (
            <ComposerAttachments attachments={attachments} onRemove={remove} />
          )}
          <div className="flex w-full flex-wrap items-end gap-1 p-2">
            <ComposerMenu
              bridge={bridge}
              disabled={disabled}
              commands={commands}
              skills={skills}
              onAttach={() => fileInputRef.current?.click()}
              onPick={pickItem}
            />
            <YoloButton bridge={bridge} />
            {/* The first row: the skills (or `/goal`) the message starts with as chips, then the text. */}
            <div className="order-first flex basis-full flex-wrap items-start">
              {tokens.map((token, index) => (
                <ComposerToken
                  key={`${token.kind}:${token.name}`}
                  kind={token.kind}
                  name={token.name}
                  disabled={disabled}
                  onRemove={() => removeToken(index)}
                />
              ))}
              {/* The attachment marks in the text sit on a soft pill; the text is the textarea's own,
                  this layer behind it only paints the pills and must line up with it exactly. */}
              <div
                className={cn("relative flex min-w-0 flex-1", tokens.length > 0 && "basis-full")}
              >
                {textParts.some((part) => part.token) && (
                  <div
                    ref={highlightRef}
                    aria-hidden
                    className="pointer-events-none absolute inset-0 overflow-hidden px-3 py-2 [scrollbar-gutter:stable] text-base break-words whitespace-pre-wrap text-transparent md:text-sm"
                  >
                    {textParts.map((part, index) =>
                      part.token ? (
                        <mark key={index} className="rounded-md bg-foreground/10 text-transparent">
                          {part.text}
                        </mark>
                      ) : (
                        part.text
                      ),
                    )}
                    {/* A trailing newline needs a line of its own, as in the textarea. */}
                    {"\u200b"}
                  </div>
                )}
                <InputGroupTextarea
                  ref={textareaRef}
                  value={text}
                  onChange={(event) => {
                    setDraft(prefix + event.target.value);
                    setActiveIndex(0);
                  }}
                  onPaste={onPaste}
                  placeholder={
                    disabled
                      ? t("composer.placeholderDisconnected")
                      : running
                        ? t("composer.placeholderRunning")
                        : t("composer.placeholder")
                  }
                  aria-label={t("composer.ariaLabel")}
                  data-composer-input
                  aria-controls={showSuggestions ? "slash-suggestions" : undefined}
                  aria-activedescendant={showSuggestions ? `slash-option-${active}` : undefined}
                  className="relative max-h-52 min-h-9 px-3 py-2 [scrollbar-gutter:stable]"
                  disabled={disabled}
                  onKeyDown={onKeyDown}
                  onScroll={(event) => {
                    if (highlightRef.current)
                      highlightRef.current.scrollTop = event.currentTarget.scrollTop;
                  }}
                />
              </div>
            </div>
            {/* The model (with its thinking level) takes the room left on the controls row. */}
            <div className="flex min-w-0 flex-1 justify-end">
              <ModelPicker bridge={bridge} />
            </div>
            {/* Browsers allow the microphone only on secure pages; the web app on the local
                network is plain HTTP, so it has no voice input. */}
            {MICROPHONE_AVAILABLE && (
              <VoiceControls
                state={recorder.state}
                startedAt={recorder.startedAt}
                disabled={disabled}
                onStart={() => void onMicrophone()}
                onStop={recorder.stop}
                onCancel={recorder.cancel}
              />
            )}
            {/* Mid-answer, a message typed turns the stop button into a send button. */}
            {running && !canSend ? (
              <InputGroupButton
                type="button"
                variant="default"
                size="icon-sm"
                className="size-9 rounded-full"
                aria-label={t("common:actions.stop")}
                onClick={stop}
              >
                <SquareIcon className="fill-current" />
              </InputGroupButton>
            ) : (
              <>
                {running && canSend && !sending && (
                  <SendModeMenu onSend={(mode) => send(draft, mode)} />
                )}
                <InputGroupButton
                  type="submit"
                  variant="default"
                  size="icon-sm"
                  disabled={!canSend || sending}
                  className="size-9 rounded-full"
                  aria-label={running ? t("composer.steer") : t("common:actions.send")}
                >
                  <ArrowUpIcon />
                </InputGroupButton>
              </>
            )}
          </div>
        </InputGroup>
        <input
          ref={fileInputRef}
          type="file"
          multiple
          hidden
          tabIndex={-1}
          onChange={(event) => {
            void attach(Array.from(event.currentTarget.files ?? []));
            // The same file can be picked again.
            event.currentTarget.value = "";
          }}
        />
      </form>
    </>
  );
}
