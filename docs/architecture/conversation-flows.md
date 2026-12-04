# Conversation flows

How a prompt becomes a streamed reply, and how tool calls are gated. Code: `AgentHost` in `packages/agent-core/src/index.ts`, `packages/agent-core/src/attachments.ts`, `packages/agent-core/src/transcript.ts`, `packages/agent-core/src/tools.ts`.

## Sending a prompt with attachments

Attachments reach the daemon as `Attachment` objects with either a `path` (picked with `files.pick()` or dropped, resolved by `files.pathFor`) or base64 `data` (pasted images).

```mermaid
sequenceDiagram
  actor U as Person
  participant R as Renderer
  participant M as Main process
  participant A as Daemon
  participant Pi as Pi AgentSession
  participant LLM as Model provider
  U->>R: Send text + attachments
  R->>R: useSendMessage clears the composer
  R->>M: agent command prompt { text, attachments }
  M->>A: command (id)
  A->>A: requireSession, check currentModel (else "Choose a model…")
  A->>A: buildPrompt: images resized inline, other files copied to workspace/attachments/
  A->>Pi: session.prompt(text + attached_files block, { images })
  A-->>R: result ok (run started, not finished)
  Pi->>LLM: stream request
  Pi-->>A: agent_start
  A-->>R: status running
  Pi-->>A: message_start (user)
  A-->>R: message (user parts: text, images, files, skill)
  loop streaming
    LLM-->>Pi: tokens
    Pi-->>A: message_update (assistant)
    A->>A: Transcript buffers, flushes every 50 ms
    A-->>R: message (same id, replaced)
  end
  Pi-->>A: tool_execution_start / tool_execution_end
  A-->>R: message (tool part status and output)
  Pi-->>A: agent_settled
  A->>A: transcript.flush, applyPending()
  A-->>R: status idle, sessions_changed
```

Details:

- **Attachment handling.** PNG, JPEG, GIF and WebP go to the model as image content, downscaled with Pi's `resizeImage`. Any other file must have a path; it is copied into `<workspace>/attachments/<timestamp>-<name>` and listed in an `<attached_files>` block appended to the text so the agent can open it (for office files and PDFs with `read_document`). Preparing attachments happens before the command resolves, so a bad attachment fails the send and the renderer restores the draft and attachments.
- **Empty text.** If only attachments are sent, the text becomes "Please take a look at the attached files."
- **While a run is active.** A prompt sent while Pi is streaming is queued: `prompt.delivery` is `steer` (default; read after the tool calls running now, Pi's `streamingBehavior: "steer"`) or `followUp` (read once the run has finished). Pi's `queue_update` becomes the `queue` event, and `AgentSnapshot.queue` carries the same lists (the person's text, without skill or file blocks); a queued message enters the transcript only when Pi reads it (`message_start`). `abort` clears the queue first so no queued message starts another turn; the composer puts the unread text back in the draft. `change_queued { from, index, text, to }` (`text` must match the message at `index`, so a list that moved on is refused) moves a queued message to the other list, interrupts with it, or drops it: Pi cannot remove one queued message, so the host empties both queues and queues the others again from its own record of what was sent (`ConversationState.queued`, which keeps the images Pi's lists lack). Enter steers, Alt+Enter sends a follow-up, Ctrl/Cmd+Enter (`interrupt`: deny pending approvals, `session.abort()`, then prompt; an active goal or research run stays active, unlike on Stop (`ConversationState.interrupted`)) stops the answer and sends at once, and a typed message turns the stop button into a send button.
- **Run errors.** `session.prompt()` resolves only when the run ends; its rejection becomes an `error` event, not a command failure.
- **Transcript projection.** `Transcript` turns Pi's `AgentMessage`s into `ChatMessage`s. Assistant messages own their tool-call parts; tool status and output are folded into those parts. Upserts are coalesced (50 ms) so a long reply does not send one IPC message per token; tool output shown in the UI is capped at 8,000 characters (the model still receives the full result). User messages are split back into text, attached files (from the `<attached_files>` block) and an invoked skill (`/skill:<name>` via Pi's `parseSkillBlock`).
- **Opening a saved conversation** rebuilds the transcript without per-message events and sends one `snapshot`.

