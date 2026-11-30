import type { DesktopBridge } from "@workspace/shared";
import { Button } from "@workspace/ui/components/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@workspace/ui/components/tooltip";
import { cn } from "@workspace/ui/lib/utils";
import { ShieldAlertIcon, ShieldUserIcon } from "lucide-react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";

import { ConfirmModal } from "@/components/modals/confirm-modal";
import { useSetConversationYolo } from "@/lib/queries";
import { useChatStore } from "@/stores/chat-store";

/**
 * Runs every tool without asking for the rest of this conversation. Locked on while Settings ›
 * Tools already forces it everywhere; otherwise this conversation's own switch.
 */
export function YoloButton({ bridge }: { bridge: DesktopBridge }) {
  const yolo = useChatStore((state) => state.yolo);
  const setConversationYolo = useSetConversationYolo(bridge);
  const { t } = useTranslation("chat");
  const locked = yolo.source === "settings";
  const label = yolo.active ? t("header.yolo.on") : t("header.yolo.off");
  // Yolo mode is turned on only at the computer; a phone may still turn it off.
  if (bridge.kind === "web" && !yolo.active) return null;

  async function onClick() {
    if (locked) return;
    if (!yolo.active) {
      const confirmed = await ConfirmModal.show({
        title: t("header.yolo.confirm.title"),
        description: t("header.yolo.confirm.description"),
        confirmLabel: t("header.yolo.on"),
      });
      if (!confirmed) return;
    }
    setConversationYolo.mutate(!yolo.active, {
      onError: (error: Error) => toast.error(error.message),
    });
  }

  return (
    <Tooltip>
      {/* A span takes the hover: a disabled button gets no pointer events, so no tooltip. */}
      <TooltipTrigger render={<span className="inline-flex" />}>
        <Button
          variant="ghost"
          size="icon-sm"
          className={cn(
            "size-9 rounded-full",
            yolo.active ? "text-destructive hover:text-destructive" : "text-muted-foreground",
          )}
          aria-label={label}
          aria-pressed={yolo.active}
          disabled={locked || setConversationYolo.isPending}
          onClick={() => void onClick()}
        >
          {yolo.active ? <ShieldAlertIcon /> : <ShieldUserIcon />}
        </Button>
      </TooltipTrigger>
      <TooltipContent side="top">
        {locked ? t("header.yolo.lockedBySettings") : label}
      </TooltipContent>
    </Tooltip>
  );
}
