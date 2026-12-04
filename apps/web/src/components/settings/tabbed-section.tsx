import * as React from "react";
import { Tabs, TabsContent } from "@workspace/ui/components/tabs";

import { LineTabsList, STICKY_BAR } from "@/components/settings/editor-shell";
import {
  SettingsSubPageProvider,
  useSettingsSubPageSetter,
} from "@/components/settings/settings-subpage";

/** The last tab of each section while the app runs. */
const lastTabs = new Map<string, string>();

export interface SectionTab<T extends string> {
  value: T;
  label: string;
  content: React.ReactNode;
}

/**
 * A Settings section split into tabs (Plugins, Advanced, This computer): underlined tabs that stay
 * at the top while the page scrolls, then the open tab. The last tab is kept (by `id`) while the
 * app runs, since the breadcrumb remounts the section to leave an editor. While a tab shows an
 * editor or a form (a sub page), the tabs are hidden: they would leave it without asking.
 */
export function TabbedSection<T extends string>({
  tabs,
  initialTab,
  id,
}: {
  tabs: SectionTab<T>[];
  /** The tab asked for when Settings opened, if any. */
  initialTab?: string;
  /** Names the section, to come back to its last tab. */
  id: string;
}) {
  const known = (value: string | null | undefined): value is T =>
    tabs.some((tab) => tab.value === value);
  const [tab, setTab] = React.useState<T>(
    known(initialTab)
      ? initialTab
      : known(lastTabs.get(id))
        ? (lastTabs.get(id) as T)
        : tabs[0]!.value,
  );
  const [onSubPage, setOnSubPage] = React.useState(false);
  const setSubPage = useSettingsSubPageSetter();
  const report = React.useCallback(
    (label: string | null) => {
      setOnSubPage(label !== null);
      setSubPage(label);
    },
    [setSubPage],
  );

  return (
    <SettingsSubPageProvider value={report}>
      <Tabs
        value={tab}
        onValueChange={(value) => {
          lastTabs.set(id, value as T);
          setTab(value as T);
        }}
        className="gap-6"
      >
        {!onSubPage && (
          <div className={STICKY_BAR}>
            <LineTabsList tabs={tabs} />
          </div>
        )}
        {tabs.map((item) => (
          <TabsContent key={item.value} value={item.value}>
            {item.content}
          </TabsContent>
        ))}
      </Tabs>
    </SettingsSubPageProvider>
  );
}