Other conversation commands: `abort` (denies pending approvals first, then `session.abort()`), `new_chat` and `open_session` (abort, dispose, start a new `AgentSession`), `compact` (refused while running; Pi summarises older messages), `rename_session`, `delete_session` (also clears the pin), `list_sessions` (non-empty sessions across all workspaces, newest first, titled by name or first message; each carries `pinned`), `pin_session`, `search_sessions` (see `agent/history.ts`), `export_session` (see `agent/export.ts`) and `get_usage`.

Message actions (`regenerate`, `edit_message`, `branch_session`) throw "Wait for the answer to finish." while a run or compaction is active. Every user and assistant `ChatMessage` carries `entryId`, the id of its Pi session entry (`Transcript.load` tags saved messages; `setEntryIds` tags new ones when the run settles). `regenerate` and `edit_message` move the leaf to the entry before the user message (`session.navigateTree`, or `branch`/`resetLeaf` when that message is the leaf) and send the message again; the dropped messages stay in the file as another branch of the tree. `branch_session` opens the file in a second `SessionManager`, calls `createBranchedSession` up to the end of the chosen turn (an assistant message keeps its tool results), names the copy "<title> (branch)" and opens it.

## Approval gate

Renderer ↔ daemon arrows in the diagrams below are relayed by the preload bridge and the main process.

Every tool call passes through the `approval-gate` extension registered first in `startSession`. It listens to Pi's `tool_call` event and either lets the call run, blocks it with a reason the model sees, or waits for the person.

### Deciding

1. **Tier** (`toolTier`): built-in tools have a fixed tier (`read`, `ls`, `find`, `grep`, `read_document`, `current_datetime`, `web_search`, `web_fetch`, `ask_user` → read; `write`, `edit` → write; `bash`, `powershell` → exec; discovery tools `codemode`, `tool_search`, `list_mcp_resources`, `list_mcp_resource_templates`, `read_mcp_resource` → read). The `browser` tool is tiered per action (`browserActionTier`): `tabs`, `select`, `snapshot`, `text`, `screenshot`, `scroll` and `wait` → read; every other action (loading a page, `back`, `forward`, `reload`, clicking, typing, pressing keys, `close`, running JavaScript) → write. MCP tools (`mcp__<server>__<tool>`) are read only when the server annotates them `readOnlyHint` **and** the person marked that server `trusted` in `mcp.json` (`McpConfigFile.trustedServers()`); otherwise write. Any unknown tool is exec.
2. **Rule** (`toolRule`): the shell tool of this platform is `off` (locked) unless shell is enabled in Settings, then `ask`, or `allow` when its own policy is `allow` (the rule then carries a `warning`); the other platform's shell is always `off`; discovery tools are always `allow` (locked). Others use the tool policy from `settings.json`, defaulting to `auto` (`edit` defaults to `off`). `auto` means `allow` for the read tier and `ask` otherwise. Yolo mode turns every rule that is not `off` into `allow`.
3. **Call** (`callRule`), on top of the rule, with where the call reaches and who the chat answers:
   - **Paths** (`pathAccess`, `path-access.ts`) for `read`, `ls`, `find`, `grep` and `read_document`. The path is resolved the way Pi does (`~`, a leading `@`, `file://`, Git Bash/WSL paths on Windows) and symbolic links are followed. Inside the workspace or the installed skills folder → the rule applies. Outside → `ask` even under `auto` or `allow`; yolo mode allows it. The app's data folder (the folder holding `settings.json`) and `~/.ssh` are always refused, yolo included, and so is a recursive `find`/`grep` of a folder that contains one of them (with the home folder as workspace, `grep .` is refused and the model must search a narrower folder).
   - **Chats other people talk in** (`ChatAccess`): any chat session that is not the paired owner's own private chat (`members`) ignores yolo mode and asks the owner before every tool, except locked discovery tools and `todo_write`, `ask_user`, `current_datetime`, which touch nothing outside the chat. While nobody is paired (`unpaired`) those tools are off. The rule is decided per chat, not per sender, so the owner's own messages in a group get the same restrictions.
