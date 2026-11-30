import type { DesktopBridge } from "@workspace/shared";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@workspace/ui/components/dropdown-menu";
import { Button } from "@workspace/ui/components/button";
import { CornerDownRightIcon, EllipsisIcon, ListEndIcon, Trash2Icon, ZapIcon } from "lucide-react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";

import { useChangeQueued } from "@/lib/queries";
import { useChatStore } from "@/stores/chat-store";

type From = "steer" | "followUp";

/** Messages sent while the agent answers that it has not read yet, above the message box. */
export function QueuedMessages({ bridge }: { bridge: DesktopBridge }) {
  const { steering, followUp } = useChatStore((state) => state.queue);
  const change = useChangeQueued(bridge);
  const { t } = useTranslation("chat");
  if (steering.length + followUp.length === 0) return null;

  function run(params: Parameters<typeof change.mutate>[0]) {
    change.mutate(params, { onError: (error) => toast.error(error.message) });
  }

  const rows = [
    ...steering.map((text, index) => ({ text, index, from: "steer" as From })),
    ...followUp.map((text, index) => ({ text, index, from: "followUp" as From })),
  ];

  return (
    <div className="mx-auto w-full max-w-3xl px-3 pb-2 md:px-6">
      <ul
        aria-label={t("queue.label")}
        className="flex flex-col gap-1 rounded-2xl border bg-muted/40 py-1 pr-1 pl-3 text-sm"
      >
        {rows.map(({ text, index, from }) => (
          <li key={`${from}:${index}`} className="flex items-center gap-2">
            {from === "steer" ? (
              <CornerDownRightIcon className="size-4 shrink-0 text-muted-foreground" />
            ) : (
              <ListEndIcon className="size-4 shrink-0 text-muted-foreground" />
            )}
            <span className="min-w-0 flex-1 truncate" title={text}>
              {text}
            </span>
            <span className="shrink-0 text-xs text-muted-foreground">
              {from === "steer" ? t("queue.steering") : t("queue.followUp")}
            </span>
            <DropdownMenu>
              <DropdownMenuTrigger
                render={
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    aria-label={t("queue.change")}
                    disabled={change.isPending}
                  />
                }
              >
                <EllipsisIcon />
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-60">
                {from === "followUp" && (
                  <DropdownMenuItem onClick={() => run({ from, index, text, to: "steer" })}>
                    <CornerDownRightIcon />
                    {t("composer.delivery.steer")}
                  </DropdownMenuItem>
                )}
                {from === "steer" && (
                  <DropdownMenuItem onClick={() => run({ from, index, text, to: "followUp" })}>
                    <ListEndIcon />
                    {t("composer.delivery.followUp")}
                  </DropdownMenuItem>
                )}
                <DropdownMenuItem onClick={() => run({ from, index, text, to: "interrupt" })}>
                  <ZapIcon />
                  {t("composer.delivery.interrupt")}
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuItem
                  variant="destructive"
                  onClick={() => run({ from, index, text, to: "remove" })}
                >
                  <Trash2Icon />
                  {t("queue.remove")}
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </li>
        ))}
      </ul>
    </div>
  );
}
