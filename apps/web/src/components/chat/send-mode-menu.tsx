import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuGroup,
  DropdownMenuTrigger,
} from "@workspace/ui/components/dropdown-menu";
import { InputGroupButton } from "@workspace/ui/components/input-group";
import { Tooltip, TooltipContent, TooltipTrigger } from "@workspace/ui/components/tooltip";
import { ChevronDownIcon, CornerDownRightIcon, ListEndIcon, ZapIcon } from "lucide-react";
import { useTranslation } from "react-i18next";

export type SendMode = "steer" | "followUp" | "interrupt";

const MODES = [
  { mode: "steer", icon: CornerDownRightIcon },
  { mode: "followUp", icon: ListEndIcon },
  { mode: "interrupt", icon: ZapIcon },
] as const;

/**
 * Next to the send button while the agent answers: choose how the message joins the answer. The
 * send button itself steers; the keyboard has Alt+Enter and Ctrl/Cmd+Enter for the other two.
 */
export function SendModeMenu({ onSend }: { onSend: (mode: SendMode) => void }) {
  const { t } = useTranslation("chat");
  return (
    <DropdownMenu>
      <Tooltip>
        <TooltipTrigger render={<span className="inline-flex" />}>
          <DropdownMenuTrigger
            render={
              <InputGroupButton
                type="button"
                variant="ghost"
                size="icon-sm"
                className="size-9 rounded-full"
                aria-label={t("composer.delivery.label")}
              />
            }
          >
            <ChevronDownIcon />
          </DropdownMenuTrigger>
        </TooltipTrigger>
        <TooltipContent side="top">{t("composer.delivery.label")}</TooltipContent>
      </Tooltip>
      <DropdownMenuContent align="end" side="top" className="w-72">
        <DropdownMenuGroup>
          <DropdownMenuLabel>{t("composer.delivery.label")}</DropdownMenuLabel>
          {MODES.map(({ mode, icon: Icon }) => (
            <DropdownMenuItem key={mode} onClick={() => onSend(mode)}>
              <Icon />
              <span className="flex min-w-0 flex-col">
                <span>{t(`composer.delivery.${mode}`)}</span>
                <span className="text-xs text-muted-foreground">
                  {t(`composer.delivery.${mode}Hint`)}
                </span>
              </span>
            </DropdownMenuItem>
          ))}
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