4. `off` → blocked ("turned off in Settings", or the refused folder). Tools that are off stay registered because codemode can reach any registered tool, so the gate is the enforcement point.
5. The current agent's tool list (`agentAllowsTool`) → blocked when the agent may not use an app tool. MCP tools follow the agent's MCP servers instead; discovery tools stay available.
6. `allow` → runs. `ask` → approval request. A read outside the workspace says so in the card's title.

### Asking

```mermaid
sequenceDiagram
  participant LLM as Model
  participant Pi as Pi AgentSession
  participant G as approval-gate extension
  participant A as AgentHost
  participant R as Renderer
  actor U as Person
  LLM-->>Pi: tool call (write / exec / MCP)
  Pi->>G: tool_call { toolCallId, parentToolCallId?, toolName, input }
  G->>G: tier, rule, path and chat check, agent check
  G->>A: requestApproval({ requestId, toolCallId, anchorToolCallId, tier, title, detail })
  A->>A: tool part status awaiting-approval
  A-->>R: approval_requested
  R->>U: approval card under the anchored tool step
  U->>R: Approve or Deny
  R->>A: agent command respond_approval { requestId, approved }
  A->>A: tool part status running or denied
  A-->>R: approval_resolved
  alt approved
    G-->>Pi: undefined (tool runs)
  else denied
    G-->>Pi: block "The user declined this action."
  end
```

`describeToolCall` builds the title and detail the person sees: "Save `<path>`" with the content for `write`, "Edit `<path>`" with the edits, "Run a command" with the command for the shell, "Use “tool” in server" with the arguments for MCP tools. The detail is the full text, scheduled-task details included. Chat channels clip it for their cards (Telegram 1500, Zalo 1200 characters) with `clipMiddle` (`channels/shared/clip.ts`), which keeps the start and the end around a "… N characters hidden …" line, because the end of a long command is where it can hide what it does.

### `delegate_task` helpers

A helper has nobody to approve anything, so its own gate (`readOnlyGuard` in `subagent.ts`) blocks every tool not on its read-only list and every file read that `pathAccess` does not place inside the workspace. A helper started under a named agent gets `delegatedTools`: that agent's helper tools limited to the ones the calling agent may use, so delegating never adds a tool the caller lacks.

### Codemode and nested calls

With MCP exposure `codemode` (the default), the model writes a script that calls tools itself. `codemode` is a discovery tool, so the script starts without asking; each tool the script calls raises its own `tool_call` event with `parentToolCallId` set to the codemode call. The gate sets `anchorToolCallId = parentToolCallId ?? toolCallId`; the renderer shows the approval on the tool step whose `toolCallId` equals the anchor (`apps/web/src/components/chat/chat-message.tsx`), because the nested call has no step of its own in the transcript.

```mermaid
sequenceDiagram
  participant Pi as Pi AgentSession
  participant CM as codemode tool
  participant G as approval-gate
  participant R as Renderer
  Pi->>G: tool_call codemode (id c1)
  G-->>Pi: allow (discovery tool)
  Pi->>CM: run script
  CM->>G: tool_call mcp__crm__update_deal (id t7, parent c1)
  G-->>R: approval_requested { toolCallId t7, anchorToolCallId c1 }
  R->>R: card shown under the codemode step c1
```

### Abort and pending approvals

A pending approval blocks the run, so `abort`, `new_chat`, `open_session` and `delete_session` of the open conversation first deny every pending approval (`denyAllApprovals`) and skip every open question (`skipAllQuestions`), then abort the session. Pending approvals and questions are part of the snapshot, so a renderer reload shows them again.

## Questions (`ask_user`)

`ask_user` (`packages/agent-core/src/ask.ts`) lets the model ask one to five multiple-choice questions and wait. It is a read-tier tool: it passes the approval gate like `todo_write`, and Settings › Advanced › Tools or the agent's tool list can still turn it off. The person picks options (one, or several when `multi`) or types their own answer ("Other", added by the app; the model may not offer an option called Other). The call is validated twice: Pi checks the schema (1–5 questions, 2–6 options each, text lengths) and `checkQuestions` checks unique ids and labels.

