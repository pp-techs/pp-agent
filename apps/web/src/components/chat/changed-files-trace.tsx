import type { ChatMessage } from "@workspace/shared";
import {
  Trace,
  TraceCollapsible,
  TraceCollapsibleContent,
  TraceCollapsibleTrigger,
  TraceIcon,
  TraceLine,
  TraceTitle,
} from "@workspace/ui/components/trace";
import { FilePenLineIcon } from "lucide-react";
import { useTranslation } from "react-i18next";

import { useChatThread } from "@/components/chat/chat-thread-context";
import { FileTypeIcon } from "@/components/panel/file-icon";
import { openFile } from "@/lib/workbench-actions";
import { useChatStore } from "@/stores/chat-store";

const EDIT_TOOLS = new Set(["write", "edit", "office_edit"]);

/** Extracts deduplicated workspace paths changed by completed edit/write tool calls. */
export function extractChangedFiles(messages: ChatMessage[]): string[] {
  const seen = new Set<string>();
  const files: string[] = [];
  for (const message of messages) {
    for (const part of message.parts) {
      if (part.type !== "tool" || part.status !== "done" || !EDIT_TOOLS.has(part.name)) continue;
      const raw = part.args.path;
      if (typeof raw !== "string") continue;
      const path = raw.trim();
      if (!path || seen.has(path)) continue;
      seen.add(path);
      files.push(path);
    }
  }
  return files;
}

function splitPath(path: string): { name: string; dir: string } {
  const normalized = path.replaceAll("\\", "/");
  const slash = normalized.lastIndexOf("/");
  if (slash === -1) return { name: normalized, dir: "" };
  return { name: normalized.slice(slash + 1), dir: normalized.slice(0, slash) };
}

/**
 * Compact collapsible list of files created or edited during an assistant run. On the desktop
 * app, clicking a file opens it in the workbench.
 */
export function ChangedFilesTrace({ files }: { files: string[] }) {
  const { t } = useTranslation("chat");
  const {
    meta: { bridge },
  } = useChatThread();
  const workspaceDir = useChatStore((state) => state.workspaceDir);
  if (files.length === 0) return null;

  const canOpen = bridge.kind === "desktop" && Boolean(workspaceDir);

  return (
    <Trace>
      <TraceCollapsible>
        <TraceCollapsibleTrigger>
          <TraceLine>
            <TraceIcon>
              <FilePenLineIcon />
            </TraceIcon>
            <TraceTitle>{t("message.changedFiles", { count: files.length })}</TraceTitle>
          </TraceLine>
        </TraceCollapsibleTrigger>
        <TraceCollapsibleContent>
          <ul className="flex flex-col gap-1">
            {files.map((path) => {
              const { name, dir } = splitPath(path);
              const content = (
                <>
                  <FileTypeIcon name={name} kind="file" />
                  <span className="truncate font-medium text-foreground">{name}</span>
                  {dir && (
                    <span className="min-w-0 truncate text-xs text-muted-foreground/70">{dir}</span>
                  )}
                </>
              );
              return (
                <li key={path} className="min-w-0">
                  {canOpen && workspaceDir ? (
                    <button
                      type="button"
                      aria-label={t("message.openFile", { path })}
                      onClick={() => openFile(workspaceDir, path)}
                      className="flex w-full min-w-0 cursor-pointer items-center gap-2 rounded-md px-1.5 py-0.5 text-left text-sm transition-colors hover:bg-muted"
                    >
                      {content}
                    </button>
                  ) : (
                    <div className="flex min-w-0 items-center gap-2 px-1.5 py-0.5 text-sm">
                      {content}
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        </TraceCollapsibleContent>
      </TraceCollapsible>
    </Trace>
  );
}
