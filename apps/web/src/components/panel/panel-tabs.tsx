import * as React from "react";
import { Button } from "@workspace/ui/components/button";
import { DropdownMenu, DropdownMenuContent } from "@workspace/ui/components/dropdown-menu";
import { PinIcon, XIcon } from "lucide-react";

import { usePointMenu } from "@/hooks/use-point-menu";

/** The row of tabs at the top of a main-area group; scrolls sideways when it overflows. */
export function PanelTabs({
  children,
  className = "shrink-0",
}: {
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <div
      className={`flex items-center gap-1 overflow-x-auto px-1.5 [scrollbar-color:var(--border)_transparent] [scrollbar-width:thin] ${className}`}
    >
      {children}
    </div>
  );
}

/**
 * One tab: an icon and a label, an optional badge, and a close button unless it cannot close. A tab
 * that becomes the active one scrolls into view in a crowded row; `emphasized` marks the tab the
 * rest hang off (the chat). A `temporary` tab (a file opened with a single click) shows its label in
 * italics until it is kept. A `pinned` tab shows a pin in place of the close button (a click on it
 * unpins), and a middle click leaves it open. `menu` holds the items of its right-click menu.
 */
export function PanelTab({
  active,
  icon,
  label,
  title,
  badge,
  closeLabel,
  emphasized,
  temporary,
  pinned,
  unpinLabel,
  menu,
  onSelect,
  onKeep,
  onUnpin,
  onClose,
}: {
  active: boolean;
  icon: React.ReactNode;
  label: string;
  title?: string;
  badge?: React.ReactNode;
  closeLabel?: string;
  emphasized?: boolean;
  temporary?: boolean;
  pinned?: boolean;
  unpinLabel?: string;
  menu?: React.ReactNode;
  onSelect: () => void;
  /** A double click on a temporary tab keeps it. */
  onKeep?: () => void;
  onUnpin?: () => void;
  /** Omitted for a tab that cannot be closed. */
  onClose?: () => void;
}) {
  const element = React.useRef<HTMLDivElement>(null);
  const pointMenu = usePointMenu();
  React.useEffect(() => {
    if (active) element.current?.scrollIntoView({ inline: "nearest", block: "nearest" });
  }, [active]);

  return (
    <div
      ref={element}
      data-active={active || undefined}
      onContextMenu={(event) => {
        if (!menu) return;
        event.preventDefault();
        pointMenu.open(event.clientX, event.clientY);
      }}
      className={`group flex h-7 max-w-48 min-w-0 shrink-0 items-center rounded-lg text-xs data-active:bg-muted data-active:text-foreground ${emphasized ? "bg-muted/50 font-medium text-foreground" : "text-muted-foreground"}`}
    >
      <button
        type="button"
        title={title ?? label}
        aria-pressed={active}
        className={`flex h-full min-w-0 items-center gap-1.5 rounded-lg pl-2.5 outline-none focus-visible:ring-2 focus-visible:ring-ring/50 [&_svg]:size-3.5 [&_svg]:shrink-0 ${onClose || pinned ? "pr-1" : "pr-2.5"}`}
        onClick={onSelect}
        onDoubleClick={temporary ? onKeep : undefined}
        onAuxClick={(event) => {
          // Middle click closes, as in browsers and editors; a pinned tab stays.
          if (event.button === 1 && onClose && !pinned) onClose();
        }}
      >
        {icon}
        <span className={temporary ? "truncate italic" : "truncate"}>{label}</span>
        {badge}
      </button>
      {pinned ? (
        <Button
          variant="ghost"
          size="icon-xs"
          className="mr-0.5 shrink-0 opacity-60 group-hover:opacity-100"
          aria-label={unpinLabel}
          title={unpinLabel}
          onClick={onUnpin}
        >
          <PinIcon />
        </Button>
      ) : (
        onClose && (
          <Button
            variant="ghost"
            size="icon-xs"
            className="mr-0.5 shrink-0 opacity-60 group-hover:opacity-100"
            aria-label={closeLabel}
            onClick={onClose}
          >
            <XIcon />
          </Button>
        )
      )}
      {menu && pointMenu.mounted && (
        <DropdownMenu
          open={pointMenu.point !== null}
          onOpenChange={(open) => !open && pointMenu.close()}
        >
          <DropdownMenuContent
            align="start"
            sideOffset={0}
            anchor={pointMenu.anchor}
            className="w-52"
          >
            {menu}
          </DropdownMenuContent>
        </DropdownMenu>
      )}
    </div>
  );
}