How a question reaches the person is the session's `SessionScope.askUser`, like `approvalGate`:

| Session                    | `askUser`                                                                                           |
| -------------------------- | --------------------------------------------------------------------------------------------------- |
| Open conversation (window) | `requestQuestion`: the tool part becomes `awaiting-answer`, `question_requested` goes to the window |
| Telegram chat turn         | `askQuestionInChat` → `TurnHooks.askQuestion` → `TelegramQuestions`                                 |
| Scheduled run              | none: the tool is not registered (and `applyActiveTools` filters it out)                            |
| `delegate_task` helper     | none: not in `HELPER_TOOLS`                                                                         |

```mermaid
sequenceDiagram
  participant LLM as Model
  participant Pi as Pi AgentSession
  participant A as AgentHost
  participant R as Renderer
  actor U as Person
  LLM-->>Pi: tool call ask_user { questions }
  Pi->>A: askUser({ toolCallId, questions }, signal)
  A->>A: tool part status awaiting-answer
  A-->>R: question_requested { requestId, toolCallId, questions }
  R->>U: question card in place of the step
  U->>R: Send (or Skip)
  R->>A: agent command respond_question { requestId, answers | null }
  A->>A: checkAnswers (refused answers keep the card open)
  A->>A: status running (denied when skipped)
  A-->>R: question_resolved
  alt answered
    A-->>Pi: answers
    Pi-->>LLM: "User answers: - scope: Q4 …"
  else skipped, stopped or timed out
    A-->>Pi: null
    Pi-->>LLM: error "The user chose not to answer."
  end
```

The result the model reads is text: `User answered: Q3` for one question, otherwise `User answers:` followed by `- <id>: <choices>` lines; a typed answer appears as `Other: <text>`. A skipped question is an error result; the step shows "Skipped" (status `denied`, which a later tool error cannot overwrite). The signal passed to `askUser` settles the call when the run is aborted. If the app closes while a question is open, nothing is stored: the reopened conversation shows the step as interrupted.

## Sessions the agent can see (`sessions`)

Every turn's system prompt has a `## Where you are` section (`sessionContextSection`): today's date and time zone (the date only, so the prompt stays the same all day; `current_datetime` has the time), the id of the running session, what kind of place it is (`SessionScope.surface`: the window, a chat, a scheduled run) and the person's own chat when one is paired.

