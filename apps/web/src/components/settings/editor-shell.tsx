import type * as React from "react";
import { Button } from "@workspace/ui/components/button";
import { Spinner } from "@workspace/ui/components/spinner";
import { Tabs, TabsList, TabsTrigger } from "@workspace/ui/components/tabs";
import { ArrowLeftIcon } from "lucide-react";
import { useTranslation } from "react-i18next";

import { ConfirmModal } from "@/components/modals/confirm-modal";
import { useSettingsBack } from "@/components/settings/settings-subpage";

export interface EditorTab<T extends string> {
  value: T;
  label: string;
  /** Unsaved changes or a problem on this tab: a dot next to its name. */
  marked?: boolean;
}

/**
 * A bar that stays at the top of the Settings page while it scrolls, edge to edge (it cancels the page's side
 * padding, which is smaller on a phone). The page scrolls
 * in a box with 4px of padding on top (`pt-1`), and a sticky box stops below that padding, so it
 * sits 4px higher (`-top-1`) to leave no gap for the scrolled content to show through.
 */
export const STICKY_BAR =
  "sticky -top-1 z-10 -mx-4 -mt-1 border-b bg-background px-4 pt-1 md:-mx-6 md:px-6";

/** Underlined page tabs, the same in every editor and on Settings › Plugins. */
export function LineTabsList<T extends string>({ tabs }: { tabs: EditorTab<T>[] }) {
  return (
    <TabsList
      variant="line"
      className="-mb-px h-9 max-w-full justify-start overflow-x-auto overflow-y-hidden"
    >
      {tabs.map((item) => (
        <TabsTrigger key={item.value} value={item.value} className="flex-none px-3 max-sm:px-1">
          {item.label}
          {item.marked && <span aria-hidden className="size-1.5 rounded-full bg-primary" />}
        </TabsTrigger>
      ))}
    </TabsList>
  );
}

/** Asks before leaving an editor with unsaved changes; resolves true when it may close. */
export async function confirmDiscard(
  dirty: boolean,
  text: { title: string; description: string; confirmLabel: string },
) {
  return dirty ? ConfirmModal.show(text) : true;
}

/**
 * The top of a page opened from a list (an editor, a form): the way back, the title, and actions,
 * in a bar that stays while the page scrolls; tabs below it when the page has them.
 */
export function SubPageHeader({
  title,
  subtitle,
  backLabel,
  onBack,
  actions,
  tabs,
}: {
  title: React.ReactNode;
  subtitle?: React.ReactNode;
  backLabel: string;
  onBack: () => void;
  actions?: React.ReactNode;
  tabs?: React.ReactNode;
}) {
  // On a phone the Settings header already has a back arrow, which then runs `onBack`.
  const backInHeader = useSettingsBack(onBack);
  return (
    <div className={`${STICKY_BAR} flex flex-col gap-3`}>
      <header className="flex flex-col gap-0.5">
        <div className="flex items-center gap-2">
          {!backInHeader && (
            <Button variant="ghost" size="icon-sm" aria-label={backLabel} onClick={onBack}>
              <ArrowLeftIcon />
            </Button>
          )}
          <h2 className="min-w-0 flex-1 truncate font-heading text-base font-medium">{title}</h2>
          {actions && <div className="flex shrink-0 items-center gap-2">{actions}</div>}
        </div>
        {/* Under the title row, so the actions do not squeeze it into a narrow column. */}
        {subtitle && (
          <p className={`text-sm text-muted-foreground ${backInHeader ? "" : "pl-10"}`}>
            {subtitle}
          </p>
        )}
      </header>
      {tabs ?? <div className="h-1" />}
    </div>
  );
}

/**
 * The frame of an agent's or a workspace's editor: a bar that stays at the top while the page
 * scrolls, with the way back, the title, Save, and the editor's tabs; then the open tab. Save
 * submits the form `formId`, which the caller renders around the tabs' content.
 */
export function EditorShell<T extends string>({
  title,
  subtitle,
  backLabel,
  onBack,
  tabs,
  tab,
  onTabChange,
  formId,
  dirty,
  saving,
  saveLabel,
  canSave = true,
  children,
}: {
  title: string;
  subtitle?: string;
  backLabel: string;
  /** Called after the person agreed to drop unsaved changes, if there were any. */
  onBack: () => void;
  tabs?: EditorTab<T>[];
  tab?: T;
  onTabChange?: (tab: T) => void;
  formId?: string;
  dirty?: boolean;
  saving?: boolean;
  saveLabel?: string;
  canSave?: boolean;
  children: React.ReactNode;
}) {
  const { t } = useTranslation(["agents", "common"]);
  const back = () =>
    void confirmDiscard(dirty ?? false, {
      title: t("editor.discard.title"),
      description: t("editor.discard.description"),
      confirmLabel: t("editor.discard.confirm"),
    }).then((ok) => ok && onBack());

  return (
    <div className="flex flex-col gap-6">
      <SubPageHeader
        title={title}
        subtitle={subtitle}
        backLabel={backLabel}
        onBack={back}
        actions={
          formId && (
            <>
              {dirty && (
                <span className="hidden text-xs text-muted-foreground sm:inline">
                  {t("editor.unsaved")}
                </span>
              )}
              <Button type="button" variant="outline" size="sm" onClick={back}>
                {t("common:actions.cancel")}
              </Button>
              <Button type="submit" form={formId} size="sm" disabled={saving || !canSave}>
                {saving && <Spinner />}
                {saveLabel}
              </Button>
            </>
          )
        }
        tabs={
          tabs && tab !== undefined && onTabChange ? (
            <Tabs value={tab} onValueChange={(value) => onTabChange(value as T)}>
              <LineTabsList tabs={tabs} />
            </Tabs>
          ) : undefined
        }
      />
      {children}
    </div>
  );
}