The `sessions` tool (`sessions-tool.ts`, read tier, off with Settings › Advanced › Tools or the agent's tool list) has three actions:

| Action    | Result                                                                              |
| --------- | ----------------------------------------------------------------------------------- |
| `list`    | Saved sessions, newest first, filtered by `kind`, `peer`, `search`, `limit`.        |
| `history` | The last messages of one session (user and assistant text only, long messages cut). |
| `peers`   | The chats a message can be delivered to: `home` is the paired Telegram owner.       |

A session id is its file name without `.jsonl`. Kind is derived, with no extra store: a file in `channels.json` is a `chat` (its chat key is the `peer`), a scheduled run's file (`lastRun.sessionPath`, or a name starting with `⏰`) is a `task`, anything else is a `window` conversation. `SessionScope.visibility` decides what the tool shows: `all` in the window and in the paired owner's own chat, `self` in a scheduled run and in any chat other people may talk in (only its own session can be listed or read; the `## Where you are` section then leaves out the owner's chat). `history` opens `<sessionDir>/<id>.jsonl` (`findSessionPath` keeps only the file name of the id), so an id cannot point outside the session folder. Listings go through `SessionInfoCache`, which re-reads a file only when its size or modification time changed.

## Chat channel turns (Telegram)

A message from the paired person on Telegram becomes a turn without the window. The channel (`packages/agent-core/src/channels/telegram/`) long-polls the Bot API and talks to the agent only through `AgentHost.gateway` (`ChannelGateway`: `runTurn`, `newConversation`, `abort`, `transcribe`). Each chat key (`telegram:<chatId>`) has its own Pi session, separate from the conversation open in the window, built with the agent and workspace chosen in Settings › Channels › Telegram. Either can also be selected in chat with `/agent` and `/workspace`. Turns of one chat run one at a time; up to 5 more messages wait, and the rest get a "busy" reply.

```mermaid
sequenceDiagram
  actor U as Person (Telegram)
  participant T as Telegram channel
  participant H as AgentHost.gateway
  participant Pi as Chat's Pi session
  U->>T: text, photo, document or voice
  T->>T: access check (owner or allowed member; others get no answer)
  T->>H: runTurn("telegram:<id>", { text, attachments, sender }, hooks)
  H->>Pi: prompt (session from channels.json, or a new one)
  Pi-->>T: onText / onTool (reply edited live)
  Pi->>H: tool_call that needs approval
  H->>T: askApproval(request)
  T->>U: message with Approve / Deny buttons
  U->>T: tap (or no answer for 10 minutes = deny)
  T-->>H: approved or denied
  Pi-->>T: final text
  T->>U: reply (split to fit Telegram's limit)
```

- **Who.** The paired owner is answered, and in chats configured with members access also the allowed users; strangers are ignored. A tap on Approve or Deny counts only from the owner. `/pair CODE` works in a private chat while a pairing window is open (10 minutes, one use). Three wrong codes lock out that sender alone for 15 minutes; five wrong tries from anyone lock pairing for 15 minutes (`PairingGuard.attempt(guess, now, sender)`, `channels/shared/pairing.ts`).
- **Same gate as the window.** The chat session uses the agent's tool list and the same `approval-gate`. Requests are asked in the chat instead of the window; an unanswered one is denied after 10 minutes, and `/stop` or `/new` denies all pending ones.
- **Chats other people talk in.** Every chat except the owner's own private chat (groups, and private chats with members access) gets the `members` rules of the gate: no yolo mode, every tool beyond the chat asks the owner, all of them off while nobody is paired. Its system prompt carries only the workspace's own memory notes, never the global ones. Each message reaches the model prefixed with the sender's name and user id (`ChannelInput.sender`; "the owner" is marked). Only the owner's messages steer or interrupt a running turn; anyone else's message queues. The channels enforce this and `gateway.steerTurn` refuses a non-owner sender again.
- **Questions.** `ask_user` works in chat turns too. `TelegramQuestions` (`channels/telegram/questions.ts`) sends each question as its own message, one after the other, with a button per option (a ☐/☑ mark and **Done** for multi-select, **Other** and **Skip** always). Buttons carry `q:<request id>:<question>:<option | o | d | s>` (at most 64 bytes). After **Other**, the owner's next plain text message is the answer: `TelegramChannel` hands it to the question before queueing, because a queued message would wait behind the very turn that waits for it (photos, files and voice are not taken as answers). Skip, 10 minutes without an answer, `/stop`, `/new` or stopping the channel settle the call as skipped.
- **Input.** Text, photos (sent as images), documents (downloaded into a fresh `mkdtemp` folder per message under the OS temp folder, removed recursively after the turn, then copied to the workspace's `attachments/`, up to 20 MiB), and voice or audio (transcribed with the voice input provider set up in Settings; without one the reply says why it failed). Other message kinds get an "unsupported" reply.
- **Commands.** `/new` starts a fresh conversation for the chat (drops its entry in `channels.json`), `/stop` aborts the turn and clears the queue, `/help`, `/start`. `/model` and `/thinking` call `gateway.pickOptions` / `gateway.pick`, which open the chat's own session and call `session.setModel` / `setThinkingLevel` (Pi saves them with the conversation). `/agent` and `/workspace` call `gateway.options` / `gateway.choose`: the pick is stored per chat in `channels.json` (`choices`), the session is closed and reopened on the next turn; a workspace change also drops the chat's conversation, an agent change appends an agent entry to it.
- **History.** Each chat conversation is a saved session titled `💬 Telegram – <date>`, so it also shows in the window's history. After a restart the daemon reopens the session named in `channels.json`; a chat session idle for 30 minutes is released from memory (not deleted).
